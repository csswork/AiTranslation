/**
 * 用户管理界面的页面。服务端输出 HTML；hono/html 会转义所有插值，嵌套的 html`` 片段原样输出。
 * 每个页面接收 ui（当前语言的 t/date/dateTime、配色、当前路径、链接配置）。
 *
 * 页头与页脚和官网（apps/web/public/index.html）使用相同的结构、类名和链接，
 * 只多出最右侧的账户入口；test/chrome.test.mjs 会对照官网检查链接是否一致。
 */
import { html } from 'hono/html';
import { k } from '../../src/i18n/index.js';
import { assetUrl } from './assets.js';
import { creditsToUnits, displayCredits } from '../../src/credits/units.js';
import { timeChart } from '../charts.js';
import { activityCharts } from '../credit-activity.js';

const GITHUB = 'https://github.com/csswork/AiTranslation';

const NAV = [
  { href: '/', label: k('账户总览'), key: 'overview' },
  { href: '/plans', label: k('套餐与订阅'), key: 'plans' },
  { href: '/billing', label: k('订单与账单'), key: 'billing' },
  { href: '/usage', label: k('用量与点数'), key: 'usage' },
  { href: '/account', label: k('邮箱与登录方式'), key: 'account' },
  { href: '/sessions', label: k('登录会话'), key: 'sessions' },
  { href: '/help', label: k('扩展与帮助'), key: 'help' },
];

/** 页头「功能」子菜单：官网的功能介绍页，顺序与官网页头一致（test/web.test.mjs 对照）。 */
const FEATURE_PAGES = [
  { page: 'selection-translation.html', label: k('划词翻译') },
  { page: 'hover-translation.html', label: k('悬停翻译') },
  { page: 'image-translation.html', label: k('图片翻译') },
  { page: 'pdf-translation.html', label: k('PDF 翻译') },
  { page: 'bilingual-reading.html', label: k('双语阅读') },
  { page: 'screenshot-translation.html', label: k('截图翻译') },
  { page: 'video-subtitles.html', label: k('在线视频双语字幕') },
  { page: 'video-translation.html', label: k('整份视频翻译') },
  { page: 'website-translation.html', label: k('整站翻译') },
  { page: 'element-translation.html', label: k('元素翻译') },
  { page: 'translation-panel.html', label: k('翻译面板') },
  { page: 'local-translation.html', label: k('本机翻译') },
];

/** 官网当前语言下的地址，例如 https://huaci.app/en/#features。 */
const site = (ui, page = '') => `${ui.links.website.replace(/\/?$/, '/')}${ui.locale.path ? `${ui.locale.path}/` : ''}${page}`;

// Google 官方四色 “G” 标志（品牌规范要求原样使用，不改颜色或比例）。
const googleLogo = html`<svg class="google-logo" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>`;

const globe = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9s1.3-6.4 3.8-9z"/></svg>`;
const sun = html`<svg class="i-sun only-dark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4"/></svg>`;
const moon = html`<svg class="i-moon only-light" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>`;

/** 账户入口里的圆形首字母：用户名第一个字符（不使用头像）；官网 main.js 用同样的规则。 */
const initial = (username) => (username[0] || '?').toUpperCase();

function header(ui, user) {
  const { t } = ui;
  // 没有脚本时，配色按钮提交到服务端：已手动选择则切到另一套，否则切到深色。
  const nextTheme = ui.theme === 'dark' ? 'light' : 'dark';
  return html`<header class="nav">
  <div class="nav-in">
    <a class="brand" href="${site(ui)}"><img src="${assetUrl('icon.png')}" alt="" width="26" height="26"><span>${t('划词')}</span></a>
    <nav class="nav-links">
      <details class="nav-menu">
        <summary>${t('功能')}</summary>
        <div class="nav-sub">
          <ul>${FEATURE_PAGES.map((item) => html`<li><a href="${site(ui, item.page)}">${t(item.label)}</a></li>`)}</ul>
          <a class="nav-sub-all" href="${site(ui, '#features')}">${t('全部功能')}</a>
        </div>
      </details>
      <a href="${site(ui, 'privacy.html')}">${t('隐私')}</a>
      <a href="${site(ui, 'pricing.html')}">${t('价格')}</a>
      <a href="${site(ui, 'install.html')}" class="hide-sm">${t('安装')}</a>
      <a href="${site(ui, 'changelog.html')}" class="hide-sm">${t('更新日志')}</a>
      <a href="${GITHUB}" target="_blank" rel="noopener" data-nav-github>GitHub</a>
      <form class="lang notranslate" translate="no" method="post" action="/preferences/lang" data-lang-form>
        ${globe}
        <input type="hidden" name="next" value="${ui.path}">
        <select name="lang" aria-label="${ui.locale.switchLabel}">${ui.locales.map((l) => html`<option value="${l.code}"${l.code === ui.locale.code ? html` selected` : ''} lang="${l.htmlLang}">${l.label}</option>`)}</select>
        <button class="lang-go" type="submit" data-lang-submit>${t('切换')}</button>
      </form>
      <form class="theme-form" method="post" action="/preferences/theme" data-theme-form data-cookie-domain="${ui.cookieDomain || ''}">
        <input type="hidden" name="theme" value="${nextTheme}">
        <input type="hidden" name="next" value="${ui.path}">
        <button class="theme-toggle" type="submit" aria-label="${t('切换配色')}" title="${t('切换配色')}"
          data-to-light="${t('切换到浅色')}" data-to-dark="${t('切换到深色')}">${sun}${moon}</button>
      </form>
      ${user
        ? html`<a class="account-link is-user" href="/" title="${t('账户总览')}"><span class="account-avatar" aria-hidden="true">${initial(user.username)}</span><span class="account-name">${user.username}</span></a>`
        : html`<a class="account-link is-login" href="/login">${t('登录')}</a>`}
    </nav>
  </div>
</header>`;
}

