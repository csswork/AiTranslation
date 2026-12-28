/**
 * 首页第一位的模块：「最近安装」与「最近使用」两个视图，按天分组的紧凑卡片。
 * 所选范围内的记录全部列出，模块限高，列表在模块里滚动；汇总与每天的数量不受快捷筛选影响。
 */
import { html } from 'hono/html';
import { RECENT_FILTERS, USED_FILTERS } from '../../../src/admin/installs.js';
import { displayCredits } from '../../../src/credits/units.js';
import { ago, BROWSER_NAMES, browserLabel, clock, d, dayLabel, dt, duration, featureLabel, language, num, OS_NAMES, pct, regionName, REJECTIONS, shortId, STORE_TONES } from '../format.js';
import { urlWith } from '../layout.js';

/** 卡片里地方小，功能用短名；没有列出的用完整名称。 */
const FEATURE_SHORT = {
  selection: '划词', page: '网页区域', site: '整站', image: '图片', screenshot: '截图', pdf: 'PDF', subtitle: '视频字幕', stream: '在线视频', unknown: '未区分',
};
const chars = (value) => (Number(value) >= 10_000 ? `${(Number(value) / 10_000).toFixed(1)} 万字` : `${num(value)} 字`);
/** 整数点数不带小数，其余两位。 */
const credits = (units) => displayCredits(units).replace(/\.00$/, '');

const statusOf = (r) => (!r.kind ? ['已移除', ''] : r.subscribed ? ['订阅', 'sub'] : r.kind === 'member' ? ['已注册', 'member'] : ['访客', '']);

/** 之后升级过就显示「安装时的版本 → 现在的版本」；都没有时说明未记录。 */
function versionOf(r) {
  const version = r.ext_version || r.current_version;
  if (!version) return html`<span title="旧版扩展不带版本号">版本未记录</span>`;
  return html`<code title="扩展版本">${version}${r.ext_version && r.current_version && r.current_version !== r.ext_version ? ` → ${r.current_version}` : ''}</code>`;
}

/** 浏览器、系统、扩展版本、国家与界面语言排成一行；没有浏览器记录时用扩展商店名。 */
function clientLine(r) {
  const browser = r.browser ? `${BROWSER_NAMES[r.browser] || r.browser}${r.browser_major ? ` ${r.browser_major}` : ''}` : browserLabel(r.extension_id);
  const place = [r.country ? regionName(r.country) : '地区未记录', r.ui_lang ? language(r.ui_lang) : ''].filter(Boolean).join(' · ');
  return html`<p class="recent-client">${browser}${r.os ? ` · ${OS_NAMES[r.os] || r.os}` : ''} · ${versionOf(r)} · ${place}</p>`;
}

/** 需要留意的情况（warn）与普通说明。领取结果只在「最近安装」里说明。 */
function notesOf(r, view) {
  const notes = [];
  if (view === 'installs') {
    if (r.outcome === 'ip_limited') notes.push([`同一网络第 ${num(r.network_position)} 次安装，超出领取次数`, true]);
    if (r.outcome === 'daily_cap') notes.push(['当日赠送总量已满，没有领到点数', true]);
    if (r.outcome === 'reinstall') notes.push(['重装，接回原来的访客', false]);
    if (r.outcome === 'claimed_member') notes.push(['浏览器已注册过，归入原账户', false]);
  }
  if (r.rejected) {
    const empty = r.reject_reason === 'insufficient_credits' && BigInt(r.balance_units) <= 0n;
    notes.push([empty ? `点数用完，之后被拒 ${num(r.rejected)} 次` : `${REJECTIONS[r.reject_reason] || r.reject_reason}，被拒 ${num(r.rejected)} 次`, true]);
  }
  return notes;
}

const relative = (value) => (Date.now() - value.getTime() < 12 * 3_600_000 ? ago(value) : clock(value));
const timeTag = (value, text = ago(value)) => html`<time datetime="${value.toISOString()}" title="${dt(value)}">${text}</time>`;

