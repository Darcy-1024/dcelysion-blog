-- Run in the Waline PostgreSQL database before enabling comment image uploads.
CREATE TABLE IF NOT EXISTS dc_comment_images (
  digest char(64) PRIMARY KEY,
  mime_type text NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'image/gif')),
  image bytea NOT NULL CHECK (octet_length(image) > 0 AND octet_length(image) <= 2097152),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS dc_comment_image_uploads (
  id bigserial PRIMARY KEY,
  actor_key char(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS dc_comment_image_uploads_actor_created
  ON dc_comment_image_uploads(actor_key, created_at DESC);
CREATE INDEX IF NOT EXISTS dc_comment_image_uploads_created
  ON dc_comment_image_uploads(created_at);
