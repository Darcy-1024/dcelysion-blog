import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import sharp from "sharp";
import { CandidateExecutor } from "../server/candidate.js";
import { DraftError } from "../server/drafts.js";
import { command } from "../server/executor.js";
import { mediaPlanDigest } from "../server/media.js";
import { mediaMarker } from "../shared/media.js";
import { mediaFixture } from "./media-fixture.js";
import { publication, publicationFixture } from "./publish-fixture.js";

test("定时发布：JSONB 媒体确认、到期并发保存与任务原子关联", async (t) => {
	const f = await mediaFixture();
	try {
		const bytes = await sharp({
			create: { width: 80, height: 60, channels: 3, background: "#5679bc" },
		})
			.png()
			.toBuffer();
		const mediaId = randomUUID();
		await f.media.upload(
			7,
			mediaId,
			"test.png",
			bytes.length,
			Readable.from([bytes]),
			"article",
		);
		await f.media.idle();
		const source = `${publication}[![测试](${mediaMarker(mediaId, "preview")})](${mediaMarker(mediaId)})\n`;
		const now = new Date("2026-12-25T10:00:00Z");
		const dueAt = new Date("2026-12-25T11:00:00Z");
		const planMedia = f.media.plan.bind(f.media);
		t.mock.method(f.jobs, "kick", () => {});
		// A deferred check inspects the association at the transaction commit.
		await f.db.exec(`
			CREATE FUNCTION dc_admin.require_schedule_link() RETURNS trigger LANGUAGE plpgsql AS $$
			BEGIN
				IF NOT EXISTS (SELECT 1 FROM dc_admin.post_schedules
					WHERE id=NEW.id AND job_id=NEW.id AND status='enqueued') THEN
					RAISE EXCEPTION 'schedule must be linked when its job is committed';
				END IF;
				RETURN NEW;
			END;
			$$;
			CREATE CONSTRAINT TRIGGER require_schedule_link
				AFTER INSERT ON dc_admin.jobs DEFERRABLE INITIALLY DEFERRED
				FOR EACH ROW EXECUTE FUNCTION dc_admin.require_schedule_link();
		`);
		for (const scenario of [
			"unchanged",
			"media-changed",
			"draft-saved",
		] as const) {
			const draft = (
				await f.drafts.create(7, {
					requestId: randomUUID(),
					kind: "posts",
					path: `${scenario}.md`,
					source,
				})
			).draft;
			const input = {
				draftId: draft.id,
				revision: draft.revision,
				targetId: f.target.id,
			};
			const diff = await f.jobs.diff(7, input);
			assert.ok(diff.mediaPlan);
			assert.equal(diff.mediaPlan.dependencies.length, 2);
			const schedule = await f.jobs.schedule(
				7,
				{
					...input,
					requestId: randomUUID(),
					base: diff.base,
					confirm: f.target.fingerprint,
					mediaConfirm: diff.mediaConfirm,
					scheduledAt: dueAt.toISOString(),
				},
				now,
			);
			const stored = await f.db.query<{
				media_plan: NonNullable<typeof diff.mediaPlan>;
			}>("SELECT media_plan FROM dc_admin.post_schedules WHERE id=$1", [
				schedule.id,
			]);
			assert.notEqual(
				JSON.stringify(stored.rows[0].media_plan),
				JSON.stringify(diff.mediaPlan),
			);
			assert.equal(
				mediaPlanDigest(stored.rows[0].media_plan),
				diff.mediaConfirm,
			);

			const hook = t.mock.method(
				f.media,
				"plan",
				async (...args: Parameters<typeof planMedia>) => {
					const plan = await planMedia(...args);
					if (scenario === "media-changed") plan.dependencies.reverse();
					if (scenario === "draft-saved")
						await f.drafts.save(7, draft.id, {
							requestId: randomUUID(),
							revision: draft.revision,
							source: source + "\n新版本\n",
						});
					return plan;
				},
			);
			await f.jobs.tickScheduled(dueAt);
			assert.equal(hook.mock.callCount(), 1);
			hook.mock.restore();
			const settled = await f.jobs.getSchedule(7, schedule.id);
			if (scenario === "unchanged") {
				assert.equal(settled.status, "enqueued");
				assert.equal(settled.jobId, schedule.id);
				const job = await f.jobs.get(7, schedule.id);
				assert.equal(job.revision, draft.revision);
				assert.deepEqual(job.mediaPlan, diff.mediaPlan);
			} else {
				assert.equal(settled.status, "failed");
				assert.equal(settled.jobId, null);
				assert.equal(
					settled.error,
					scenario === "media-changed"
						? "MEDIA_CONFIRM_CHANGED"
						: "REVISION_CONFLICT",
				);
				await assert.rejects(f.jobs.get(7, schedule.id), { code: "NOT_FOUND" });
			}
		}
	} finally {
		await f.jobs.close();
		await f.media.close();
		await f.db.close();
	}
});