function card(r, view) {
  const installs = view === 'installs';
  // 图标优先用扩展商店；没有商店记录（只在网页注册、旧记录）时用请求里的浏览器。
  const store = r.extension_id ? browserLabel(r.extension_id) : BROWSER_NAMES[r.browser] || '未记录';
  const [status, tone] = statusOf(r);
  const steps = [['安装', installs || Boolean(r.created_at)], ['使用', r.requests > 0], ['注册', r.kind === 'member'], ['订阅', r.subscribed]];
  const done = steps.filter(([, on]) => on).map(([name]) => name).join('、');
  const when = installs ? r.created_at : r.last_used;
  const left = !r.kind ? '' : r.subscribed ? '无限使用' : BigInt(r.credit_units) > 0n ? html`剩 <b>${credits(r.balance_units)}</b> / ${credits(r.credit_units)} 点` : '没有点数';
  // 右侧：安装视图写最近使用，使用视图写安装日期（卡片右上角已经是另一个时间）。
  const side = installs
    ? r.last_used && html`最近使用 ${timeTag(r.last_used)}`
    : r.created_at ? html`安装于 <span title="${dt(r.created_at)}">${d(r.created_at)}</span>` : '没有安装记录';
  return html`<li class="recent-card">
  <div class="recent-top"><span class="recent-avatar ${STORE_TONES[store]}" title="${store}" aria-hidden="true">${store === '未记录' ? '?' : store.slice(0, 1)}</span>
    ${r.kind ? html`<a href="/users/${r.account_id}">${r.email || r.username || shortId(r.account_id)}</a>` : html`<b>账户已移除</b>`}<em class="${tone}">${status}</em>${timeTag(when, relative(when))}</div>
  ${clientLine(r)}
  ${r.requests ? html`<p class="recent-line"><span><b>${num(r.requests)}</b> 次 · ${chars(r.chars)}${installs ? ` · 装完 ${duration((r.first_used - r.created_at) / 1000)}开始用` : ''}</span><span>${side}</span></p>
  <p class="recent-line"><span>${r.features.map(({ key, n }) => `${FEATURE_SHORT[key] || featureLabel(key)} ${Math.round((n / r.requests) * 100)}%`).join(' · ')}</span><span>${left}</span></p>`
    : html`<p class="recent-line idle"><span>还没用过</span><span>${left}</span></p>`}
  ${notesOf(r, view).map(([text, warn]) => html`<p class="recent-note${warn ? ' warn' : ''}">${text}</p>`)}
  <span class="recent-steps" role="img" aria-label="已完成：${done}" title="安装 → 使用 → 注册 → 订阅，已完成：${done}">${steps.map(([, on]) => html`<i${on ? html` class="on"` : ''}></i>`)}</span>
</li>`;
}

const summary = (items) => html`<dl class="recent-summary">${items.map(([label, value, note]) => html`<div><dt>${label}</dt><dd>${value}</dd>${note ? html`<small>${note}</small>` : ''}</div>`)}</dl>`;

const installSummary = (recent, funnel) => summary([
  ['安装', num(funnel.installs), recent.stores.map((s) => `${browserLabel(s.extension_id)} ${num(s.installs)}`).join(' · ')],
  ['已开始使用', pct(funnel.used, funnel.installs), `${num(funnel.used)} 次${recent.firstUseSeconds == null ? '' : `，一半在 ${duration(recent.firstUseSeconds)}内开始`}`],
  ['已注册', pct(funnel.registered, funnel.installs), `${num(funnel.registered)} 次装完后注册`],
  ['已订阅', pct(funnel.subscribed, funnel.installs), `${num(funnel.subscribed)} 次装完后付费`],
]);
const usedSummary = ({ totals: t }) => summary([
  ['使用人数', num(t.users)],
  ['翻译', `${num(t.requests)} 次`, chars(t.chars)],
  ['注册用户', num(t.members), `占 ${pct(t.members, t.users)}`],
  ['订阅用户', num(t.subscribed), `占 ${pct(t.subscribed, t.users)}`],
]);

/** recent 是 recentInstalls 或 recentUsers 的结果，funnel 是同一时间范围的转化。 */
export function recentInstallsSection(recent, funnel) {
  const { view, rows, days, show, total } = recent;
  const installs = view === 'installs';
  const filters = installs ? RECENT_FILTERS : USED_FILTERS;
  const unit = installs ? '次' : '人';
  const query = installs ? new URLSearchParams(RECENT_FILTERS[show].params).toString() : '';
  const [href, link] = installs ? [`/installs${query ? `?${query}` : ''}`, '在安装页查看 →'] : ['/api-usage/users?sort=-last', '按用户查看 →'];
  return html`<section class="card recent" id="recent-installs" aria-label="${installs ? '最近安装' : '最近使用'}">
  <div class="recent-head">
    <nav class="seg" aria-label="查看方式"><a href="${urlWith({ view: null, show: null })}"${installs ? html` aria-current="true"` : ''}>最近安装</a><a href="${urlWith({ view: 'used', show: null })}"${installs ? '' : html` aria-current="true"`}>最近使用</a></nav>
    <nav class="chips" aria-label="筛选">${Object.entries(filters).map(([key, { label }]) => html`<a href="${urlWith({ show: key === 'all' ? null : key })}"${key === show ? html` aria-current="true"` : ''}>${label}</a>`)}</nav>
    <span class="recent-total" data-total="${total}">${total > rows.length ? `共 ${num(total)} ${unit}，只列出最近 ${num(rows.length)} ${unit}` : `共 ${num(total)} ${unit}`}</span>
    <a class="panel-action" href="${href}">${link}</a>
  </div>
  ${installs ? installSummary(recent, funnel) : usedSummary(recent)}
  <div class="recent-scroll" tabindex="0" role="region" aria-label="${installs ? '安装记录' : '使用记录'}">
  ${rows.length ? [...Map.groupBy(rows, (r) => r.day)].map(([day, list]) => html`<h3 class="recent-day">${dayLabel(day)}<span>${installs ? `${num(days.get(day).total)} 次安装 · ${num(days.get(day).used)} 人已使用` : `${num(days.get(day).total)} 人最近在这天使用`}</span></h3>
  <ul class="recent-list">${list.map((r) => card(r, view))}</ul>`) : html`<p class="table-empty">${show === 'all' ? `所选范围内没有${installs ? '安装' : '人使用托管翻译'}。` : '所选范围内没有符合条件的记录。'}</p>`}
  </div>
</section>`;
}
