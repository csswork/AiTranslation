/**
 * 管理端的页面外壳：分组导航、页头，以及当前请求的上下文（配色、路径与查询参数）。
 * 服务端渲染，不依赖脚本也能用；样式沿用用户端的 account.css，另加 admin.css。
 */
import { html } from 'hono/html';
import { assetUrl } from '../account/assets.js';
import { currentTimeZone } from './format.js';

const NAV = [
  ['', [['/', '概览', 'overview']]],
  ['用户', [['/installs', '安装', 'installs'], ['/users', '用户', 'users'], ['/audience', '地区与语言', 'audience']]],
  ['使用', [['/features', '功能统计', 'features'], ['/api-usage', 'API 用量', 'api'], ['/performance', '性能', 'performance'], ['/events', '异常', 'events']]],
  ['收入', [['/business', '经营收支', 'business'], ['/subscriptions', '订阅与订单', 'subscriptions'], ['/ledger', '点数账本', 'ledger']]],
  ['系统', [['/radar', '推广机会', 'radar'], ['/settings', '规则与服务配置', 'settings'], ['/audit', '操作审计', 'audit']]],
];

/**
 * 当前请求的配色、路径与查询参数，由路由在渲染前设置（withPage）。渲染是同步的，不会与其他请求交错。
 */
const EMPTY = { theme: null, cookieDomain: '', path: '/', query: {} };
let pageContext = EMPTY;
export function withPage(context, render) {
  pageContext = { ...EMPTY, ...context };
  try {
    return render();
  } finally {
    pageContext = EMPTY;
  }
}
export const pageQuery = () => pageContext.query;
export const pagePath = () => pageContext.path;

/**
 * 当前页面的地址，只改 changes 里的参数（空值表示去掉），其余条件都保留：
 * 换时间范围不丢筛选，点表头排序不丢搜索词。
 */
export function urlWith(changes = {}, hash = '') {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries({ ...pageContext.query, ...changes })) {
    if (value !== null && value !== undefined && value !== '') params.set(key, value);
  }
  const query = params.toString();
  return `${pageContext.path}${query ? `?${query}` : ''}${hash}`;
}

// 配色切换与用户端相同：图标表示「点了会变成什么」，脚本（account.js）负责不刷新切换，没有脚本时提交给服务端。
const sun = html`<svg class="i-sun only-dark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4"/></svg>`;
const moon = html`<svg class="i-moon only-light" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>`;

const notice = (n) => (n ? html`<p class="notice notice-${n.kind}" role="${n.kind === 'error' ? 'alert' : 'status'}">${n.text}</p>` : '');

/** theme 来自与用户端、官网共用的 theme Cookie（light / dark，未设置时跟随系统）。charts 为页面加载图表提示脚本。 */
export function layout({ title, admin = null, active = '', note = null, body, head = '', charts = false }) {
  const { theme, cookieDomain, path } = pageContext;
  return html`<!doctype html>
<html lang="zh-CN"${theme ? html` data-theme="${theme}"` : ''}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title} · 管理端</title>
<link rel="icon" href="${assetUrl('icon.png')}">
<link rel="stylesheet" href="${assetUrl('account.css')}">
<link rel="stylesheet" href="${assetUrl('admin.css')}">
<script src="${assetUrl('account.js')}" defer></script>
${admin ? html`<script src="${assetUrl('admin.js')}" defer></script>` : ''}
${charts ? html`<script src="${assetUrl('chart-tooltip.js')}" defer></script>` : ''}
${head}
</head>
<body class="admin ${admin ? 'signed-in' : 'signed-out'}">
<header class="admin-bar">
  <strong><img src="${assetUrl('icon.png')}" alt="" width="22" height="22"> 划词 · 管理端</strong>
  <form class="theme-form" method="post" action="/preferences/theme" data-theme-form data-cookie-domain="${cookieDomain || ''}">
    <input type="hidden" name="theme" value="${theme === 'dark' ? 'light' : 'dark'}">
    <input type="hidden" name="next" value="${path}">
    <button class="theme-toggle" type="submit" aria-label="切换配色" title="切换配色" data-to-light="切换到浅色" data-to-dark="切换到深色">${sun}${moon}</button>
  </form>
  ${admin ? html`<span class="muted admin-email">${admin.email}</span><form method="post" action="/logout"><button class="link-button" type="submit">退出</button></form>` : ''}
</header>
<div class="shell">
  ${admin ? html`<nav class="side" aria-label="管理导航">${NAV.map(([group, items]) => html`<div class="side-group">${group ? html`<h2>${group}</h2>` : ''}<ul>${items.map(([href, label, key]) => html`<li><a href="${href}"${key === active ? html` aria-current="page"` : ''}>${label}</a></li>`)}</ul></div>`)}</nav>` : ''}
  <main class="content">
    ${notice(note)}
    ${body}
    ${admin ? html`<p class="fine admin-timezone" data-timezone="${currentTimeZone()}">页面时间均按 ${currentTimeZone()} 显示。</p>` : ''}
  </main>
</div>
</body>
</html>`;
}

export const errorPage = ({ admin = null, status, message }) => layout({
  title: status === 404 ? '页面不存在' : '出错了',
  admin,
  body: html`<section class="card empty"><h1>${status === 404 ? '页面不存在' : '出错了'}</h1><p>${message}</p><a href="/">返回概览</a></section>`,
});
