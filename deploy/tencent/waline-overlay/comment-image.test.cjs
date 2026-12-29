'use strict';

const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const test = require('node:test');
const { pathToFileURL } = require('node:url');
const { deflateSync } = require('node:zlib');
const { signature, chunk } = require('./src/lib/avatar-image.js');
const { normalizeCommentImage, MAX_BYTES } = require('./src/lib/comment-image.js');
const { saveCommentImage, MINUTE_LIMIT } = require('./src/lib/comment-image-store.js');

function makePng(width = 2, height = 2) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const raw = Buffer.alloc(height * (1 + width * 4));
  return Buffer.concat([
    signature,
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeJpeg(width = 16, height = 12) {
  const sof = Buffer.from([
    0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
  ]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), sof, Buffer.from([0xff, 0xd9])]);
}

function makeGif(width = 4, height = 3) {
  const buf = Buffer.alloc(14);
  buf.write('GIF89a', 0, 'ascii');
  buf.writeUInt16LE(width, 6);
  buf.writeUInt16LE(height, 8);
  buf[13] = 0x3b;
  return buf;
}

function makeWebpVp8x(width = 10, height = 8) {
  const buf = Buffer.alloc(30);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(22, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8X', 12, 'ascii');
  buf.writeUInt32LE(10, 16);
  buf.writeUIntLE(width - 1, 24, 3);
  buf.writeUIntLE(height - 1, 27, 3);
  return buf;
}

test('comment image decoder accepts PNG/JPEG/WebP/GIF and rejects SVG, corrupt, oversized or giant dimensions', () => {
  const png = makePng(12, 8);
  assert.deepEqual(normalizeCommentImage(png.toString('base64')), {
    bytes: png,
    mimeType: 'image/png',
    width: 12,
    height: 8,
  });

  const jpeg = makeJpeg(320, 240);
  assert.deepEqual(normalizeCommentImage(`data:image/jpeg;base64,${jpeg.toString('base64')}`), {
    bytes: jpeg,
    mimeType: 'image/jpeg',
    width: 320,
    height: 240,
  });

  const gif = makeGif(16, 16);
  assert.deepEqual(normalizeCommentImage(gif), {
    bytes: gif,
    mimeType: 'image/gif',
    width: 16,
    height: 16,
  });

  const webp = makeWebpVp8x(640, 480);
  assert.deepEqual(normalizeCommentImage(`data:image/webp;base64,${webp.toString('base64')}`), {
    bytes: webp,
    mimeType: 'image/webp',
    width: 640,
    height: 480,
  });

  // Reject SVG, HTML, invalid base64, and oversized dimensions.
  for (const bad of [
    Buffer.from('<svg onload="alert(1)"/>').toString('base64'),
    'data:image/svg+xml;base64,' + Buffer.from('<svg/>').toString('base64'),
    'not-valid-base64!!!',
    makePng(5000, 10).toString('base64'),
    makeJpeg(10, 5000).toString('base64'),
    makeGif(0, 10).toString('base64'),
    Buffer.from('plain text').toString('base64'),
  ]) {
    assert.throws(() => normalizeCommentImage(bad), /INVALID_IMAGE/);
  }

  const tooLarge = Buffer.alloc(MAX_BYTES + 1, 0xff);
  assert.throws(() => normalizeCommentImage(tooLarge), /IMAGE_TOO_LARGE/);
});

test('comment image controller preserves ThinkJS success sentinel on POST and sets strict headers on GET', async () => {
  const prevent = new Error('PREVENT_NEXT_PROCESS');
  let sent;
  let queryArg;
  const sampleBytes = makePng(2, 2);

  class Base {
    get(key) {
      return key === 'id' ? queryArg : undefined;
    }
    post() {
      return sampleBytes.toString('base64');
    }
    success(data) {
      sent = data;
      throw prevent;
    }
    fail(message) {
      return { errmsg: message };
    }
    locale(message) {
      return message;
    }
  }

  const moduleValue = { exports: {} };
  const source = await readFile(
    new URL('./src/controller/comment-image.js', pathToFileURL(__filename)),
    'utf8',
  );
  const pool = {
    query: async (_sql, [digest]) =>
      digest === 'a'.repeat(64)
        ? { rows: [{ mime_type: 'image/png', image: sampleBytes }] }
        : { rows: [] },
  };
  new Function('require', 'module', source)(
    (name) =>
      name === './rest.js'
        ? Base
        : name.includes('comment-image-store')
          ? {
              getPool: () => pool,
              saveCommentImage: async () =>
                `https://comments.example/api/comment-image?id=${'a'.repeat(64)}`,
            }
          : require('./src/lib/comment-image.js'),
    moduleValue,
  );

  const previous = process.env.SERVER_URL;
  process.env.SERVER_URL = 'https://comments.example';
  try {
    const controller = new moduleValue.exports();
    const headers = {};
    controller.ctx = {
      ip: '203.0.113.10',
      state: { userInfo: {} },
      set(k, v) {
        headers[k] = v;
      },
      throw(code) {
        const err = new Error(`HTTP_${code}`);
        err.status = code;
        throw err;
      },
    };

    await assert.rejects(controller.postAction(), (err) => err === prevent);
    assert.deepEqual(sent, {
      url: `https://comments.example/api/comment-image?id=${'a'.repeat(64)}`,
    });
    assert.equal(controller.ctx.status, undefined);

    queryArg = 'a'.repeat(64);
    await controller.getAction();
    assert.equal(headers['Content-Type'], 'image/png');
    assert.equal(headers['X-Content-Type-Options'], 'nosniff');
    assert.equal(headers['Content-Security-Policy'], "default-src 'none'; sandbox");
    assert.equal(headers['Cache-Control'], 'public, max-age=31536000, immutable');
    assert.deepEqual(controller.ctx.body, sampleBytes);

    queryArg = 'not-a-digest';
    await assert.rejects(controller.getAction(), /HTTP_404/);

    queryArg = 'b'.repeat(64);
    await assert.rejects(controller.getAction(), /HTTP_404/);
  } finally {
    if (previous === undefined) delete process.env.SERVER_URL;
    else process.env.SERVER_URL = previous;
  }
});

test('comment image store deduplicates bytes, supports anonymous and signed-in uploads, and enforces rate limits', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite();
  const pool = {
    connect: async () => ({
      query: async (sql, args) => {
        const result = await db.query(sql, args);
        return { ...result, rowCount: result.affectedRows };
      },
      release() {},
    }),
  };

  try {
    await db.exec(
      await readFile(new URL('./007_comment_images.sql', pathToFileURL(__filename)), 'utf8'),
    );

    const img1 = normalizeCommentImage(makePng(3, 3));
    const url1 = await saveCommentImage(pool, img1, 'https://comments.example.com', {
      ip: '198.51.100.1',
    });
    assert.match(url1, /^https:\/\/comments\.example\.com\/api\/comment-image\?id=[a-f0-9]{64}$/);

    // Duplicate content from another visitor reuses the same stored row.
    const url1Again = await saveCommentImage(pool, img1, 'https://comments.example.com', {
      ip: '198.51.100.2',
      userId: 42,
    });
    assert.equal(url1Again, url1);
    assert.equal(
      (await db.query('SELECT count(*)::int AS count FROM dc_comment_images')).rows[0].count,
      1,
    );

    // Exhaust per-minute limit for an anonymous IP.
    for (let i = 1; i < MINUTE_LIMIT; i += 1) {
      const next = normalizeCommentImage(makeJpeg(10 + i, 10));
      await saveCommentImage(pool, next, 'https://comments.example.com', {
        ip: '198.51.100.1',
      });
    }
    const overLimit = normalizeCommentImage(makeGif(8, 8));
    await assert.rejects(
      saveCommentImage(pool, overLimit, 'https://comments.example.com', {
        ip: '198.51.100.1',
      }),
      /RATE_LIMIT/,
    );

    // Aging out old rate-limit rows restores upload capability.
    await db.exec("UPDATE dc_comment_image_uploads SET created_at = now() - interval '2 minutes'");
    const afterCooldown = await saveCommentImage(pool, overLimit, 'https://comments.example.com', {
      ip: '198.51.100.1',
    });
    assert.match(afterCooldown, /^https:\/\/comments\.example\.com\/api\/comment-image\?id=[a-f0-9]{64}$/);
  } finally {
    await db.close();
  }
});
