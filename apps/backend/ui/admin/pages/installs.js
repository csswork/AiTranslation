/** 安装：来源、转化与逐条记录；版本分布、升级记录和访客领取结果默认收起。 */
import { html } from 'hono/html';
import { displayCredits } from '../../../src/credits/units.js';
import { INSTALL_FILTERS, STORE_OPTIONS } from '../../../src/admin/installs.js';
import { barList } from '../charts.js';
import { emptyChart, filterBar, kpiCard, kpis, listTable, more, pageHead, panel, panels, rangeChart, sortedTable, UNIT_NAMES } from '../components.js';
import { browserLabel, country, dash, dt, language, num, OUTCOME, pct, regionName, shortId, STORES, STORE_TONES } from '../format.js';
import { layout } from '../layout.js';

/** 现在的状态：访客、已注册、订阅，或账户已删除。 */
const installStatus = (r) => (!r.kind ? ['已移除', 'muted'] : r.subscribed ? ['订阅', 'sub'] : r.kind === 'member' ? ['已注册', 'member'] : ['访客', 'guest']);

/** 安装时的版本；之后升级过就显示「安装版本 → 现在版本」；旧版扩展没带版本时用账户现在的版本。 */
function installVersion(r) {
  if (!r.ext_version && !r.current_version) return html`<span class="muted" title="旧版扩展不带版本号">未记录</span>`;
  if (!r.ext_version) return html`<span title="账户现在的扩展版本（安装时未记录）">${r.current_version}</span>`;
  return html`<span title="安装时的扩展版本">${r.ext_version}</span>${r.current_version && r.current_version !== r.ext_version ? html` → ${r.current_version}` : ''}`;
}

const installTable = (list) => listTable({
  name: 'installs', list, empty: '所选范围内没有安装记录。',
  columns: [
    { key: 'time', label: '安装时间', desc: true, cell: (r) => dt(r.created_at) },
    { key: 'user', label: '用户', cell: (r) => (r.kind ? html`<a href="/users/${r.account_id}">${r.username || shortId(r.account_id)}</a>` : '—') },
    { key: 'status', label: '状态', cell: (r) => { const [text, tone] = installStatus(r); return html`<span class="status ${tone}">${text}</span>`; } },
    { key: 'browser', label: '浏览器', cell: (r) => browserLabel(r.extension_id) },
    { key: 'version', label: '扩展版本', desc: true, attrs: () => html` dir="ltr"`, cell: installVersion },
    { key: 'country', label: '国家', cell: (r) => (r.country ? html`<span title="${r.country}">${regionName(r.country)}</span>` : '—') },
    { key: 'lang', label: '界面语言', cell: (r) => language(r.ui_lang) },
    { key: 'outcome', label: '领取结果', cell: (r) => OUTCOME[r.outcome] || r.outcome },
    { key: 'requests', label: '安装后请求', num: true, title: '安装之后成功的托管请求数', cell: (r) => dash(r.requests) },
    { key: 'rejected', label: '被拒', num: true, title: '安装之后被拒绝的请求数（点数不足、过频等）', cell: (r) => dash(r.rejected) },
  ],
});