test("文章撤回全链路：校验、移除远端文件、保留草稿、禁止重复撤回及撤回后重新发布", async () => {
	const f = await publicationFixture();
	try {
		const executor = new CandidateExecutor(f.root, f.target.remote, "master");
		const draft = (
			await f.drafts.create(7, {
				requestId: randomUUID(),
				kind: "posts",
				path: "lifecycle-post.md",
				source: publication,
			})
		).draft;

		// Unpublished draft cannot be withdrawn.
		await assert.rejects(
			() =>
				f.jobs.diff(7, {
					draftId: draft.id,
					revision: draft.revision,
					targetId: f.target.id,
					kind: "withdraw",
				}),
			(cause: unknown) =>
				cause instanceof DraftError && cause.code === "NOT_PUBLISHED",
		);

		// Dynamic kind cannot use post withdraw endpoint.
		const dynDraft = (
			await f.drafts.create(7, {
				requestId: randomUUID(),
				kind: "dynamic",
				path: "2026-09-30-120000.md",
				fromSource: true,
			})
		).draft;
		await assert.rejects(
			() =>
				f.jobs.diff(7, {
					draftId: dynDraft.id,
					revision: dynDraft.revision,
					targetId: f.target.id,
					kind: "withdraw",
				}),
			(cause: unknown) =>
				cause instanceof DraftError && cause.code === "PUBLISH_INVALID",
		);

		// Publish the post first.
		const base1 = await executor.remoteHead();
		const pubJob = await f.jobs.create(7, {
			requestId: randomUUID(),
			draftId: draft.id,
			revision: 1,
			targetId: f.target.id,
			kind: "publish",
			base: base1,
			confirm: f.target.fingerprint,
		});
		await f.jobs.idle();
		const pubDone = await f.jobs.get(7, pubJob.id);
		assert.equal(pubDone.status, "succeeded");
		assert.equal(pubDone.effects.pushed, true);
		const publishedHead = await executor.remoteHead();
		assert.equal(
			await executor.read(
				join(f.jobs.directory(pubDone.id), "git"),
				publishedHead,
				"src/content/posts/lifecycle-post.md",
			),
			publication,
		);

		// Withdraw diff reports before=published content and after="".
		const withdrawPlan = await f.jobs.diff(7, {
			draftId: draft.id,
			revision: 1,
			targetId: f.target.id,
			kind: "withdraw",
		});
		assert.equal(withdrawPlan.path, "src/content/posts/lifecycle-post.md");
		assert.equal(withdrawPlan.before, publication);
		assert.equal(withdrawPlan.after, "");
		assert.equal(withdrawPlan.base, publishedHead);

		// Missing confirmation fingerprint is rejected.
		await assert.rejects(
			() =>
				f.jobs.create(7, {
					requestId: randomUUID(),
					draftId: draft.id,
					revision: 1,
					targetId: f.target.id,
					kind: "withdraw",
					base: publishedHead,
					confirm: "wrong-fingerprint",
				}),
			(cause: unknown) =>
				cause instanceof DraftError && cause.code === "PUBLISH_CONFIRM",
		);

		// Execute withdraw.
		const withdrawJob = await f.jobs.create(7, {
			requestId: randomUUID(),
			draftId: draft.id,
			revision: 1,
			targetId: f.target.id,
			kind: "withdraw",
			base: publishedHead,
			confirm: f.target.fingerprint,
		});
		await f.jobs.idle();
		const withdrawDone = await f.jobs.get(7, withdrawJob.id);
		assert.equal(withdrawDone.status, "succeeded");
		assert.equal(withdrawDone.kind, "withdraw");
		assert.equal(withdrawDone.effects.pushed, true);
		assert.equal(withdrawDone.effects.installed, true);

		const withdrawnHead = await executor.remoteHead();
		assert.equal(withdrawnHead, withdrawDone.effects.commit);
		assert.equal(
			(
				await command(
					"git",
					["diff", "--name-only", publishedHead, withdrawnHead],
					join(f.jobs.directory(withdrawDone.id), "git"),
				)
			).trim(),
			"src/content/posts/lifecycle-post.md",
		);
		assert.equal(
			await executor.read(
				join(f.jobs.directory(withdrawDone.id), "git"),
				withdrawnHead,
				"src/content/posts/lifecycle-post.md",
			),
			null,
		);

		// Private draft is preserved after withdraw.
		const preserved = await f.drafts.get(draft.id, 7);
		assert.equal(preserved.source, publication);

		// Second withdraw is rejected with NOT_PUBLISHED.
		await assert.rejects(
			() =>
				f.jobs.diff(7, {
					draftId: draft.id,
					revision: 1,
					targetId: f.target.id,
					kind: "withdraw",
				}),
			(cause: unknown) =>
				cause instanceof DraftError && cause.code === "NOT_PUBLISHED",
		);

		// Edit and re-publish after withdraw succeeds cleanly.
		const revisedSource = `${publication}\n撤回后重新修改发布\n`;
		const saved = await f.drafts.save(7, draft.id, {
			requestId: randomUUID(),
			revision: 1,
			source: revisedSource,
		});
		const repubPlan = await f.jobs.diff(7, {
			draftId: draft.id,
			revision: saved.draft.revision,
			targetId: f.target.id,
			kind: "publish",
		});
		assert.equal(repubPlan.before, null);
		assert.equal(repubPlan.after, revisedSource);
		const repubJob = await f.jobs.create(7, {
			requestId: randomUUID(),
			draftId: draft.id,
			revision: saved.draft.revision,
			targetId: f.target.id,
			kind: "publish",
			base: repubPlan.base,
			confirm: f.target.fingerprint,
		});
		await f.jobs.idle();
		const repubDone = await f.jobs.get(7, repubJob.id);
		assert.equal(repubDone.status, "succeeded");
		assert.equal(repubDone.effects.pushed, true);
		assert.equal(
			await executor.read(
				join(f.jobs.directory(repubDone.id), "git"),
				repubDone.effects.commit as string,
				"src/content/posts/lifecycle-post.md",
			),
			revisedSource,
		);
	} finally {
		await f.jobs.close();
		await f.db.close();
	}
});

