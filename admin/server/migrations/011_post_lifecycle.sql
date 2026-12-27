BEGIN;

CREATE TABLE IF NOT EXISTS dc_admin.post_schedules (
 id uuid PRIMARY KEY,
 owner_id integer NOT NULL,
 request_hash text NOT NULL,
 draft_id uuid NOT NULL REFERENCES dc_admin.drafts(id) ON DELETE CASCADE,
 revision integer NOT NULL CHECK (revision > 0),
 snapshot jsonb NOT NULL,
 media_plan jsonb,
 target jsonb NOT NULL,
 scheduled_at timestamptz NOT NULL,
 status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','enqueued','cancelled','failed')),
 job_id uuid REFERENCES dc_admin.jobs(id) ON DELETE SET NULL,
 error text,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS post_schedules_active_draft_idx
 ON dc_admin.post_schedules(owner_id, draft_id)
 WHERE status = 'scheduled';

CREATE INDEX IF NOT EXISTS post_schedules_due_idx
 ON dc_admin.post_schedules(scheduled_at)
 WHERE status = 'scheduled';

CREATE INDEX IF NOT EXISTS post_schedules_owner_idx
 ON dc_admin.post_schedules(owner_id, created_at DESC);

COMMIT;