function footer(ui) {
  const { t } = ui;
  return html`<footer class="foot">
  <div class="wrap">
    <div class="foot-in">
      <p>${t('© 2026 Haibo · 以 GPL-3.0 发布')}</p>
      <nav class="foot-links">
        <a href="${GITHUB}" target="_blank" rel="noopener">GitHub</a>
        <a href="${site(ui, 'privacy.html')}">${t('隐私政策')}</a>
        <a href="${site(ui, 'terms.html')}">${t('服务条款')}</a>
        <a href="${site(ui, 'changelog.html')}">${t('更新日志')}</a>
        <a href="${GITHUB}/issues" target="_blank" rel="noopener">${t('反馈问题')}</a>
        <a href="mailto:${ui.links.support}">${ui.links.support}</a>
      </nav>
    </div>
    <p class="foot-note">${t('本项目为独立的开源作品，与 OpenAI、DeepSeek、DeepL 及其关联公司无任何隶属、授权或合作关系。 ChatGPT、DeepSeek、DeepL 等名称为其各自权利人的商标，此处仅用于说明本扩展可以接入的 API。')}</p>
  </div>
</footer>`;
}

const noticeBlock = (ui, notice) => (notice
  ? html`<p class="notice notice-${notice.kind}" role="${notice.kind === 'error' ? 'alert' : 'status'}">${ui.t(notice.key, notice.params)}</p>`
  : '');

export function layout(ui, { title, user = null, active = '', notice = null, body, head = '' }) {
  const { t } = ui;
  return html`<!doctype html>
<html lang="${ui.locale.htmlLang}" dir="${ui.locale.dir}"${ui.theme ? html` data-theme="${ui.theme}"` : ''}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title} · ${t('划词')}</title>
<link rel="icon" href="${assetUrl('icon.png')}">
<link rel="stylesheet" href="${assetUrl('account.css')}">
<script src="${assetUrl('account.js')}" defer></script>
${head}
</head>
<body class="${user ? 'signed-in' : 'signed-out'}"${user ? html` data-web-session` : ''}>
${header(ui, user)}
<div class="shell">
  ${user ? html`<nav class="side" aria-label="${t('账户导航')}"><ul>${NAV.map((item) => html`<li><a href="${item.href}"${item.key === active ? html` aria-current="page"` : ''}>${t(item.label)}</a></li>`)}</ul>
    <form method="post" action="/logout"><button class="link-button" type="submit">${t('退出登录')}</button></form></nav>` : ''}
  <main class="content">
    ${noticeBlock(ui, notice)}
    ${body}
  </main>
</div>
${footer(ui)}
</body>
</html>`;
}

/* ---------- U1 注册与登录 ---------- */

// Google 登录组件的界面语言代码（与本站语言代码大多相同，中文需要地区）。
const GSI_LANGUAGES = { 'zh-Hans': 'zh-CN', 'zh-Hant': 'zh-TW' };

/**
 * Google One Tap：浏览器里已登录 Google 时自动弹出“以某账号继续”。
 * 组件把签名的 ID token 交给 one-tap.js，再由这个隐藏表单提交到服务端校验；nonce 由服务端为本次页面生成。
 */
const oneTapHead = (ui) => html`<script src="https://accounts.google.com/gsi/client?hl=${GSI_LANGUAGES[ui.locale.code] || ui.locale.code}" async defer></script>
<script src="${assetUrl('one-tap.js')}" defer></script>`;
const oneTapForm = (ui, oneTap) => html`<form method="post" action="/auth/google/one-tap" data-one-tap data-client-id="${oneTap.clientId}" data-nonce="${oneTap.nonce}" data-auth-form hidden><input type="hidden" name="credential"><p class="auth-progress" role="status">${ui.t('处理中')}…</p></form>`;

export function loginPage(ui, { googleEnabled, oneTap = null, email = '', notice = null }) {
  const { t } = ui;
  return layout(ui, {
    title: t('登录'),
    notice,
    head: oneTap ? oneTapHead(ui) : '',
    body: html`<section class="card auth">
  <h1>${t('登录或注册')}</h1>
  <p class="muted">${t('输入邮箱获取验证码。未注册的邮箱验证后会自动创建账户并获得试用点数。')}</p>
  <form method="post" action="/login/email" class="stack" data-auth-form>
    <label for="email">${t('邮箱')}</label>
    <input id="email" name="email" type="email" autocomplete="email" required maxlength="254" value="${email}">
    <button class="button primary" type="submit">${t('发送验证码')}</button>
  </form>
  ${googleEnabled ? html`<div class="divider"><span>${t('或')}</span></div>
  <a class="button google-button" href="/auth/google" data-auth-link>${googleLogo}<span>${t('使用 Google 登录')}</span></a>` : ''}
  <p class="fine">${t('账户只保存邮箱和用户名，不保存姓名、头像等资料。')}</p>
  ${oneTap ? oneTapForm(ui, oneTap) : ''}
</section>`,
  });
}

/** 面向商店审核人员的英文专用入口，不加入公开导航或普通登录页面。 */
export function reviewLoginPage(ui, { error = null }) {
  return layout(ui, {
    title: 'Certification review access',
    body: html`<section class="card auth" lang="en" dir="ltr">
      <h1>Certification review access</h1>
      <p class="muted">Use the temporary credentials supplied in the certification notes. This signs in to a regular user account.</p>
      ${error ? html`<p role="alert">${error}</p>` : ''}
      <form method="post" action="/review-login" class="stack" data-auth-form>
        <label for="email">Email</label>
        <input id="email" name="email" type="email" autocomplete="username" required maxlength="254">
        <label for="credential">Review access key</label>
        <input id="credential" name="credential" type="password" autocomplete="current-password" required maxlength="100">
        <button class="button primary" type="submit">Sign in</button>
      </form>
      <p class="fine">Access expires on the date supplied with your credentials. Contact support@huaci.app if access needs renewal.</p>
    </section>`,
  });
}