test("已存在的公开文章即使草稿标记 draft:true 也可安全撤回，且撤回会自动取消待执行定时计划", async () => {
	const f = await publicationFixture();
	try {
		const existing = (
			await f.drafts.create(7, {
				requestId: randomUUID(),
				kind: "posts",
				path: "example.mdx",
				fromSource: true,
			})
		).draft;
		const plan = await f.jobs.diff(7, {
			draftId: existing.id,
			revision: existing.revision,
			targetId: f.target.id,
			kind: "publish",
		});
		const sched = await f.jobs.schedule(7, {
			requestId: randomUUID(),
			draftId: existing.id,
			revision: existing.revision,
			targetId: f.target.id,
			base: plan.base,
			confirm: f.target.fingerprint,
			scheduledAt: new Date(Date.now() + 600_000).toISOString(),
		});
		assert.equal(sched.status, "scheduled");

		// Switch draft to private, then withdraw existing public file.
		const saved = await f.drafts.save(7, existing.id, {
			requestId: randomUUID(),
			revision: existing.revision,
			source: publication.replace("draft: false", "draft: true"),
		});
		const wPlan = await f.jobs.diff(7, {
			draftId: existing.id,
			revision: saved.draft.revision,
			targetId: f.target.id,
			kind: "withdraw",
		});
		const wJob = await f.jobs.create(7, {
			requestId: randomUUID(),
			draftId: existing.id,
			revision: saved.draft.revision,
			targetId: f.target.id,
			kind: "withdraw",
			base: wPlan.base,
			confirm: f.target.fingerprint,
		});
		await f.jobs.idle();
		const wDone = await f.jobs.get(7, wJob.id);
		assert.equal(wDone.status, "succeeded");

		const updatedSchedule = await f.jobs.getSchedule(7, sched.id);
		assert.equal(updatedSchedule.status, "cancelled");
	} finally {
		await f.jobs.close();
		await f.db.close();
	}
});

