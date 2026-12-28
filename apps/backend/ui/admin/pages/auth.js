/** 管理员登录与二步验证（A1）。 */
import { html, raw } from 'hono/html';
import { renderSVG } from 'uqr';
import { assetUrl } from '../../account/assets.js';
import { layout } from '../layout.js';

export const loginPage = ({ note = null, email = '' } = {}) => layout({
  title: '管理员登录',
  note,
  body: html`<section class="card auth">
  <h1>管理员登录</h1>
  <p class="muted">只有被指定为管理员的账户能登录。验证码发送到管理员邮箱，随后需要二步验证。</p>
  <p class="muted">登录成功后，此浏览器保留登录 30 天。退出登录或清除 Cookie 后需重新登录。</p>
  <form method="post" action="/login" class="stack" data-auth-form>
    <label for="email">邮箱</label>
    <input id="email" name="email" type="email" required autocomplete="email" value="${email}" dir="ltr">
    <button class="button primary" type="submit">发送验证码</button>
  </form>
</section>`,
});

export const verifyPage = ({ email, note = null, devCode = null }) => layout({
  title: '输入验证码',
  note,
  head: devCode ? html`<script src="${assetUrl('dev-code.js')}" defer></script>` : '',
  body: html`<section class="card auth">
  <h1>输入邮箱验证码</h1>
  ${devCode ? html`<p class="notice notice-ok" role="alert" data-dev-code="${devCode}">开发环境没有发信服务，验证码：<strong dir="ltr">${devCode}</strong></p>` : ''}
  <p class="muted">如果 ${email} 是管理员账户，验证码已发送。</p>
  <form method="post" action="/login/verify" class="stack" data-auth-form>
    <label for="code">6 位验证码</label>
    <input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" required maxlength="6" dir="ltr">
    <button class="button primary" type="submit">继续</button>
  </form>
  <a href="/login">重新输入邮箱</a>
</section>`,
});

export const totpPage = ({ setup = null, note = null }) => layout({
  title: '二步验证',
  note,
  body: html`<section class="card auth">
  <h1>${setup ? '绑定二步验证' : '二步验证'}</h1>
  ${setup
    ? html`<p>用身份验证器 App（如 1Password、Google Authenticator、Authy）扫描下面的二维码添加账户，然后填入 App 显示的 6 位验证码。</p>
  <figure class="totp-qr" aria-label="二步验证二维码">${raw(renderSVG(setup.url, { ecc: 'M', border: 2 }))}</figure>
  <p class="fine">无法扫码时手动输入密钥：</p>
  <p class="secret" dir="ltr"><code>${setup.secret.match(/.{1,4}/g).join(' ')}</code></p>
  <p class="fine">也可以在支持的 App 中打开：<a href="${setup.url}" dir="ltr">otpauth 链接</a>。二维码与密钥只显示在这次绑定过程中。</p>`
    : html`<p class="muted">输入身份验证器 App 显示的 6 位验证码。</p>`}
  <form method="post" action="/2fa" class="stack" data-auth-form>
    <label for="code">验证码</label>
    <input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" required maxlength="6" dir="ltr">
    <button class="button primary" type="submit">${setup ? '完成绑定' : '验证'}</button>
  </form>
</section>`,
});
