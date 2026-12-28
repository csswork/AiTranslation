/** 用户（A3）：列表、按标签页分开的详情，以及删除确认页。 */
import { html } from 'hono/html';
import { releaseVersion, USER_FILTERS } from '../../../src/admin/user-list.js';
import { STORE_OPTIONS } from '../../../src/admin/installs.js';
import { displayCredits } from '../../../src/credits/units.js';
import { SHARED_PROVIDER_LABELS } from '../../../src/usage/shared.js';
import { filterBar, kpiCard, kpis, listTable, pageHead, panel, sortedTable, tabs } from '../components.js';
import {
  BROWSER_NAMES, browserLabel, browsersOf, country, d, dash, dt, featureLabel, KIND, language, num, OS_NAMES, OUTCOME, pct, PLAN_NAMES, REJECTIONS, shortId, usd,
} from '../format.js';
import { layout } from '../layout.js';
import { modelTable } from './api-usage.js';
import { activityPanels, ledgerSection, requestsSection } from './ledger.js';

/* ---------- 列表 ---------- */

/** 扩展版本：「Chrome 2.3.0 · Edge 2.2.0」。 */
const versionsOf = (versions) => (versions?.length ? versions.map((v) => `${browserLabel(v.extensionId)} ${v.version}`).join(' · ') : '—');

export function usersPage({ admin, range, filters: f, list, versions = [], latest = null, note = null }) {
  const versionOptions = {
    ...(latest ? { outdated: `非最新版（低于 ${latest}）` } : {}),
    ...Object.fromEntries(versions.map((v) => [v.version, `${v.version}${releaseVersion(v.version) === latest ? '（最新）' : ''} · ${num(v.users)} 人`])),
    none: '未记录版本',
  };
  return layout({
    title: '用户',
    admin,
    active: 'users',
    note,
    body: html`${pageHead({ title: '用户', range, rangeLabel: '注册时间' })}
<section class="card">
  ${filterBar({
    search: { value: f.q, placeholder: '用户名、邮箱或用户 ID' }, total: list.total, unit: '位', page: list.page, pages: list.pages,
    selects: [
      { name: 'kind', label: '类型', options: USER_FILTERS.kind, value: f.kind, empty: f.q ? '类型：全部' : '类型：注册用户' },
      { name: 'active', label: '最近使用', options: USER_FILTERS.active, value: f.active },
      { name: 'sub', label: '订阅', options: USER_FILTERS.sub, value: f.sub },
      { name: 'browser', label: '浏览器', options: STORE_OPTIONS, value: f.browser },
      { name: 'version', label: '扩展版本', options: versionOptions, value: f.version },
      { name: 'frozen', label: '托管', options: USER_FILTERS.frozen, value: f.frozen },
    ],
  })}
  ${listTable({
    name: 'users', list, empty: '没有匹配的用户。',
    columns: [
      { key: 'user', label: '用户名', cell: (u) => html`<a href="/users/${u.id}">${u.username}</a>${u.hosted_frozen_at ? html` <span class="tag warn">已冻结</span>` : ''}` },
      { key: 'email', label: '邮箱', attrs: () => html` dir="ltr"`, cell: (u) => u.email || '—' },
      { key: 'kind', label: '类型', cell: (u) => KIND[u.kind] },
      { key: 'sub', label: '订阅', cell: (u) => u.sub_status || '—' },
      { key: 'created', label: '注册时间', desc: true, cell: (u) => d(u.created_at) },
      { key: 'active', label: '最近使用', desc: true, cell: (u) => d(u.last_active) },
      { key: 'usage', label: '30 天字数', num: true, cell: (u) => dash(u.chars_30d) },
      { key: 'balance', label: '点数', num: true, cell: (u) => displayCredits(u.balance_units) },
      { key: 'installs', label: '安装', num: true, cell: (u) => dash(u.installs) },
      { key: 'browser', label: '浏览器', attrs: () => html` data-browsers`, cell: (u) => browsersOf(u.extension_ids) },
      { key: 'version', label: '扩展版本', desc: true, attrs: () => html` data-versions`, cell: (u) => html`${versionsOf(u.versions)}${u.outdated ? html` <span class="tag warn">旧版</span>` : ''}` },
    ],
  })}
</section>`,
  });
}

