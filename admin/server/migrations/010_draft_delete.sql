BEGIN;
ALTER TABLE dc_admin.jobs ALTER COLUMN draft_id DROP NOT NULL;
ALTER TABLE dc_admin.jobs DROP CONSTRAINT IF EXISTS jobs_draft_id_fkey;
ALTER TABLE dc_admin.jobs
 ADD CONSTRAINT jobs_draft_id_fkey
 FOREIGN KEY (draft_id) REFERENCES dc_admin.drafts(id) ON DELETE SET NULL;
COMMIT;