export function verifyPage(ui, { title, email, action, resendAction, backHref, notice = null, user = null, active = '' }) {
  const { t } = ui;
  return layout(ui, {
    title,
    user,
    active,
    notice,
    body: html`<section class="card auth">
  <h1>${title}</h1>
  <p class="muted">${t('验证码已发送到 {email}，10 分钟内有效。', { email: html`<strong>${email}</strong>` })}</p>
  <form method="post" action="${action}" class="stack" data-auth-form>
    <label for="code">${t('6 位验证码')}</label>
    <input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" maxlength="7" required autofocus>
    <button class="button primary" type="submit">${t('验证')}</button>
  </form>
  <div class="row">
    <form method="post" action="${resendAction}" data-auth-form><button class="link-button" type="submit">${t('重新发送')}</button></form>
    <a href="${backHref}">${t('更换邮箱')}</a>
  </div>
</section>`,
  });
}

/* ---------- U2 账户总览 ---------- */

/** 按当前界面语言显示金额，例如 $2.99。amount 是十进制字符串。 */
const money = (ui, amount, currency) => new Intl.NumberFormat(ui.locale.htmlLang, { style: 'currency', currency }).format(Number(amount));
/** 订单金额是最小货币单位的整数。 */
const minorMoney = (ui, minor, currency) => money(ui, (minor / 100).toFixed(2), currency || 'USD');

const PLAN_LABELS = { monthly: k('月付'), yearly: k('年付'), month_pass: k('一次性月付'), year_pass: k('一次性年付') };
const ONE_TIME = ['month_pass', 'year_pass'];
const SUB_STATUS_LABELS = {
  active: k('生效中'),
  trialing: k('生效中'),
  paid: k('生效中'),
  scheduled_cancel: k('已取消续订，本期结束前仍可使用'),
  past_due: k('扣款失败，正在重试'),
  unpaid: k('扣款失败'),
  paused: k('已暂停'),
  canceled: k('已取消'),
  expired: k('已到期'),
};
const subStatus = (ui, status) => (SUB_STATUS_LABELS[status] ? ui.t(SUB_STATUS_LABELS[status]) : status);

