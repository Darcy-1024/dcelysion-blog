BEGIN;
ALTER TABLE dc_admin.jobs DROP CONSTRAINT IF EXISTS jobs_kind_check;
ALTER TABLE dc_admin.jobs ADD CONSTRAINT jobs_kind_check
 CHECK (kind IN ('preview','publish','withdraw'));
ALTER TABLE dc_admin.jobs ADD COLUMN IF NOT EXISTS studio_meta jsonb;
CREATE INDEX IF NOT EXISTS studio_jobs_draft_idx ON dc_admin.jobs(draft_id,created_at DESC)
 WHERE studio_meta IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS studio_jobs_request_idx
 ON dc_admin.jobs(owner_id,(studio_meta->>'requestId')) WHERE studio_meta IS NOT NULL;
CREATE TABLE IF NOT EXISTS dc_admin.dynamic_publish_requests (
 request_id uuid PRIMARY KEY,
 owner_id integer NOT NULL,
 draft_id uuid NOT NULL,
 revision integer NOT NULL,
 kind text NOT NULL CHECK(kind IN ('publish','withdraw')),
 created_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION dc_admin.record_dynamic_revision_media() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP <> 'INSERT' THEN
  DELETE FROM dc_admin.media_refs WHERE kind='dynamic_revision'
   AND ref_id=OLD.draft_id::text||':'||OLD.revision::text;
 END IF;
 IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
 INSERT INTO dc_admin.media_refs(media_id,kind,ref_id)
 SELECT m.id,'dynamic_revision',NEW.draft_id::text||':'||NEW.revision::text
 FROM dc_admin.media m WHERE m.owner_id=NEW.owner_id
  AND strpos(lower(NEW.record_snapshot::text),m.id::text)>0
 ON CONFLICT DO NOTHING;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS dynamic_revision_media_refs ON dc_admin.dynamic_revision_meta;
CREATE TRIGGER dynamic_revision_media_refs AFTER INSERT OR UPDATE OR DELETE
 ON dc_admin.dynamic_revision_meta FOR EACH ROW EXECUTE FUNCTION dc_admin.record_dynamic_revision_media();
INSERT INTO dc_admin.media_refs(media_id,kind,ref_id)
 SELECT m.id,'dynamic_revision',r.draft_id::text||':'||r.revision::text
 FROM dc_admin.dynamic_revision_meta r JOIN dc_admin.media m ON m.owner_id=r.owner_id
 WHERE strpos(lower(r.record_snapshot::text),m.id::text)>0
 ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS dc_admin.media_cleanup_queue (
 id bigserial PRIMARY KEY,
 media_id uuid NOT NULL REFERENCES dc_admin.media(id),
 scope text NOT NULL CHECK (scope IN ('private_original','public_variant')),
 object_key text NOT NULL,
 sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
 size bigint NOT NULL CHECK (size > 0),
 bucket text NOT NULL,
 aliases jsonb NOT NULL DEFAULT '[]'::jsonb,
 reason text NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','blocked','completed','cancelled')),
 block_reason text,
 eligible_after timestamptz,
 last_checked_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(media_id,scope,bucket,object_key,sha256,size)
);
ALTER TABLE dc_admin.media_cleanup_queue ADD COLUMN IF NOT EXISTS aliases jsonb NOT NULL DEFAULT '[]'::jsonb;
CREATE INDEX IF NOT EXISTS media_cleanup_due_idx ON dc_admin.media_cleanup_queue(eligible_after)
 WHERE status IN ('pending','blocked');
COMMIT;