/* ---------- 详情 ---------- */

/** 版本与当前最新发布版本比较（都只看前三位）：最新、旧版；不知道最新版本时不标。 */
const versionTag = (version, latest) => {
  if (!version || !latest) return '';
  const release = releaseVersion(version);
  const newer = new Intl.Collator('en', { numeric: true }).compare(release, latest) >= 0;
  return newer ? html`<span class="tag ok">最新</span>` : html`<span class="tag warn">旧版 · 最新 ${latest}</span>`;
};
const clientName = (row) => [row.browser ? `${BROWSER_NAMES[row.browser] || row.browser}${row.browser_major ? ` ${row.browser_major}` : ''}` : '',
  row.os ? OS_NAMES[row.os] || row.os : ''].filter(Boolean).join(' · ');
/** 安装记录里紧跟商店渠道的简短版本与系统。 */
const clientSuffix = (row) => [row.browser_major ? `v${row.browser_major}` : '', row.os ? OS_NAMES[row.os] || row.os : ''].filter(Boolean).join(' · ');

const installRelation = (r, u) => {
  const merged = r.merged_username ? html`<a href="/users/${r.merged_user_id}">${r.merged_username}</a>` : '本账户';
  if (r.relation === 'merged') return html`合并到${merged}${r.merged_at ? html` <span class="muted">${dt(r.merged_at)}</span>` : ''}`;
  if (r.relation === 'via_merged') return html`重装接回访客 <code>${shortId(r.linked_user_id)}</code>，该访客已合并到本账户`;
  if (r.relation === 'linked') {
    return r.outcome === 'claimed_member' ? '同一浏览器已注册本账户，新访客点数作废' : html`重装后接回本访客`;
  }
  // own：访客自己的安装
  if (r.outcome === 'reinstall') return html`重装，接回访客 ${r.linked_username ? html`<a href="/users/${r.linked_user_id}">${r.linked_username}</a>` : html`<code>${shortId(r.linked_user_id)}</code>`}`;
  if (r.outcome === 'claimed_member') {
    return html`浏览器已注册${r.linked_username ? html` <a href="/users/${r.linked_user_id}">${r.linked_username}</a>` : ''}，点数作废`;
  }
  return u.kind === 'guest' ? '当前访客' : '—';
};

const reasonField = html`<input name="reason" required maxlength="200" placeholder="原因（必填，记入审计）">`;

export const USER_TABS = { profile: '概况', usage: '用量', credits: '点数', installs: '安装' };