test("文章定时发布：时间/隐私校验、幂等、并发防重、删草稿拦截、远端并行前进后仍可按时入队发布", async () => {
	const f = await publicationFixture();
	try {
		const now = new Date("2026-12-25T10:00:00.000Z");
		const dueAt = new Date("2026-12-25T11:00:00.000Z");
		const pastAt = new Date("2026-12-25T09:00:00.000Z");

		const privateDraft = (
			await f.drafts.create(7, {
				requestId: randomUUID(),
				kind: "posts",
				path: "private-scheduled.md",
				source: publication.replace("draft: false", "draft: true"),
			})
		).draft;
		const privPlan = await f.jobs.diff(7, {
			draftId: privateDraft.id,
			revision: 1,
			targetId: f.target.id,
		});
		await assert.rejects(
			() =>
				f.jobs.schedule(
					7,
					{
						requestId: randomUUID(),
						draftId: privateDraft.id,
						revision: 1,
						targetId: f.target.id,
						base: privPlan.base,
						confirm: f.target.fingerprint,
						scheduledAt: dueAt.toISOString(),
					},
					now,
				),
			(cause: unknown) =>
				cause instanceof DraftError && cause.code === "PRIVATE_ARTICLE",
		);

		const draft = (
			await f.drafts.create(7, {
				requestId: randomUUID(),
				kind: "posts",
				path: "scheduled-post.md",
				source: publication,
			})
		).draft;
		const plan = await f.jobs.diff(7, {
			draftId: draft.id,
			revision: 1,
			targetId: f.target.id,
		});

		// Past schedule time is rejected.
		await assert.rejects(
			() =>
				f.jobs.schedule(
					7,
					{
						requestId: randomUUID(),
						draftId: draft.id,
						revision: 1,
						targetId: f.target.id,
						base: plan.base,
						confirm: f.target.fingerprint,
						scheduledAt: pastAt.toISOString(),
					},
					now,
				),
			(cause: unknown) =>
				cause instanceof DraftError && cause.code === "SCHEDULE_TIME_INVALID",
		);

		// Create schedule + idempotent replay + REQUEST_REUSE guard.
		const scheduleReq = {
			requestId: randomUUID(),
			draftId: draft.id,
			revision: 1,
			targetId: f.target.id,
			base: plan.base,
			confirm: f.target.fingerprint,
			scheduledAt: dueAt.toISOString(),
		};
		const created = await f.jobs.schedule(7, scheduleReq, now);
		assert.equal(created.status, "scheduled");
		const replayed = await f.jobs.schedule(7, scheduleReq, now);
		assert.equal(replayed.id, created.id);
		await assert.rejects(
			() =>
				f.jobs.schedule(
					7,
					{
						...scheduleReq,
						scheduledAt: new Date("2026-12-25T12:00:00.000Z").toISOString(),
					},
					now,
				),
			(cause: unknown) =>
				cause instanceof DraftError && cause.code === "REQUEST_REUSE",
		);

		// Only one active schedule per draft.
		await assert.rejects(
			() =>
				f.jobs.schedule(7, { ...scheduleReq, requestId: randomUUID() }, now),
			(cause: unknown) =>
				cause instanceof DraftError && cause.code === "SCHEDULE_EXISTS",
		);

		// Draft deletion is blocked while a schedule is active.
		await assert.rejects(
			() => f.drafts.delete(7, draft.id),
			(cause: unknown) =>
				cause instanceof DraftError && cause.code === "DRAFT_BUSY",
		);

		// Not due yet: tickScheduled does nothing.
		await f.jobs.tickScheduled(new Date("2026-12-25T10:30:00.000Z"));
		assert.equal((await f.jobs.getSchedule(7, created.id)).status, "scheduled");

		// Meanwhile, another unrelated post is published, advancing remote HEAD.
		const other = (
			await f.drafts.create(7, {
				requestId: randomUUID(),
				kind: "posts",
				path: "other-post.md",
				source: `${publication}\n其他并行文章\n`,
			})
		).draft;
		const otherPlan = await f.jobs.diff(7, {
			draftId: other.id,
			revision: 1,
			targetId: f.target.id,
		});
		await f.jobs.create(7, {
			requestId: randomUUID(),
			draftId: other.id,
			revision: 1,
			targetId: f.target.id,
			kind: "publish",
			base: otherPlan.base,
			confirm: f.target.fingerprint,
		});
		await f.jobs.idle();

		// Due time arrives: tickScheduled uses latest remoteHead and succeeds.
		await f.jobs.tickScheduled(new Date("2026-12-25T11:05:00.000Z"));
		await f.jobs.idle();
		const settled = await f.jobs.getSchedule(7, created.id);
		assert.equal(settled.status, "enqueued");
		assert.equal(settled.jobId, created.id);
		const job = await f.jobs.get(7, created.id);
		assert.equal(job.status, "succeeded");
		assert.equal(job.effects.pushed, true);
		assert.notEqual(job.effects.base, plan.base);
	} finally {
		await f.jobs.close();
		await f.db.close();
	}
});

