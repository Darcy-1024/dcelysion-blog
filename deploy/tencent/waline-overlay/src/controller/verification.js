const BaseRest = require('./rest.js');

const PAGES = {
  TOKEN_EXPIRED: {
    status: 400,
    title: '验证链接已失效',
    subtitle: '这封注册验证链接已经过期或无效啦，回到注册页重新填一次邮箱，就能收到新的验证信～',
    primaryHref: '/ui/register',
    primaryLabel: '重新注册',
    secondaryHref: '/ui/login',
    secondaryLabel: '返回登录',
  },
  USER_REGISTERED: {
    status: 200,
    title: '邮箱已经验证过啦',
    subtitle: '这个账号已经完成注册，直接去登录就可以开始评论和点赞啦～',
    primaryHref: '/ui/login',
    primaryLabel: '前往登录',
  },
  USER_NOT_EXIST: {
    status: 400,
    title: '找不到对应的注册记录',
    subtitle: '这条验证链接对应的账号记录不存在，可以先去注册一个新账号～',
    primaryHref: '/ui/register',
    primaryLabel: '前往注册',
    secondaryHref: '/ui/login',
    secondaryLabel: '返回登录',
  },
};

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/gu, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char]);
}

function renderVerificationHtml(page, siteName) {
  const brand = escapeHtml(siteName || 'DcElysion');
  const footer = page.secondaryHref
    ? `<footer class="auth-footer"><a class="auth-link" href="${page.secondaryHref}">${page.secondaryLabel}</a></footer>`
    : '';
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="referrer" content="no-referrer">
  <title>${page.title} · ${brand}</title>
  <link rel="stylesheet" href="/admin-assets/reset-v2/reset.css">
</head>
<body data-page="verification">
  <main class="auth-shell">
    <div class="auth-topbar">
      <a class="auth-back" href="/ui/login">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M15 18l-6-6 6-6"></path>
        </svg>
        <span>返回登录</span>
      </a>
    </div>
    <section class="auth-card" aria-labelledby="verify-heading">
      <header class="auth-header">
        <p class="auth-brand">${brand}</p>
        <h1 id="verify-heading" class="auth-title">${page.title}</h1>
        <p class="auth-subtitle">${page.subtitle}</p>
      </header>
      <a class="auth-submit" href="${page.primaryHref}">${page.primaryLabel}</a>
      ${footer}
    </section>
  </main>
</body>
</html>`;
}

module.exports = class extends BaseRest {
  constructor(...args) {
    super(...args);
    this.modelInstance = this.getModel('Users');
  }

  respondVerificationResult(code) {
    const accept = typeof this.ctx.get === 'function' ? this.ctx.get('accept') || '' : '';
    const page = PAGES[code];
    if (page && accept.includes('text/html')) {
      this.ctx.status = page.status;
      this.ctx.type = 'text/html; charset=utf-8';
      this.ctx.set('Cache-Control', 'no-store');
      this.ctx.set('Referrer-Policy', 'no-referrer');
      this.ctx.set(
        'Content-Security-Policy',
        "default-src 'none'; style-src 'self'; base-uri 'none'",
      );
      this.ctx.body = renderVerificationHtml(page, process.env.SITE_NAME);
      return;
    }
    return this.fail(this.locale(code));
  }

  async getAction() {
    const { token, email } = this.get();
    const users = await this.modelInstance.select({ email });

    if (think.isEmpty(users)) {
      return this.respondVerificationResult('USER_NOT_EXIST');
    }

    const [user] = users;
    const match = user.type.match(/^verify:(?<code>\d{4}):(?<timestamp>\d+)$/iu);

    if (!match) {
      return this.respondVerificationResult('USER_REGISTERED');
    }

    if (token === match.groups.code && Date.now() < Math.trunc(Number(match.groups.timestamp))) {
      await this.modelInstance.update({ type: 'guest' }, { email });

      this.redirect('/ui/login');
      return;
    }

    return this.respondVerificationResult('TOKEN_EXPIRED');
  }
};
