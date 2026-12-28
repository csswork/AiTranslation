/** 首页第一位的「最近安装」：汇总、快捷筛选，以及按天分组的安装卡片（谁装的、走到哪一步、用了什么、有没有异常）。 */
import { html } from 'hono/html';
import { INSTALL_FILTERS, RECENT_FILTERS } from '../../../src/admin/installs.js';
import { displayCredits } from '../../../src/credits/units.js';
import { ago, BROWSER_NAMES, browserLabel, clock, dayLabel, dt, duration, featureLabel, language, num, OS_NAMES, pct, regionName, REJECTIONS, shortId, STORE_TONES } from '../format.js';
import { urlWith } from '../layout.js';

/** 卡片里地方小，功能用短名；没有列出的用完整名称。 */
const FEATURE_SHORT = {
  selection: '划词', page: '网页区域', site: '整站', image: '图片', screenshot: '截图', pdf: 'PDF', subtitle: '视频字幕', stream: '在线视频', unknown: '未区分',
};
const chars = (value) => (Number(value) >= 10_000 ? `${(Number(value) / 10_000).toFixed(1)} 万字` : `${num(value)} 字`);
/** 整数点数不带小数，其余两位。 */
const credits = (units) => displayCredits(units).replace(/\.00$/, '');

const statusOf = (r) => (!r.kind ? ['已移除', ''] : r.subscribed ? ['订阅', 'sub'] : r.kind === 'member' ? ['已注册', 'member'] : ['访客', '']);

/** 浏览器与系统：安装时的请求头；旧记录没有时用扩展商店名。 */
const clientOf = (r) => [
  r.browser ? `${BROWSER_NAMES[r.browser] || r.browser}${r.browser_major ? ` ${r.browser_major}` : ''}` : browserLabel(r.extension_id),
  r.os ? OS_NAMES[r.os] || r.os : '',
].filter(Boolean).join(' · ');

/** 安装时的版本，之后升级过就显示「安装版本 → 现在版本」。 */
function versionOf(r) {
  const installed = r.ext_version || r.current_version;
  if (!installed) return html`<span title="旧版扩展不带版本号">版本未记录</span>`;
  return html`<code title="${r.ext_version ? '安装时的扩展版本' : '账户现在的扩展版本（安装时未记录）'}">${installed}${r.ext_version && r.current_version && r.current_version !== r.ext_version ? ` → ${r.current_version}` : ''}</code>`;
}

/** 「8 分钟前用过」「昨天 17:10 用过」。 */
function lastUsed(value) {
  if (Date.now() - value.getTime() < 5 * 60_000) return '刚刚还在用';
  const when = ago(value);
  return /\d$/.test(when) ? `${when} 用过` : `${when}用过`;
}

/** 需要留意的情况（warn）与普通说明。 */
function notesOf(r) {
  const notes = [];
  if (r.outcome === 'ip_limited') notes.push([`同一网络第 ${num(r.network_position)} 次安装，超出领取次数`, true]);
  if (r.outcome === 'daily_cap') notes.push(['当日赠送总量已满，没有领到点数', true]);
  if (r.rejected) {
    const empty = r.reject_reason === 'insufficient_credits' && BigInt(r.balance_units) <= 0n;
    notes.push([empty ? `点数用完，之后被拒 ${num(r.rejected)} 次` : `${REJECTIONS[r.reject_reason] || r.reject_reason}，被拒 ${num(r.rejected)} 次`, true]);
  }
  if (r.outcome === 'reinstall') notes.push(['重装，接回原来的访客', false]);
  if (r.outcome === 'claimed_member') notes.push(['浏览器已注册过，归入原账户', false]);
  return notes;
}

