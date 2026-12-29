'use strict';

const Base = require('./rest.js');
const { normalizeCommentImage } = require('../lib/comment-image.js');
const { getPool, saveCommentImage } = require('../lib/comment-image-store.js');

module.exports = class extends Base {
  async getAction() {
    const digest = this.get('id');
    if (!/^[a-f0-9]{64}$/.test(digest || '')) return this.ctx.throw(404);
    const result = await getPool().query(
      'SELECT mime_type, image FROM dc_comment_images WHERE digest=$1 LIMIT 1',
      [digest],
    );
    if (!result.rows.length) return this.ctx.throw(404);
    this.ctx.set('Content-Type', result.rows[0].mime_type);
    this.ctx.set('X-Content-Type-Options', 'nosniff');
    this.ctx.set('Content-Security-Policy', "default-src 'none'; sandbox");
    this.ctx.set('Cache-Control', 'public, max-age=31536000, immutable');
    this.ctx.body = result.rows[0].image;
  }

  async postAction() {
    let image;
    try {
      image = normalizeCommentImage(this.post('image'));
    } catch (error) {
      if (error && error.message === 'IMAGE_TOO_LARGE') {
        this.ctx.status = 413;
        return this.fail(this.locale('Comment image exceeds the 2 MB server upload limit.'));
      }
      this.ctx.status = 400;
      return this.fail(this.locale('Please choose a valid comment image (JPG, PNG, WebP, or GIF).'));
    }

    let url;
    try {
      const origin = new URL(process.env.SERVER_URL);
      if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password) {
        throw new Error('INVALID_ORIGIN');
      }
      const user = this.ctx.state?.userInfo;
      const userId =
        user?.objectId && ['guest', 'administrator'].includes(user.type) ? user.objectId : undefined;
      url = await saveCommentImage(getPool(), image, origin, {
        ip: this.ctx.ip,
        userId,
      });
    } catch (error) {
      if (error && error.message === 'RATE_LIMIT') {
        this.ctx.status = 429;
        return this.fail(this.locale('Too many comment images uploaded. Please wait a moment and try again.'));
      }
      // Do not include database details or credentials in the response/log.
      this.ctx.status = 503;
      return this.fail(this.locale('Comment image upload is temporarily unavailable. Please try again later.'));
    }

    // ThinkJS success() throws its stop-processing sentinel; keep it outside the storage catch.
    return this.success({ url });
  }
};