function profileTab({ u, state, subs, sessions, extensions, latest, client }) {
  return html`<div class="grid">
  <section class="card">
    <h2>账户</h2>
    <dl class="facts">
      <dt>ID</dt><dd dir="ltr"><code>${u.id}</code></dd>
      <dt>类型</dt><dd>${KIND[u.kind]}</dd>
      <dt>邮箱</dt><dd dir="ltr">${u.email || '—'}${u.email_verified_at ? '（已验证）' : ''}</dd>
      <dt>注册时间</dt><dd>${dt(u.created_at)}</dd>
      <dt>扩展版本</dt><dd data-ext-versions>${extensions.length ? extensions.map((e, i) => html`${i ? html`<br>` : ''}${browserLabel(e.extension_id)} ${e.version ? html`<strong dir="ltr">${e.version}</strong> ${versionTag(e.version, latest)} <span class="muted">记录于 ${dt(e.version_seen_at)}</span>` : html`<span class="muted">未记录（旧版扩展不带版本号）</span>`}`) : '—'}</dd>
      <dt>扩展来源</dt><dd data-extensions>${extensions.length ? extensions.map((e, i) => html`${i ? html`<br>` : ''}${browserLabel(e.extension_id)} <span class="muted">首次 ${dt(e.first_seen_at)} · 最近 ${dt(e.last_seen_at)}</span>`) : '—'}</dd>
      <dt>最近客户端</dt><dd>${client ? clientName(client) : '—'}</dd>
      <dt>有效会话</dt><dd>${sessions}</dd>
      <dt>托管服务</dt><dd>${u.hosted_frozen_at ? html`<span class="tag warn">已冻结 · ${dt(u.hosted_frozen_at)}</span>` : '正常'}</dd>
    </dl>
  </section>
  <section class="card">
    <h2>点数与订阅</h2>
    <p class="big">${state.credits.balance}<span class="unit">点</span></p>
    <p>${state.subscription ? html`订阅中：${PLAN_NAMES[state.subscription.plan] || state.subscription.plan}（${state.subscription.status}），至 ${d(state.subscription.periodEnd)}` : '没有有效订阅'}</p>
    ${subs.length ? sortedTable({
    name: 'subs', rows: subs, fallback: '-updated',
    columns: [
      { key: 'plan', label: '方案', value: (s) => PLAN_NAMES[s.plan] || s.plan || '—' },
      { key: 'status', label: '状态', value: (s) => s.status },
      { key: 'end', label: '本期结束', desc: true, value: (s) => s.current_period_end, cell: (s) => d(s.current_period_end) },
      { key: 'updated', label: '更新', desc: true, value: (s) => s.updated_at, cell: (s) => dt(s.updated_at) },
      { key: 'provider', label: 'Creem 订阅', attrs: () => html` dir="ltr"`, value: (s) => s.provider_subscription_id, cell: (s) => html`<code>${s.provider_subscription_id}</code>` },
    ],
  }) : ''}
  </section>
</div>
<section class="card">
  <h2>操作</h2>
  <div class="actions">
    <form method="post" action="/users/${u.id}/credits" class="inline">
      <input name="amount" type="number" min="0.01" step="0.01" max="100000" required placeholder="补发点数">${reasonField}
      <button class="button" type="submit">补发点数</button>
    </form>
    <form method="post" action="/users/${u.id}/${u.hosted_frozen_at ? 'unfreeze' : 'freeze'}" class="inline">
      ${reasonField}<button class="button" type="submit">${u.hosted_frozen_at ? '恢复托管服务' : '冻结托管服务'}</button>
    </form>
    <form method="post" action="/users/${u.id}/revoke-sessions" class="inline">
      ${reasonField}<button class="button" type="submit">撤销全部会话</button>
    </form>
    <a class="button danger" href="/users/${u.id}/delete">删除用户…</a>
  </div>
</section>`;
}

const featureColumns = (extra = []) => [
  { key: 'feature', label: '功能', value: (r) => featureLabel(r.key) },
  ...extra,
  { key: 'days', label: '使用天数', num: true, value: (r) => r.days, cell: (r) => num(r.days) },
  { key: 'requests', label: '请求数', num: true, value: (r) => r.requests, cell: (r) => num(r.requests) },
];

function usageTab({ api, features, shared, requests, rejections, range }) {
  const { current, all } = api;
  return html`${kpis([
    kpiCard({ label: '请求', value: num(current.ok + current.failed), sub: `失败 ${num(current.failed)} · 被拒 ${num(current.rejected)}` }),
    kpiCard({ label: '字数', value: num(current.chars), sub: `全部时间 ${num(all.chars)}` }),
    kpiCard({ label: 'token', value: num(current.input_tokens + current.output_tokens), sub: `输入 ${num(current.input_tokens)}${current.cached_tokens ? `（缓存 ${pct(current.cached_tokens, current.input_tokens)}）` : ''} · 输出 ${num(current.output_tokens)}` }),
    kpiCard({ label: '成本（估算）', value: usd(current.cost_micros), sub: `全部时间 ${usd(all.cost_micros)}` }),
  ])}
${all.first_used ? html`<p class="fine">首次使用 ${dt(all.first_used)} · 最近使用 ${dt(all.last_used)}</p>` : ''}
<div class="panels">
  ${panel('托管功能使用', sortedTable({ name: 'user-features', rows: features, fallback: '-days', empty: '所选范围内没有托管功能使用记录。', columns: featureColumns() }), { note: '同一功能同一天只算 1 天；请求含失败与处理中' })}
  ${panel('用过的模型', modelTable(api.models, { full: false }))}
  ${shared.length ? panel('自带 Key / 本机翻译（自愿分享）', sortedTable({
    name: 'user-shared', rows: shared, fallback: '-days', columns: [
      ...featureColumns([{ key: 'provider', label: '平台', value: (r) => SHARED_PROVIDER_LABELS[r.provider] }]),
      { key: 'failures', label: '失败', num: true, value: (r) => r.failures, cell: (r) => num(r.failures) },
    ],
  }), { span: 'wide', note: `${range.fromDay} 至 ${range.toDay}，用户浏览器的本地日期；用户在扩展里开启分享后才有` }) : ''}
</div>
<section class="card"><h2>请求明细</h2>${requestsSection(requests, { showUser: false })}</section>
${rejections.total ? html`<section class="card"><h2>被拒绝的请求</h2>${listTable({
    name: 'rejected', list: rejections,
    columns: [
      { key: 'time', label: '时间', desc: true, cell: (r) => dt(r.created_at) },
      { key: 'reason', label: '原因', cell: (r) => REJECTIONS[r.reason] || r.reason },
      { key: 'chars', label: '字数', num: true, cell: (r) => num(r.chars) },
      { key: 'credits', label: '需要点数', num: true, cell: (r) => (r.cost_units == null ? '—' : displayCredits(r.cost_units)) },
      { key: 'lang', label: '目标语言', cell: (r) => language(r.target_lang) },
    ],
  })}</section>` : ''}`;
}