function installCard(r) {
  const store = browserLabel(r.extension_id);
  const [status, tone] = statusOf(r);
  const steps = [['安装', true], ['使用', r.requests > 0], ['注册', r.kind === 'member'], ['订阅', r.subscribed]];
  return html`<li class="recent-card" data-install>
  <div class="recent-top">
    <span class="recent-avatar ${STORE_TONES[store]}" title="${store}" aria-hidden="true">${store.slice(0, 1)}</span>
    <div class="recent-who"><span>${r.kind ? html`<a href="/users/${r.account_id}">${r.email || r.username || shortId(r.account_id)}</a>` : html`<b>账户已移除</b>`}<em class="${tone}">${status}</em></span>
      <small>${[r.country ? regionName(r.country) : '', r.ui_lang ? language(r.ui_lang) : ''].filter(Boolean).join(' · ') || '地区未记录'}</small></div>
    <time datetime="${r.created_at.toISOString()}" title="${dt(r.created_at)}">${Date.now() - r.created_at.getTime() < 12 * 3_600_000 ? ago(r.created_at) : clock(r.created_at)}</time>
  </div>
  <p class="recent-client"><span>${clientOf(r)}</span>${versionOf(r)}</p>
  <ol class="recent-steps" aria-label="已完成：${steps.filter(([, on]) => on).map(([name]) => name).join('、')}">${steps.map(([name, on]) => html`<li${on ? html` class="on"` : ''}>${name}</li>`)}</ol>
  ${r.requests ? html`<div class="recent-usage">
    <p><strong>${num(r.requests)}</strong> 次翻译 · ${chars(r.chars)}<span title="${dt(r.last_used)}">${lastUsed(r.last_used)}</span></p>
    <ul>${r.features.map(({ key, n }) => html`<li>${FEATURE_SHORT[key] || featureLabel(key)}<b>${Math.round((n / r.requests) * 100)}%</b></li>`)}</ul>
  </div>` : html`<p class="recent-idle">还没用过</p>`}
  <p class="recent-foot"><span>${r.first_used ? `装完 ${duration((r.first_used - r.created_at) / 1000)}开始用` : ''}</span>
    <span>${!r.kind ? '' : r.subscribed ? '无限使用' : BigInt(r.credit_units) > 0n ? html`剩 <b>${credits(r.balance_units)}</b> / ${credits(r.credit_units)} 点` : '没有点数'}</span></p>
  ${notesOf(r).map(([text, warn]) => html`<p class="recent-note${warn ? ' warn' : ''}">${text}</p>`)}
</li>`;
}

/** recent 是 recentInstalls 的结果，funnel 是同一时间范围的转化。 */
export function recentInstallsSection(recent, funnel) {
  const { rows, days, show, total } = recent;
  const allHref = `/installs${show === 'all' ? '' : `?${new URLSearchParams(RECENT_FILTERS[show].params)}`}`;
  return html`<section class="card" id="recent-installs">
  <div class="panel-head"><div><h2>最近安装</h2><p>${total > rows.length ? `列出最近 ${num(rows.length)} 次` : '所选时间范围内的全部安装'}${show === 'all' ? '' : `，只看${RECENT_FILTERS[show].label}`}</p></div>
    <a class="panel-action" href="${allHref}">查看全部 ${num(total)} 次 →</a></div>
  <dl class="recent-summary">
    <div><dt>安装</dt><dd>${num(funnel.installs)}</dd><small>${recent.stores.map((s) => `${browserLabel(s.extension_id)} ${num(s.installs)}`).join(' · ')}</small></div>
    <div><dt>${INSTALL_FILTERS.used.yes}</dt><dd>${pct(funnel.used, funnel.installs)}</dd><small>${num(funnel.used)} 次${recent.firstUseSeconds == null ? '' : `，一半在 ${duration(recent.firstUseSeconds)}内开始`}</small></div>
    <div><dt>已注册</dt><dd>${pct(funnel.registered, funnel.installs)}</dd><small>${num(funnel.registered)} 次装完后注册</small></div>
    <div><dt>已订阅</dt><dd>${pct(funnel.subscribed, funnel.installs)}</dd><small>${num(funnel.subscribed)} 次装完后付费</small></div>
  </dl>
  <nav class="chips" aria-label="筛选最近安装">${Object.entries(RECENT_FILTERS).map(([key, { label }]) => html`<a href="${urlWith({ show: key === 'all' ? null : key })}"${key === show ? html` aria-current="true"` : ''}>${label}</a>`)}</nav>
  ${rows.length ? [...Map.groupBy(rows, (r) => r.day)].map(([day, list]) => html`<h3 class="recent-day">${dayLabel(day)}<span>${num(days.get(day).installs)} 次安装 · ${num(days.get(day).used)} 人已使用</span></h3>
  <ul class="recent-list">${list.map(installCard)}</ul>`) : html`<p class="table-empty">${show === 'all' ? '所选范围内没有安装。' : '所选范围内没有符合条件的安装。'}</p>`}
</section>`;
}