export function overviewPage(ui, { user, state, usage, notice }) {
  const { t } = ui;
  const sub = state.subscription;
  const num = (value) => new Intl.NumberFormat(ui.locale.htmlLang).format(value);
  const compact = (value) => new Intl.NumberFormat(ui.locale.htmlLang, { notation: 'compact', maximumFractionDigits: 2 }).format(value);
  const dayLabel = new Intl.DateTimeFormat(ui.locale.htmlLang, { month: 'numeric', day: 'numeric', timeZone: 'UTC' });
  const labelFormat = (day) => dayLabel.format(new Date(`${day}T00:00:00Z`));
  const tooltipDate = new Intl.DateTimeFormat(ui.locale.htmlLang, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
  const dateLabels = usage.days.map((d) => d.day);
  const totals = usage.totals;
  const consumed = displayCredits(totals.credits_units);
  const creditsLabel = sub ? t('翻译字符数') : t('点数消耗');
  const creditsValue = sub ? num(totals.chars) : consumed;
  const series = (name, field, kind, cls = 'usage-primary') => ({
    name: String(name), values: usage.days.map((d) => Number(d[field])), kind, cls, field,
  });
  const emptyChart = html`<div class="overview-empty" role="status">${t('所选范围内暂无可展示的数据。')}</div>`;
  const chart = (items, options = {}) => timeChart({
    labels: dateLabels, series: items, width: 410, height: 230, axisFormat: compact, labelFormat,
    format: (_, s, i) => num(usage.days[i][s.field]), showLegend: false,
    interactive: true, tooltipDateFormat: (day) => `${tooltipDate.format(new Date(`${day}T00:00:00Z`))} UTC`, ...options,
  }) || emptyChart;
  const consumption = series(creditsLabel, sub ? 'chars' : 'credits_units', 'bar');
  // 仅 SVG 坐标用展示点数；汇总与提示文字继续从 BigInt 整数额度精确格式化。
  if (!sub) consumption.values = consumption.values.map((value) => value / 500);
  return layout(ui, {
    title: t('账户总览'),
    user,
    active: 'overview',
    notice,
    head: html`<script src="${assetUrl('chart-tooltip.js')}" defer></script>`,
    body: html`<div class="overview">
  <div class="overview-heading">
    <div><h1>${t('账户总览')}</h1><p class="overview-identity">${user.username}<span aria-hidden="true"> · </span>${user.email}</p></div>
    <div class="overview-balance">
      <span>${sub ? t('托管翻译') : t('剩余点数')}</span>
      ${sub ? html`<strong data-unlimited>${t('无限使用')}</strong>` : html`<strong data-balance>${state.credits.balance}<span class="unit">${t('点')}</span></strong>`}
    </div>
  </div>
  <div class="overview-toolbar">
    <form method="get" action="/" class="overview-filters">
      <label class="overview-filter"><span>${t('时间范围')}</span><select name="period">
        ${[['month', k('本月')], ['7d', k('近 7 天')], ['30d', k('近 30 天')]].map(([value, label]) => html`<option value="${value}"${usage.period === value ? html` selected` : ''}>${t(label)}</option>`)}
      </select></label>
      <label class="overview-filter"><span>${t('翻译类型')}</span><select name="kind">
        ${[['all', k('全部')], ['text', k('文字')], ['image', k('图片识别')]].map(([value, label]) => html`<option value="${value}"${usage.kind === value ? html` selected` : ''}>${t(label)}</option>`)}
      </select></label>
      <button class="button" type="submit">${t('筛选')}</button>
      ${usage.period !== 'month' || usage.kind !== 'all' ? html`<a class="overview-reset" href="/">${t('清除筛选条件')}</a>` : ''}
    </form>
    <a class="overview-detail" href="/usage">${t('查看用量')} <span aria-hidden="true">↗</span></a>
  </div>
  <div class="overview-metrics">
    <section class="overview-metric"><h2>${creditsLabel}</h2><p data-metric="consumed">${creditsValue}${!sub ? html`<span>${t('点')}</span>` : ''}</p></section>
    <section class="overview-metric"><h2>${t('请求次数')}</h2><p data-metric="requests">${num(totals.requests)}</p></section>
    <section class="overview-metric"><h2>${t('模型用量')}</h2><p data-metric="tokens">${num(totals.input + totals.output)}<span>${t('词元')}</span></p></section>
  </div>
  <section class="overview-chart overview-chart-main" data-chart="consumed">
    <div class="overview-chart-head"><h2>${creditsLabel}<span>${creditsValue}${!sub ? html` ${t('点')}` : ''}</span></h2><span class="overview-timezone">UTC</span></div>
    ${chart([consumption], { width: 820, height: 270, format: (_, s, i) => sub ? num(usage.days[i].chars) : `${displayCredits(usage.days[i].credits_units)} ${t('点')}` })}
  </section>
  <div class="overview-chart-grid">
    <section class="overview-chart" data-chart="requests">
      <div class="overview-chart-head"><h2>${t('请求次数')}<span>${num(totals.requests)}</span></h2></div>
      ${chart([series(t('请求次数'), 'requests')])}
    </section>
    <section class="overview-chart" data-chart="tokens">
      <div class="overview-chart-head"><h2>${t('模型用量')}<span>${num(totals.input + totals.output)}</span></h2></div>
      ${chart([series(t('输入词元'), 'input', 'bar'), series(t('输出词元'), 'output', 'bar', 'usage-secondary')], { stacked: true, showLegend: true,
        tooltipItems: (i) => [
          { label: String(t('输入词元')), value: num(usage.days[i].input), tone: 'usage-primary' },
          { label: String(t('输出词元')), value: num(usage.days[i].output), tone: 'usage-secondary' },
          { label: String(t('模型用量')), value: num(usage.days[i].input + usage.days[i].output), total: true },
        ],
      })}
    </section>
  </div>
  <p class="overview-note">${t('仅统计托管服务用量，不包含自带 API Key 的请求。时间以 UTC 统计，失败请求不扣点。')}</p>
  <div class="overview-footer">
    <div class="overview-plan"><span class="overview-plan-dot" aria-hidden="true"></span><strong>${sub ? t(PLAN_LABELS[sub.plan] || k('订阅')) : t('暂无订阅')}</strong>
      ${sub ? html`<span>${subStatus(ui, sub.status)}</span>${sub.periodEnd ? html`<span>${sub.renews ? t('下次续费') : t('有效期至')} ${ui.date(sub.periodEnd)}</span>` : ''}<a href="/billing">${t('管理订阅与账单')}</a>` : html`<a href="/plans">${t('查看订阅方案')}</a>`}
    </div>
    <a href="/account">${t('管理邮箱与登录方式')}</a>
  </div>
</div>`,
  });
}

/* ---------- U3 / U4 订阅与账单（Creem） ---------- */

const planCard = (ui, { plan, price, original, currency, period, note, featured, checkoutEnabled, renewing = false }) => {
  const { t } = ui;
  const oneTime = ONE_TIME.includes(plan);
  return html`<section class="card plan${featured ? ' featured' : ''}" data-plan="${plan}">
  ${featured ? html`<span class="plan-flag">${t('更划算')}</span>` : ''}
  <h2>${t(PLAN_LABELS[plan])}</h2>
  <p class="price"><span class="now" dir="ltr">${money(ui, price, currency)}</span><span class="per">${period}</span></p>
  ${(original && Number(original) > Number(price)) || note
    ? html`<p class="was">${original && Number(original) > Number(price) ? html`<s dir="ltr">${money(ui, original, currency)}</s> ` : ''}${note ? html`<span class="tag">${note}</span>` : ''}</p>`
    : ''}
  <ul class="perks">
    <li>${t('托管翻译无限使用')}</li>
    <li>${t('无需自己的 API Key')}</li>
    <li>${t('划词、整段、网页区域和字幕翻译')}</li>
    ${oneTime
      ? html`<li>${t('不自动续费，到期前可续买，时间接着往后算')}</li>
    <li>${t('可用支付宝等方式付款（以结账页显示为准）')}</li>`
      : html`<li>${t('随时取消，本期结束前仍可使用')}</li>`}
    <li>${t('首次付款 7 天内可申请全额退款')}</li>
  </ul>
  ${checkoutEnabled
    ? html`<form method="post" action="/billing/checkout"><input type="hidden" name="plan" value="${plan}"><button class="button primary wide" type="submit">${oneTime ? (renewing ? t('续买') : t('立即购买')) : t('立即订阅')}</button></form>`
    : html`<button class="button primary wide" type="button" disabled>${t('即将开放')}</button>`}
</section>`;
};

/**
 * 套餐页。plans 是已配置 Creem 商品的方案：自动续订的月付 / 年付，以及可选的一次性月付 / 年付（可用支付宝）。
 * 已有自动续订的订阅时只显示订阅状态；一次性方案未到期时只显示续买，不卖自动续订（服务端同样拦下）。
 */
export function plansPage(ui, { user, state, pricing, checkoutEnabled, plans = [], notice }) {
  const { t } = ui;
  const sub = state.subscription;
  const save = (yearly, monthly) => Math.round((1 - Number(yearly) / (Number(monthly) * 12)) * 100);
  const saveNote = (n) => (n > 0 ? t('比月付省 {n}%', { n }) : '');
  const passPlans = ONE_TIME.filter((plan) => checkoutEnabled && plans.includes(plan));
  const passCards = passPlans.length
    ? html`<h2 class="plans-group">${t('一次性购买')}</h2>
<p class="fine">${t('付一次用一段时间，不自动续费。结账页会按你所在地区显示可用的付款方式，例如支付宝。')}</p>
<div class="plans" data-plans="one-time">
  ${passPlans.map((plan) => planCard(ui, {
    plan, ...pricing[plan], currency: pricing.currency, checkoutEnabled, renewing: Boolean(sub?.oneTime),
    period: t('{n} 天', { n: plan === 'month_pass' ? 30 : 365 }),
    note: plan === 'year_pass' ? saveNote(save(pricing.year_pass.price, pricing.month_pass.price)) : '',
  }))}
</div>`
    : '';
  const legal = html`<p class="fine">${t('付款由 Creem 处理并开具收据，价格可能另加所在地区的税费。本站不接触你的银行卡信息。')}</p>
<p class="fine">${t('「无限使用」指个人日常使用，按合理使用原则不限次数。订阅自动续订，可随时取消。')} <a href="${site(ui, 'terms.html')}">${t('服务条款')}</a> · <a href="mailto:${ui.links.support}">${ui.links.support}</a></p>`;
  let body;
  if (sub && !sub.oneTime) {
    body = html`<section class="card">
  <h2>${t('你已订阅')}</h2>
  <p>${t('当前方案：{plan}，{status}。', { plan: t(PLAN_LABELS[sub.plan] || k('订阅')), status: subStatus(ui, sub.status) })}</p>
  <a href="/billing">${t('管理订阅与账单')}</a>
</section>`;
  } else if (sub) {
    body = html`<section class="card" data-pass-active>
  <h2>${t('一次性方案生效中')}</h2>
  <p>${t('当前方案：{plan}，有效期至 {date}。到期前续买，时间会接着往后算。', { plan: t(PLAN_LABELS[sub.plan]), date: ui.date(sub.periodEnd) })}</p>
  <a href="/billing">${t('查看付款记录')}</a>
</section>
${passCards}
${legal}`;
  } else {
    body = html`<p class="lead">${t('一个方案，托管翻译无限使用。赠送点数用完后订阅即可，扩展里的自带 Key 模式始终免费。')}</p>
${passCards ? html`<h2 class="plans-group">${t('自动续订')}</h2>` : ''}
<div class="plans">
  ${planCard(ui, { plan: 'monthly', ...pricing.monthly, currency: pricing.currency, period: t('每月'), checkoutEnabled })}
  ${planCard(ui, { plan: 'yearly', ...pricing.yearly, currency: pricing.currency, period: t('每年'), note: saveNote(save(pricing.yearly.price, pricing.monthly.price)), featured: true, checkoutEnabled })}
</div>
${passCards}
${legal}`;
  }
  return layout(ui, {
    title: t('套餐与订阅'),
    user,
    active: 'plans',
    notice,
    body: html`<h1>${t('套餐与订阅')}</h1>
${body}`,
  });
}

const ORDER_STATUS_LABELS = { paid: k('已付款'), refunded: k('已退款'), partially_refunded: k('部分退款'), disputed: k('争议处理中') };

/**
 * 刚付款、回调还没到时的提示：页面每 5 秒刷新一次（不用脚本），回调写入后由路由换成「已确认」。
 * 超过 10 分钟仍未确认时停止刷新，提示稍后再看或联系客服。
 */
function pendingPayment(ui, pending) {
  const { t } = ui;
  if (!pending) return '';
  return pending.late
    ? html`<p class="notice notice-error" role="status" data-payment-pending="late">${t('还没有收到这笔付款的确认。如果已经扣款，请稍后刷新本页；仍未生效请联系 {email}。', { email: ui.links.support })}</p>`
    : html`<p class="notice notice-ok" role="status" data-payment-pending>${t('付款成功，正在确认订阅，通常只需几秒。本页会自动刷新，无需重复付款。')}</p>`;
}

export function billingPage(ui, { user, subscription, pass = null, orders, pending = null, portalEnabled, notice }) {
  const { t } = ui;
  const pendingRow = pending
    ? html`<tr data-order-pending>
      <td>${ui.dateTime(pending.startedAt)}</td>
      <td>${t(PLAN_LABELS[pending.plan])}</td>
      <td class="num">—</td>
      <td>${t('确认中')}</td>
    </tr>`
    : '';
  return layout(ui, {
    title: t('订单与账单'),
    user,
    active: 'billing',
    notice,
    head: pending && !pending.late ? html`<meta http-equiv="refresh" content="5">` : '',
    body: html`<h1>${t('订单与账单')}</h1>
${pendingPayment(ui, pending)}
${subscription || !(pass || ONE_TIME.includes(pending?.plan)) ? html`<section class="card">
  <h2>${t('订阅')}</h2>
  ${subscription
    ? html`<dl class="facts">
      <dt>${t('方案')}</dt><dd>${t(PLAN_LABELS[subscription.plan] || k('订阅'))}</dd>
      <dt>${t('状态')}</dt><dd>${subStatus(ui, subscription.status)}</dd>
      ${subscription.current_period_end ? html`<dt>${t('本期结束')}</dt><dd>${ui.date(subscription.current_period_end)}</dd>` : ''}
    </dl>
    ${portalEnabled && subscription.provider_customer_id
      ? html`<form method="post" action="/billing/portal"><button class="button" type="submit">${t('管理订阅、付款方式与发票')}</button></form>
    <p class="fine">${t('将打开 Creem 的订阅管理页面，可以取消续订、更换付款方式和下载发票。')}</p>`
      : ''}`
    : pending
      ? html`<p class="muted">${t('订阅确认中，确认后自动生效。')}</p>`
      : html`<p class="muted">${t('暂无订阅。')}</p><a href="/plans">${t('查看订阅方案')}</a>`}
</section>` : ''}
${pass ? html`<section class="card" data-pass-active>
  <h2>${t('一次性方案')}</h2>
  <dl class="facts">
    <dt>${t('方案')}</dt><dd>${t(PLAN_LABELS[pass.plan])}</dd>
    <dt>${t('有效期至')}</dt><dd>${ui.date(pass.current_period_end)}</dd>
  </dl>
  <p class="fine">${t('不自动续费，到期前可续买，时间接着往后算')} · <a href="/plans">${t('续买')}</a></p>
</section>` : ''}
<section class="card">
  <h2>${t('付款记录')}</h2>
  ${orders.length || pending ? html`<div class="table-wrap"><table>
    <thead><tr><th>${t('时间')}</th><th>${t('方案')}</th><th class="num">${t('金额（税前）')}</th><th>${t('状态')}</th></tr></thead>
    <tbody>${pendingRow}${orders.map((o) => html`<tr>
      <td>${ui.dateTime(o.created_at)}</td>
      <td>${o.plan ? t(PLAN_LABELS[o.plan]) : '—'}</td>
      <td class="num" dir="ltr">${minorMoney(ui, o.amount, o.currency)}</td>
      <td>${ORDER_STATUS_LABELS[o.status] ? t(ORDER_STATUS_LABELS[o.status]) : o.status}</td>
    </tr>`)}</tbody>
  </table></div>` : html`<p class="muted">${t('还没有付款记录。')}</p>`}
</section>`,
  });
}

/* ---------- U5 用量与点数记录 ---------- */

const ENTRY_LABELS = {
  trial_grant: k('注册赠送'),
  guest_grant: k('试用赠送'),
  transfer: k('试用点数转入'),
  adjust: k('客服补发'),
  usage: k('托管翻译扣点'),
  refund: k('失败返还'),
  void: k('点数作废'),
};
const KIND_LABELS = { text: k('文字'), image: k('图片识别') };
const STATUS_LABELS = { ok: k('成功'), failed: k('失败（已返还）'), pending: k('处理中') };

const SHARED_FEATURE_LABELS = {
  selection: k('划词翻译'), panel: k('翻译面板'), page: k('网页区域翻译'), site: k('整站翻译'), image: k('图片翻译'),
  screenshot: k('截图翻译'), pdf: k('整份 PDF 翻译'), reader: k('双语阅读'), subtitle: k('视频字幕'),
  stream: k('在线视频双语字幕'), alternatives: k('其他译法'),
};
const SHARED_PROVIDER_NAMES = { openai: 'ChatGPT', deepseek: 'DeepSeek', deepl: 'DeepL', local: k('本机翻译') };

/** 用户在扩展里自愿分享的「自带 Key / 本机翻译」功能使用情况，可一键删除。没有记录时整段不显示。 */
function sharedUsageSection(ui, shared) {
  const { t } = ui;
  if (!shared?.rows.length) return '';
  return html`<section class="card" id="shared-usage">
  <h2>${t('你分享的功能使用情况')}</h2>
  <p class="fine">${t('你在扩展设置里开启了「分享功能使用情况」。这里是最近 30 天收到的汇总：只有日期、功能、平台和次数，不含原文、译文或所在网页。')}</p>
  <div class="table-wrap"><table data-shared-usage>
    <thead><tr><th>${t('功能')}</th><th>${t('平台')}</th><th class="num">${t('天数')}</th><th class="num">${t('次数')}</th></tr></thead>
    <tbody>${shared.rows.map((r) => html`<tr>
      <td>${t(SHARED_FEATURE_LABELS[r.key])}</td>
      <td>${r.provider === 'local' ? t(SHARED_PROVIDER_NAMES.local) : SHARED_PROVIDER_NAMES[r.provider]}</td>
      <td class="num">${r.days}</td>
      <td class="num">${r.requests}</td>
    </tr>`)}</tbody>
  </table></div>
  <p class="fine">${t('记录保留 {days} 天。要停止分享，请在扩展设置里关闭开关。', { days: shared.retentionDays })}</p>
  <form method="post" action="/usage/shared/delete"><button class="btn ghost small" type="submit">${t('删除全部分享记录')}</button></form>
</section>`;
}

export function usagePage(ui, { user, activity, shared = null, notice = null }) {
  const { t } = ui;
  const { income: entries, expenses, events } = activity;
  return layout(ui, {
    title: t('用量与点数'),
    user,
    active: 'usage',
    notice,
    head: html`<script src="${assetUrl('chart-tooltip.js')}" defer></script>`,
    body: html`<h1>${t('用量与点数')}</h1>
${activityCharts(ui, activity, { action: '/usage' })}
<section class="card">
  <h2>${t('点数收入')}</h2>
  <p class="fine">${t('点数按实际用量扣减，显示保留两位小数，实际余额以服务端精确记录为准。')}</p>
  <p class="fine">${t('点数收入列出最近 {count} 条记录，不受图表时间范围影响。', { count: activity.limit })}</p>
  ${entries.length ? html`<div class="table-wrap"><table data-ledger="income">
    <thead><tr><th>${t('时间')}</th><th>${t('类型')}</th><th class="num">${t('点数')}</th><th>${t('到期')}</th></tr></thead>
    <tbody>${entries.map((e) => html`<tr>
      <td>${ui.dateTime(e.created_at)}</td>
      <td>${ENTRY_LABELS[e.entry_type] ? t(ENTRY_LABELS[e.entry_type]) : e.entry_type}</td>
      <td class="num" dir="ltr">${displayCredits(e.amount_units, { signed: true })}</td>
      <td>${e.expires_at ? ui.dateTime(e.expires_at) : t('不过期')}</td>
    </tr>`)}</tbody>
  </table></div>` : html`<p class="muted">${t('暂无点数记录。')}</p>`}
</section>
<details class="card activity-details">
  <summary>${t('支出明细')}<span>${expenses.length}</span></summary>
  ${expenses.length ? html`<div class="table-wrap"><table data-ledger="expense">
    <thead><tr><th>${t('时间')}</th><th>${t('类型')}</th><th class="num">${t('点数')}</th></tr></thead>
    <tbody>${expenses.map((e) => html`<tr><td>${ui.dateTime(e.created_at)}</td>
      <td>${ENTRY_LABELS[e.entry_type] ? t(ENTRY_LABELS[e.entry_type]) : e.entry_type}</td>
      <td class="num" dir="ltr">${displayCredits(e.amount_units, { signed: true })}</td></tr>`)}</tbody>
  </table></div>` : html`<p class="muted">${t('暂无点数记录。')}</p>`}
</details>
<details class="card activity-details">
  <summary>${t('请求明细')}<span>${events.length}</span></summary>
  ${events.length ? html`<div class="table-wrap"><table>
    <thead><tr><th>${t('时间')}</th><th>${t('类型')}</th><th class="num">${t('字数')}</th><th class="num">${t('点数')}</th><th>${t('结果')}</th></tr></thead>
    <tbody>${events.map((e) => html`<tr data-status="${e.status}">
      <td>${ui.dateTime(e.created_at)}</td>
      <td>${KIND_LABELS[e.kind] ? t(KIND_LABELS[e.kind]) : e.kind}</td>
      <td class="num">${e.chars}</td>
      <td class="num" dir="ltr">${e.audience === 'subscriber' ? t('订阅') : displayCredits(e.status === 'failed' ? 0n : -BigInt(e.cost_units))}</td>
      <td>${STATUS_LABELS[e.status] ? t(STATUS_LABELS[e.status]) : e.status}</td>
    </tr>`)}</tbody>
  </table></div>` : html`<p class="muted">${t('还没有托管翻译请求。在扩展里选择「点数翻译」后，每次请求会显示在这里。')}</p>`}
  <p class="fine">${t('不保存原文或译文。')}</p>
</details>
${sharedUsageSection(ui, shared)}`,
  });
}

/* ---------- U6 邮箱、用户名与登录方式 ---------- */

export function accountPage(ui, { user, identities, googleEnabled, notice, username = user.username, newEmail = '' }) {
  const { t } = ui;
  const google = identities.find((i) => i.provider === 'google');
  return layout(ui, {
    title: t('邮箱与登录方式'),
    user,
    active: 'account',
    notice,
    body: html`<h1>${t('邮箱、用户名与登录方式')}</h1>
<section class="card">
  <h2>${t('用户名')}</h2>
  <form method="post" action="/account/username" class="stack narrow">
    <label for="username">${t('新用户名')}</label>
    <input id="username" name="username" required minlength="3" maxlength="24" pattern="[A-Za-z0-9_\\-]{3,24}" value="${username}" autocomplete="username" dir="ltr">
    <p class="fine">${t('3–24 位，小写字母、数字、下划线或短横线。')}</p>
    <button class="button" type="submit">${t('保存用户名')}</button>
  </form>
</section>
<section class="card">
  <h2>${t('邮箱')}</h2>
  <p>${t('当前邮箱：{email}（已验证）', { email: html`<strong>${user.email}</strong>` })}</p>
  <form method="post" action="/account/email" class="stack narrow">
    <label for="new-email">${t('新邮箱')}</label>
    <input id="new-email" name="email" type="email" required maxlength="254" value="${newEmail}" autocomplete="email" dir="ltr">
    <button class="button" type="submit">${t('发送验证码到新邮箱')}</button>
  </form>
</section>
<section class="card">
  <h2>${t('登录方式')}</h2>
  <ul class="methods">
    <li><span>${t('邮箱验证码')}</span><span class="muted">${t('始终可用')}</span></li>
    ${googleEnabled || google ? html`<li><span>Google</span>${google
      ? html`<span class="muted">${t('已绑定 · {date}', { date: ui.date(google.created_at) })}</span>
        <form method="post" action="/account/google/unlink"><button class="link-button" type="submit">${t('解除绑定')}</button></form>`
      : html`<form method="post" action="/auth/google/link" data-auth-form><button class="button google-button compact" type="submit">${googleLogo}<span>${t('绑定 Google')}</span></button></form>`}</li>` : ''}
  </ul>
  <p class="fine">${t('绑定新的登录方式不会重复发放试用点数。Google 只用于验证身份，不保存姓名或头像。')}</p>
</section>`,
  });
}

/* ---------- U7 登录会话 ---------- */

const CLIENT_LABELS = { web: k('网站'), extension: k('Chrome 扩展') };

export function sessionsPage(ui, { user, sessions, currentId, notice }) {
  const { t } = ui;
  return layout(ui, {
    title: t('登录会话'),
    user,
    active: 'sessions',
    notice,
    body: html`<h1>${t('登录会话')}</h1>
<section class="card">
  <p class="muted">${t('这里列出仍然有效的网站和扩展登录。会话不记录设备型号或位置。')}</p>
  <div class="table-wrap"><table>
    <thead><tr><th>${t('类型')}</th><th>${t('登录时间')}</th><th>${t('最近使用')}</th><th>${t('到期')}</th><th></th></tr></thead>
    <tbody>${sessions.map((s) => html`<tr data-client="${s.client}">
      <td>${CLIENT_LABELS[s.client] ? t(CLIENT_LABELS[s.client]) : s.client}${s.id === currentId ? html` <span class="tag">${t('当前')}</span>` : ''}</td>
      <td>${ui.dateTime(s.created_at)}</td>
      <td>${ui.dateTime(s.last_used_at)}</td>
      <td>${ui.dateTime(s.expires_at)}</td>
      <td>${s.id === currentId ? '' : html`<form method="post" action="/sessions/${s.id}/revoke"><button class="link-button" type="submit">${t('退出')}</button></form>`}</td>
    </tr>`)}</tbody>
  </table></div>
  ${sessions.length > 1 ? html`<form method="post" action="/sessions/revoke-others"><button class="button" type="submit">${t('退出其他全部会话')}</button></form>` : ''}
</section>`,
  });
}

/* ---------- U8 扩展与帮助 ---------- */

export function helpPage(ui, { user }) {
  const { t } = ui;
  return layout(ui, {
    title: t('扩展与帮助'),
    user,
    active: 'help',
    body: html`<h1>${t('扩展与帮助')}</h1>
<section class="card">
  <h2>${t('两种翻译模式')}</h2>
  <dl class="facts wide">
    <dt>${t('托管翻译')}</dt><dd>${t('由我们的服务完成翻译，无需自己的 API Key：用赠送点数，或订阅后无限使用。')}</dd>
    <dt>${t('自带 Key')}</dt><dd>${t('在扩展设置里填写 OpenAI、DeepSeek 或 DeepL 的 API Key，请求直接发给你选择的服务商。Key 只保存在你的浏览器里，本网站不接收也无法读取。')}</dd>
  </dl>
</section>
<section class="card">
  <h2>${t('链接')}</h2>
  <ul class="links">
    ${ui.links.extension ? html`<li><a href="${ui.links.extension}">${t('安装 Chrome 扩展')}</a></li>` : ''}
    <li><a href="${site(ui)}">${t('使用说明与产品介绍')}</a></li>
    <li><a href="${ui.links.feedback}">${t('问题反馈')}</a></li>
  </ul>
</section>`,
  });
}

/* ---------- 扩展安装后的欢迎页 ---------- */

export function welcomePage(ui, { user, outcome, claimOutcome, balance, signupCredits }) {
  const { t } = ui;
  const balanceDisplay = displayCredits(balance ?? 0n);
  signupCredits = displayCredits(creditsToUnits(signupCredits));
  let heading = t('欢迎使用划词');
  let message;
  if (outcome === 'restored') {
    heading = t('欢迎回来');
    message = t('已恢复你之前的免费点数，剩余 {n} 点。', { n: balanceDisplay });
  } else if (outcome === 'already_member') {
    message = t('这个浏览器已经领取过免费点数。登录你的账户即可继续使用。');
  } else if (outcome === 'invalid') {
    message = t('选中网页上的文字，点击翻译按钮或右键「翻译」即可使用。');
  } else if (claimOutcome === 'ip_limited' || claimOutcome === 'daily_cap') {
    message = t('这次没有领到免费点数（同一网络领取次数已满或今日名额已发完）。注册即送 {n} 点。', { n: signupCredits });
  } else {
    message = t('已送你 {n} 点免费点数，不用注册，选中网页上的文字即可翻译。', { n: balanceDisplay });
  }
  return layout(ui, {
    title: heading,
    user,
    body: html`<section class="card auth welcome" data-outcome="${outcome}">
  <img class="consent-mark" src="${assetUrl('icon.png')}" alt="" width="56" height="56">
  <h1>${heading}</h1>
  <p class="lead">${message}</p>
  <ol class="steps">
    <li>${t('在任意网页选中文字')}</li>
    <li>${t('点击出现的翻译按钮，或右键选择「翻译」')}</li>
    <li>${t('点数用完后注册即送 {n} 点，订阅可无限使用', { n: signupCredits })}</li>
  </ol>
  ${user
    ? html`<a class="button" href="/">${t('查看我的账户')}</a>`
    : html`<a class="button primary" href="/login">${outcome === 'already_member' ? t('登录') : t('注册 / 登录，再送 {n} 点', { n: signupCredits })}</a>
  <p class="fine">${t('在这个浏览器登录后，扩展会自动切换到你的账户，剩余的免费点数一并转入。')}</p>`}
</section>`,
  });
}

/* ---------- 扩展登录授权 ---------- */

export function extensionConsentPage(ui, { user }) {
  const { t } = ui;
  return layout(ui, {
    title: t('允许扩展登录'),
    user,
    body: html`<section class="card auth consent">
  <img class="consent-mark" src="${assetUrl('icon.png')}" alt="" width="48" height="48">
  <h1>${t('允许划词扩展登录？')}</h1>
  <p>${t('扩展将以 {username} 的身份查看点数、试用与订阅状态，并在你选择「点数翻译」时使用点数。', { username: html`<strong>${user.username}</strong>` })}</p>
  <p class="fine">${t('扩展只获得自己的登录会话，不会读取你的网站登录状态；随时可以在「登录会话」里退出。')}</p>
  <form method="post" action="/extension/authorize/confirm" class="stack" data-auth-form>
    <button class="button primary" type="submit" name="decision" value="approve">${t('允许并返回扩展')}</button>
    <button class="button" type="submit" name="decision" value="deny">${t('取消')}</button>
  </form>
</section>`,
  });
}

export function errorPage(ui, { status, user = null, message: messageKey = null }) {
  const { t } = ui;
  const title = status === 404 ? t('页面不存在') : t('出错了');
  const message = messageKey ? t(messageKey) : status === 404 ? t('找不到这个页面。') : t('服务暂时不可用，请稍后再试。');
  return layout(ui, {
    title,
    user,
    body: html`<section class="card empty"><h1>${title}</h1><p>${message}</p><a href="/">${t('返回首页')}</a></section>`,
  });
}