test("定时发布取消与修订变更拦截（CAS 保护）及 HTTP 接口鉴权", async () => {
	const f = await publicationFixture(4339);
	const server = createServer((req, res) => {
		const url = new URL(req.url || "/", f.config.origin);
		void f.api(req, res, url);
	});
	await new Promise<void>((resolve) =>
		server.listen(4339, "127.0.0.1", resolve),
	);
	try {
		// Unauthenticated request to /api/schedules must return 401.
		const unauth = await fetch(`${f.config.origin}/api/schedules`);
		assert.equal(unauth.status, 401);

		const login = await fetch(`${f.config.origin}/api/login`, {
			method: "POST",
			headers: {
				origin: f.config.origin,
				"content-type": "application/json",
			},
			body: JSON.stringify({ identity: "preview", password: "preview" }),
		});
		assert.equal(login.status, 200);
		const cookie = login.headers.get("set-cookie")?.split(";")[0];
		assert.ok(cookie);
		const headers = {
			cookie,
			origin: f.config.origin,
			"content-type": "application/json",
		};

		const draft = (
			await f.drafts.create(7, {
				requestId: randomUUID(),
				kind: "posts",
				path: "cancel-and-cas.md",
				source: publication,
			})
		).draft;
		const plan = await f.jobs.diff(7, {
			draftId: draft.id,
			revision: 1,
			targetId: f.target.id,
		});
		const futureIso = new Date(Date.now() + 600_000).toISOString();

		// Create schedule via HTTP API.
		const createdRes = await fetch(`${f.config.origin}/api/schedules`, {
			method: "POST",
			headers,
			body: JSON.stringify({
				requestId: randomUUID(),
				draftId: draft.id,
				revision: 1,
				targetId: f.target.id,
				base: plan.base,
				confirm: f.target.fingerprint,
				scheduledAt: futureIso,
			}),
		});
		assert.equal(createdRes.status, 200);
		const createdBody = (await createdRes.json()) as {
			ok: boolean;
			data: { id: string; status: string };
		};
		assert.equal(createdBody.ok, true);
		assert.equal(createdBody.data.status, "scheduled");

		// Cancel via HTTP API.
		const cancelRes = await fetch(
			`${f.config.origin}/api/schedules/${createdBody.data.id}/cancel`,
			{ method: "POST", headers, body: "{}" },
		);
		assert.equal(cancelRes.status, 200);
		const cancelBody = (await cancelRes.json()) as {
			ok: boolean;
			data: { status: string };
		};
		assert.equal(cancelBody.data.status, "cancelled");

		// Cancelling again returns 409 SCHEDULE_STATE.
		const cancelAgain = await fetch(
			`${f.config.origin}/api/schedules/${createdBody.data.id}/cancel`,
			{ method: "POST", headers, body: "{}" },
		);
		assert.equal(cancelAgain.status, 409);

		// Schedule again, then advance draft revision before due time -> tickScheduled blocks with REVISION_CONFLICT.
		const second = await f.jobs.schedule(7, {
			requestId: randomUUID(),
			draftId: draft.id,
			revision: 1,
			targetId: f.target.id,
			base: plan.base,
			confirm: f.target.fingerprint,
			scheduledAt: futureIso,
		});
		await f.drafts.save(7, draft.id, {
			requestId: randomUUID(),
			revision: 1,
			source: `${publication}\n草稿已更新但未重新定时\n`,
		});
		await f.jobs.tickScheduled(new Date(Date.now() + 1_200_000));
		const failed = await f.jobs.getSchedule(7, second.id);
		assert.equal(failed.status, "failed");
		assert.equal(failed.error, "REVISION_CONFLICT");
		assert.equal(failed.jobId, null);
	} finally {
		await new Promise<void>((resolve) => server.close(() => resolve()));
		await f.jobs.close();
		await f.db.close();
	}
});
