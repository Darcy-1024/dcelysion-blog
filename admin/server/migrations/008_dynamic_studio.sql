BEGIN;

ALTER TABLE dc_admin.media DROP CONSTRAINT IF EXISTS media_purpose_valid;
ALTER TABLE dc_admin.media ADD CONSTRAINT media_purpose_valid CHECK (
 NOT(document ? 'purpose') OR COALESCE(document->>'purpose' IN ('article','gallery','wallpaper','music','dynamic'),false)
);

CREATE TABLE IF NOT EXISTS dc_admin.dynamic_records (
 draft_id uuid PRIMARY KEY REFERENCES dc_admin.drafts(id) ON DELETE CASCADE,
 owner_id integer NOT NULL,
 slug text NOT NULL,
 visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','private')),
 management_state text NOT NULL DEFAULT 'normal' CHECK (management_state IN ('normal','archived','trash')),
 edit_state text NOT NULL DEFAULT 'clean' CHECK (edit_state IN ('clean','dirty','autosaving')),
 publish_state text NOT NULL DEFAULT 'unpublished' CHECK (publish_state IN ('unpublished','queued','submitted','deploying','verifying','pending_verify','partial_live','live','withdrawing','partial_withdrawn','withdrawn','failed')),
 publish_plan text NOT NULL DEFAULT 'immediate' CHECK (publish_plan IN ('immediate','scheduled')),
 scheduled_at timestamptz,
 display_time timestamptz NOT NULL DEFAULT now(),
 display_time_mode text NOT NULL DEFAULT 'now' CHECK (display_time_mode IN ('now','custom','first_photo','earliest_photo','scheduled')),
 editor_mode text NOT NULL DEFAULT 'structured' CHECK (editor_mode IN ('structured','markdown')),
 is_legacy_mixed boolean NOT NULL DEFAULT false,
 location text NOT NULL DEFAULT '',
 pinned boolean NOT NULL DEFAULT false,
 topics jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(topics)='array'),
 refs jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(refs)='array'),
 bilibili jsonb,
 media_items jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(media_items)='array'),
 pending_rev integer,
 pending_snapshot jsonb,
 verified_rev integer,
 verified_snapshot jsonb,
 source_receipts jsonb NOT NULL DEFAULT '[]'::jsonb,
 last_error text,
 deleted_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS dynamic_owner_feed_idx ON dc_admin.dynamic_records(owner_id,management_state,pinned DESC,display_time DESC);
CREATE INDEX IF NOT EXISTS dynamic_owner_slug_idx ON dc_admin.dynamic_records(owner_id,slug);
CREATE INDEX IF NOT EXISTS dynamic_owner_updated_idx ON dc_admin.dynamic_records(owner_id,updated_at DESC);
CREATE INDEX IF NOT EXISTS dynamic_scheduled_idx ON dc_admin.dynamic_records(scheduled_at) WHERE publish_state='queued' AND publish_plan='scheduled';
CREATE INDEX IF NOT EXISTS dynamic_media_ref_idx ON dc_admin.media_refs(kind,ref_id);

CREATE TABLE IF NOT EXISTS dc_admin.dynamic_revision_meta (
 draft_id uuid NOT NULL REFERENCES dc_admin.dynamic_records(draft_id) ON DELETE CASCADE,
 revision integer NOT NULL CHECK (revision > 0),
 owner_id integer NOT NULL,
 summary text NOT NULL DEFAULT '',
 snapshot_tag text CHECK (snapshot_tag IN ('live_verified','pending_publish','autosave','manual','restore')),
 visibility text NOT NULL CHECK (visibility IN ('public','private')),
 editor_mode text NOT NULL CHECK (editor_mode IN ('structured','markdown')),
 media_count integer NOT NULL CHECK (media_count >= 0),
 record_snapshot jsonb NOT NULL,
 saved_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (draft_id,revision)
);
CREATE TABLE IF NOT EXISTS dc_admin.bilibili_snapshots (
 owner_id integer NOT NULL,
 bvid text NOT NULL,
 snapshot jsonb NOT NULL,
 fetched_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (owner_id,bvid)
);

CREATE OR REPLACE FUNCTION dc_admin.record_dynamic_media() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP <> 'INSERT' THEN
  DELETE FROM dc_admin.media_refs WHERE ref_id=OLD.draft_id::text
   AND kind IN ('dynamic_active','dynamic_pending','dynamic_verified');
 END IF;
 IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
 -- Compare JSON strings to existing UUIDs without casting untrusted JSON.
 INSERT INTO dc_admin.media_refs(media_id,kind,ref_id)
 SELECT DISTINCT m.id, snapshots.kind, NEW.draft_id::text
 FROM (VALUES ('dynamic_active',NEW.media_items),
              ('dynamic_pending',NEW.pending_snapshot),
              ('dynamic_verified',NEW.verified_snapshot)) AS snapshots(kind,document)
 CROSS JOIN LATERAL jsonb_path_query(snapshots.document,'$.**.mediaId') AS ids(value)
 JOIN dc_admin.media m ON m.owner_id=NEW.owner_id
  AND to_jsonb(m.id::text)=to_jsonb(lower(ids.value #>> '{}'))
 ON CONFLICT DO NOTHING;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS dynamic_media_refs ON dc_admin.dynamic_records;
CREATE TRIGGER dynamic_media_refs AFTER INSERT OR UPDATE OF media_items,pending_snapshot,verified_snapshot,owner_id OR DELETE
 ON dc_admin.dynamic_records FOR EACH ROW EXECUTE FUNCTION dc_admin.record_dynamic_media();

COMMIT;