export function installsPage({ admin, range, report, list }) {
  const { funnel } = report;
  const prev = report.previous || {};
  const totals = STORES.map((name) => {
    const rows = report.sources.filter((s) => browserLabel(s.key) === name);
    return { name, installs: rows.reduce((n, s) => n + s.installs, 0), registered: rows.reduce((n, s) => n + s.registered, 0) };
  }).filter((t) => t.installs);
  // 同一版本合并各浏览器，说明里列出各浏览器的账户数。
  const versions = [...new Set(report.versions.map((v) => v.version))].map((version) => {
    const rows = report.versions.filter((v) => v.version === version);
    return { version, users: rows.reduce((n, v) => n + v.users, 0), stores: rows.map((v) => `${browserLabel(v.extension_id)} ${num(v.users)}`).join(' · ') };
  });
  const f = list.filters;
  return layout({
    title: '安装',
    admin,
    active: 'installs',
    charts: true,
    body: html`${pageHead({ title: '安装', desc: '谁装了扩展、来自哪个商店，装完有没有开始用。', range })}
${kpis([
    kpiCard({ label: '安装', value: num(funnel.installs), cur: funnel.installs, prev: prev.installs }),
    kpiCard({ label: '已开始使用', value: num(funnel.used), cur: funnel.used, prev: prev.used, sub: `占安装 ${pct(funnel.used, funnel.installs)}` }),
    kpiCard({ label: '已注册', value: num(funnel.registered), cur: funnel.registered, prev: prev.registered, sub: `占安装 ${pct(funnel.registered, funnel.installs)}` }),
    kpiCard({ label: '已订阅', value: num(funnel.subscribed), cur: funnel.subscribed, prev: prev.subscribed, sub: `占安装 ${pct(funnel.subscribed, funnel.installs)}` }),
  ])}
${panels([
    panel('安装来源', rangeChart(range, { width: 660, stacked: true, empty: '所选范围内没有安装', series: totals.map(({ name }) => ({
      name, cls: STORE_TONES[name], kind: 'bar',
      values: range.buckets.map((b) => report.sourceSeries.filter((s) => s.bucket === b.key && browserLabel(s.key) === name).reduce((n, s) => n + s.installs, 0)),
    })) }), { span: 'main', note: `${UNIT_NAMES[range.unit]}安装，按扩展商店区分` }),
    panel('来源占比', totals.length ? html`<div data-install-sources>${barList(totals.map((t) => ({
      label: t.name, value: t.installs, cls: STORE_TONES[t.name], note: `${pct(t.installs, funnel.installs)} · 注册 ${num(t.registered)}`,
    })))}</div>` : emptyChart('所选范围内没有安装'), { span: 'side' }),
  ])}
<section class="card">
  <h2>安装记录</h2>
  ${filterBar({
    search: { value: f.q, placeholder: '用户名、邮箱或用户 ID' }, total: list.total, unit: '次', page: list.page, pages: list.pages,
    selects: [
      { name: 'status', label: '状态', options: INSTALL_FILTERS.status, value: f.status },
      { name: 'used', label: '使用', options: INSTALL_FILTERS.used, value: f.used },
      { name: 'issue', label: '异常', options: INSTALL_FILTERS.issue, value: f.issue },
      { name: 'browser', label: '浏览器', options: STORE_OPTIONS, value: f.browser },
      { name: 'country', label: '国家', options: Object.fromEntries(list.countries.map((code) => [code, country(code)])), value: f.country },
    ],
  })}
  ${installTable(list)}
</section>
${more('扩展版本', sortedTable({
    name: 'versions', rows: versions, fallback: '-version', empty: '所选范围内没有账户使用扩展。',
    columns: [
      { key: 'version', label: '版本', desc: true, value: (r) => r.version, cell: (r) => html`<a href="/users?version=${encodeURIComponent(r.version)}" dir="ltr">${r.version}</a>` },
      { key: 'users', label: '账户', num: true, value: (r) => r.users, cell: (r) => num(r.users) },
      { key: 'stores', label: '浏览器', value: (r) => r.stores },
    ],
  }), { table: 'versions', note: '所选范围内使用过的账户在用哪个版本' })}
${more('扩展升级记录', sortedTable({
    name: 'upgrades', rows: report.upgrades, fallback: '-day', empty: '所选范围内没有升级上报。',
    columns: [
      { key: 'day', label: '上报日期', desc: true, value: (r) => r.day },
      { key: 'store', label: '浏览器', value: (r) => browserLabel(r.extension_id) },
      { key: 'from', label: '原版本', attrs: () => html` dir="ltr"`, value: (r) => r.from_version },
      { key: 'to', label: '升级到', attrs: () => html` dir="ltr"`, value: (r) => r.to_version },
      { key: 'count', label: '次数', num: true, value: (r) => r.upgrades, cell: (r) => num(r.upgrades) },
    ],
  }), { table: 'upgrades', note: '按上报日期、浏览器与版本变化汇总' })}
${more('访客领取结果', sortedTable({
    name: 'outcomes', rows: report.outcomes, fallback: '-count', empty: '所选范围内没有领取记录。',
    columns: [
      { key: 'outcome', label: '结果', value: (r) => OUTCOME[r.key] || r.key },
      { key: 'count', label: '次数', num: true, value: (r) => r.n, cell: (r) => num(r.n) },
      { key: 'credits', label: '发放点数', num: true, value: (r) => BigInt(r.credit_units), cell: (r) => displayCredits(r.credit_units) },
    ],
  }), { table: 'outcomes', note: '每次安装领取试用点数的结果' })}`,
  });
}