const creditsTab = ({ u, activity, ledger, direction, range }) => html`${activityPanels(activity, range)}
${tabs([[`/users/${u.id}?tab=credits`, '点数收入', 'income'], [`/users/${u.id}?tab=credits&dir=expense`, '点数支出', 'expense']], direction, '收支方向')}
<section class="card">${ledgerSection(ledger, direction, { showUser: false })}</section>`;

function installsTab({ u, installs: { rows, summary } }) {
  return html`<section class="card" data-installs="${summary.installs}">
  <h2>安装与访客记录</h2>
  <p class="fine">共 ${summary.installs} 次安装${summary.merged ? html`；合并访客 ${summary.merged} 个，转入 ${displayCredits(summary.transferredUnits)} 点${summary.notTransferred ? html`（${summary.notTransferred} 个未转入：每个账户只接收一个访客的点数，或点数已用完）` : ''}` : ''}。网络是 IP 带密钥哈希的前 8 位，相同即同一网络。</p>
  ${sortedTable({
    name: 'user-installs', rows, fallback: '-time', rowAttrs: (r) => html` data-relation="${r.relation}"`,
    empty: `没有扩展安装记录${u.kind === 'member' ? '（只在网页注册，或在记录安装之前合并）' : ''}。`,
    columns: [
      { key: 'time', label: '安装时间', desc: true, value: (r) => r.created_at, cell: (r) => dt(r.created_at) },
      { key: 'guest', label: '访客', attrs: () => html` dir="ltr"`, value: (r) => r.guest_id, cell: (r) => html`${r.guest_id ? html`<code>${shortId(r.guest_id)}</code>` : '—'}${r.guest_alive && r.guest_id !== u.id ? html` <a href="/users/${r.guest_id}">查看</a>` : ''}` },
      { key: 'browser', label: '浏览器', value: (r) => browserLabel(r.extension_id), cell: (r) => html`${browserLabel(r.extension_id)}${clientSuffix(r) ? html`<br><span class="muted">${clientSuffix(r)}</span>` : ''}` },
      { key: 'version', label: '安装版本', desc: true, attrs: () => html` dir="ltr"`, value: (r) => r.ext_version, cell: (r) => r.ext_version || '—' },
      { key: 'outcome', label: '领取结果', value: (r) => OUTCOME[r.outcome] || r.outcome },
      { key: 'granted', label: '赠送', num: true, value: (r) => r.granted_units, cell: (r) => displayCredits(r.granted_units) },
      { key: 'transferred', label: '转入', num: true, value: (r) => r.transferred_units, cell: (r) => (r.relation === 'merged' && r.transferred_units != null ? displayCredits(r.transferred_units) : '—') },
      { key: 'relation', label: '关系', value: (r) => r.relation, cell: (r) => installRelation(r, u) },
      { key: 'network', label: '网络', attrs: () => html` dir="ltr"`, value: (r) => r.network, cell: (r) => html`<code>${r.network}</code>` },
      { key: 'country', label: '国家', value: (r) => (r.country ? country(r.country) : null), cell: (r) => country(r.country) },
      { key: 'lang', label: '界面语言', value: (r) => (r.ui_lang ? language(r.ui_lang) : null), cell: (r) => language(r.ui_lang) },
    ],
  })}
</section>`;
}

