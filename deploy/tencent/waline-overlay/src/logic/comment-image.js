'use strict';

const Base = require('./base.js');

module.exports = class extends Base {
  async __before() {
    // Comment image bytes are public, like avatars; no account fields are exposed.
    if (this.ctx.method === 'GET') return;
    return super.__before();
  }

  getAction() {
    if (!/^[a-f0-9]{64}$/.test(this.get('id') || '')) return this.ctx.throw(404);
  }

  postAction() {
    // Allow both signed-in users and anonymous visitors; referrerCheck and rate limits guard abuse.
  }

  putAction() {
    return this.ctx.throw(405);
  }

  deleteAction() {
    return this.ctx.throw(405);
  }
};
