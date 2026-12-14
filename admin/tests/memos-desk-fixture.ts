import assert from "node:assert/strict";
import {
	MemosBridge,
	type MemosBridgeOptions,
} from "../server/memos-bridge.js";

const memosOrigin = "https://memos.example.invalid";
type Attachment = {
	name: string;
	type: string;
	filename: string;
	size: number;
	memo?: string;
	image: Buffer;
};
export function deskFixtureState() {
	return {
		memos: new Map<string, Record<string, unknown>>(),
		attachments: new Map<string, Attachment>(),
		writes: 0,
		content: "",
		role: "USER",
		dropWriteResponse: false,
		failMemoWrite: false,
	};
}

export function createDeskFixture(
	verify: MemosBridgeOptions["verify"],
	state = deskFixtureState(),
	adminOrigin = "https://admin.example.invalid",
) {
	const { memos, attachments } = state;
 // The real API returns metadata; binary content is served only by /file/attachments.
 const metadata=({image:_bytes,...rest}:Attachment)=>rest;
	const creator = "users/author";
	const upstream = "http://127.0.0.1:5231";
	const token = "test.author.token";
	return new MemosBridge({
		adminOrigin,
		memosOrigin,
		credentials: {
			username: "author",
			password: "isolated-pass",
			expectedUser: creator,
		},
		upstream,
		verify,
		fetcher: async (input, init) => {
			const url = new URL(String(input));
			assert.equal(url.origin, upstream);
			assert.equal(init?.redirect, "error");
			const user = { name: creator, username: "author", role: state.role };
			if (url.pathname === "/api/v1/auth/signin") {
				assert.deepEqual(JSON.parse(String(init?.body)), {
					passwordCredentials: {
						username: "author",
						password: "isolated-pass",
					},
				});
				return Response.json(
					{
						user,
						accessToken: token,
						accessTokenExpiresAt: new Date(Date.now() + 600000).toISOString(),
					},
					{ headers: { "grpc-metadata-set-cookie": "memos_refresh=fixture" } },
				);
			}
			assert.equal(
				new Headers(init?.headers).get("authorization"),
				`Bearer ${token}`,
			);
			if (url.pathname === "/api/v1/auth/me") return Response.json({ user });
			if (url.pathname === "/api/v1/auth/signout") return Response.json({});
			if (url.pathname === "/api/v1/instance/profile")
				return Response.json({
					version: "0.31.0",
					accessMode: "INSTANCE_ACCESS_MODE_PRIVATE",
				});
			if (url.pathname === "/api/v1/instance/settings/MEMO_RELATED")
				return Response.json({
					memoRelatedSetting: { contentLengthLimit: 8000 },
				});
			if (init?.method === "POST" && url.pathname === "/api/v1/attachments") {
				const payload = JSON.parse(String(init.body));
				const id = url.searchParams.get("attachmentId") ?? "";
				assert.match(id, /^[0-9a-f]{32}$/u);
				const image = Buffer.from(payload.content, "base64");
				const attachment = {
					name: `attachments/${id}`,
					type: payload.type as string,
					filename: payload.filename as string,
					size: image.length,
					image,
				};
				if (attachments.has(attachment.name))
					return new Response(null, { status: 409 });
				attachments.set(attachment.name, attachment);
				return Response.json(metadata(attachment));
			}
			if (url.pathname.startsWith("/api/v1/attachments/")) {
				const attachment = attachments.get(url.pathname.slice(8));
				return attachment
					? Response.json(metadata(attachment))
					: new Response(null, { status: 404 });
			}
			if (url.pathname === "/api/v1/memos" && init?.method === "POST") {
				const payload = JSON.parse(String(init.body));
				const id = url.searchParams.get("memoId");
				const name = `memos/${id}`;
				state.writes++;
				if (state.failMemoWrite) return new Response(null, { status: 503 });
				if (memos.has(name)) return new Response(null, { status: 409 });
				state.content = payload.content;
				assert.equal(payload.visibility, "PUBLIC");
				const linked = payload.attachments.map(
					({ name: key }: { name: string }) => {
						const attachment = attachments.get(key);
						assert.ok(attachment);
						assert.equal(attachment.memo, undefined);
						attachment.memo = name;
						return metadata(attachment);
					},
				);
				const note = {
					name,
					creator,
					state: "NORMAL",
					createTime: new Date().toISOString(),
					visibility: payload.visibility,
					content: payload.content,
					attachments: linked.reverse(),
					upstreamSecret: "only-upstream",
				};
				memos.set(name, note);
				// Simulates a commit followed by loss of the response.
				if (state.dropWriteResponse) throw new Error("transport closed");
				return Response.json(note);
			}
			if (url.pathname === "/api/v1/memos") {
				assert.equal(
					url.searchParams.get("filter"),
					'creator == "users/author"',
				);
				const state = url.searchParams.get("state") ?? "NORMAL";
				return Response.json({
					memos: [...memos.values()]
						.filter((memo) => memo.state === state)
						.reverse(),
				});
			}
			if (url.pathname.startsWith("/api/v1/memos/")) {
				const memo = memos.get(url.pathname.slice(8));
				return memo ? Response.json(memo) : new Response(null, { status: 404 });
			}
			if (url.pathname.startsWith("/file/attachments/")) {
				const attachment = attachments.get(url.pathname.slice(6));
				assert.ok(attachment);
				return new Response(new Uint8Array(attachment.image), {
					headers: { "content-type": attachment.type },
				});
			}
			assert.fail(`Unexpected isolated request ${url.pathname}`);
		},
	});
}