const TAB_BODY = { profile: profileTab, usage: usageTab, credits: creditsTab, installs: installsTab };

/** data 是当前标签页需要的数据；只有用量与点数受时间范围影响，其余标签页不显示时间范围。 */
export function userPage({ admin, u, tab, range = null, note, ...data }) {
  return layout({
    title: u.username,
    admin,
    active: 'users',
    note,
    charts: tab === 'credits',
    body: html`${pageHead({ title: u.username, desc: `${KIND[u.kind]}${u.email ? ` · ${u.email}` : ''}`, range, back: html`<p class="back"><a href="/users">← 用户</a></p>` })}
${tabs(Object.entries(USER_TABS).map(([key, label]) => [`/users/${u.id}${key === 'profile' ? '' : `?tab=${key}`}`, label, key]), tab)}
${TAB_BODY[tab]({ u, range, ...data })}`,
  });
}

/* ---------- 删除 ---------- */

/** 删除用户的确认页：列出将删除与保留的数据，输入邮箱（访客为用户名）并填写原因后才能提交。 */
export function deleteUserPage({ admin, u, summary, confirmation, note }) {
  const { removed, kept } = summary;
  const rows = (items) => items.map(([label, n]) => html`<dt>${label}</dt><dd>${num(n)}</dd>`);
  return layout({
    title: `删除 ${u.username}`,
    admin,
    active: 'users',
    note,
    body: html`<p><a href="/users/${u.id}">← ${u.username}</a></p>
<h1>删除用户</h1>
<section class="card danger-zone">
  <h2>${u.username}<span class="muted"> · ${KIND[u.kind]}${u.email ? html` · <span dir="ltr">${u.email}</span>` : ''}</span></h2>
  <p>删除后无法恢复。该用户的网页与扩展登录立即失效，剩余点数作废；之后用同一邮箱登录会成为新用户。</p>
  <div class="grid">
    <div>
      <h3>将删除</h3>
      <dl class="facts">${rows([['账户资料（邮箱、用户名）', 1], ['登录方式绑定', removed.identities], ['网页与扩展会话', removed.sessions],
        ['点数流水', removed.ledger], ['托管请求记录', removed.usage], ['被拒请求记录', removed.rejections]])}</dl>
      <p class="fine">另外删除该邮箱尚未使用的验证码、扩展授权码与访客关联码。</p>
    </div>
    <div>
      <h3>保留但解除关联</h3>
      <dl class="facts">${rows([['订阅记录', kept.subscriptions], ['订单', kept.orders], ['访客领取记录', kept.guestClaims], ['浏览器标记', kept.browserMarks]])}</dl>
      <p class="fine">订阅与订单只含支付平台对象 ID 和金额，用于收入统计与对账；访客领取记录与浏览器标记只有哈希，用于防止重复领取试用。</p>
    </div>
  </div>
  ${summary.blocked
    ? html`<p class="tag warn">${summary.blocked === 'admin' ? '管理员账号不能在这里删除，请先用命令行取消管理员。' : '该用户仍有有效订阅，请先在 Creem 取消订阅，待订阅结束后再删除。'}</p>`
    : html`<form method="post" action="/users/${u.id}/delete" class="stack">
    <label>请输入 <code dir="ltr">${confirmation}</code> 确认删除
      <input name="confirm" required autocomplete="off" spellcheck="false" dir="ltr"></label>
    <label>删除原因（必填，记入审计）
      <input name="reason" required maxlength="200"></label>
    <div class="confirm-actions">
      <button class="button danger" type="submit">永久删除该用户及其数据</button>
      <a class="button" href="/users/${u.id}">取消</a>
    </div>
  </form>`}
</section>`,
  });
}
