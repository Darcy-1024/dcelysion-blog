'use strict';

const { createHash } = require('node:crypto');
const { getPool } = require('./avatar-store.js');

const MINUTE_LIMIT = 5;
const HOUR_LIMIT = 20;

function hashActor(scope, value) {
  return createHash('sha256').update(`${scope}:${String(value || '').trim()}`).digest('hex');
}

function buildActorKeys({ ip, userId }) {
  const keys = [];
  const normalizedIp = String(ip || '').trim() || 'unknown';
  keys.push(hashActor('ip', normalizedIp));
  if (userId !== undefined && userId !== null && String(userId).trim() !== '') {
    keys.push(hashActor('user', userId));
  }
  return keys;
}

async function saveCommentImage(db, { bytes, mimeType }, origin, actor) {
  const digest = createHash('sha256').update(bytes).digest('hex');
  const url = new URL(`/api/comment-image?id=${digest}`, origin).href;
  if (url.length > 255) throw new Error('INVALID_ORIGIN');

  const actorKeys = buildActorKeys(actor || {});
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      "DELETE FROM dc_comment_image_uploads WHERE created_at < now() - interval '1 hour'",
    );

    for (const actorKey of actorKeys) {
      const counts = await client.query(
        `SELECT
           count(*) FILTER (WHERE created_at >= now() - interval '1 minute')::int AS minute_count,
           count(*)::int AS hour_count
         FROM dc_comment_image_uploads
         WHERE actor_key = $1 AND created_at >= now() - interval '1 hour'`,
        [actorKey],
      );
      const minuteCount = Number(counts.rows[0]?.minute_count || 0);
      const hourCount = Number(counts.rows[0]?.hour_count || 0);
      if (minuteCount >= MINUTE_LIMIT || hourCount >= HOUR_LIMIT) {
        throw new Error('RATE_LIMIT');
      }
    }

    for (const actorKey of actorKeys) {
      await client.query(
        'INSERT INTO dc_comment_image_uploads(actor_key) VALUES($1)',
        [actorKey],
      );
    }

    await client.query(
      `INSERT INTO dc_comment_images(digest, mime_type, image)
       VALUES($1, $2, $3)
       ON CONFLICT(digest) DO NOTHING`,
      [digest, mimeType, bytes],
    );

    await client.query('COMMIT');
    return url;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

module.exports = {
  getPool,
  saveCommentImage,
  buildActorKeys,
  MINUTE_LIMIT,
  HOUR_LIMIT,
};
