/** 地区与语言：世界地图、按国家的明细表、语言偏好，以及请求来自哪些浏览器和系统。 */
import { html } from 'hono/html';
import { barList } from '../charts.js';
import { emptyChart, pageHead, panel, panels, sortedTable } from '../components.js';
import { BROWSER_NAMES, country, dash, language, minor, num, OS_NAMES } from '../format.js';
import { layout, urlWith } from '../layout.js';
import { MAP_MODES, mapMode, worldMap } from '../world-map.js';

/** 把安装、使用与收入按国家合并成一行。 */
function countryRows({ installs, usage, revenue }) {
  const rows = new Map();
  const row = (key) => {
    if (!rows.has(key)) rows.set(key, { key, installs: 0, registered: 0, requests: 0, users: 0, orders: 0, revenue: 0 });
    return rows.get(key);
  };
  for (const r of [...installs, ...usage, ...revenue]) Object.assign(row(r.key), r, 'revenue' in r ? { revenue: Number(r.revenue) } : {});
  return [...rows.values()];
}

function clientPanel(clients) {
  const sumBy = (keyOf) => {
    const totals = new Map();
    for (const row of clients) totals.set(keyOf(row), (totals.get(keyOf(row)) || 0) + row.requests);
    return [...totals].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value).slice(0, 8);
  };
  const browser = (row) => BROWSER_NAMES[row.browser] || row.browser;
  return html`<div class="columns">
  <div><h3>浏览器</h3>${barList(sumBy(browser), { cls: 'c1' })}</div>
  <div><h3>系统</h3>${barList(sumBy((row) => OS_NAMES[row.os] || row.os || '未知'), { cls: 'c2' })}</div>
  <div><h3>浏览器主版本</h3>${barList(sumBy((row) => `${browser(row)}${row.browser_major ? ` ${row.browser_major}` : ''}`), { cls: 'c3' })}</div>
</div>`;
}

export function audiencePage({ admin, range, report, map, geoConfigured }) {
  const mode = mapMode(map);
  const rows = countryRows(report.countries);
  const languages = [
    ['目标语言', report.targetLangs.map((l) => ({ label: language(l.key), value: l.requests, note: `${num(l.users)} 人` })), 'c1'],
    ['源语言', report.sourceLangs.map((l) => ({ label: language(l.key), value: l.requests })), 'c4'],
    ['扩展界面语言', report.uiLangs.map((l) => ({ label: language(l.key), value: l.installs })), 'c3'],
  ];
  return layout({
    title: '地区与语言',
    admin,
    active: 'audience',
    charts: true,
    body: html`${pageHead({ title: '地区与语言', desc: '国家来自请求与账单，语言是全部地区的汇总，不推断两者的关联。', range })}
${!rows.length && !geoConfigured ? html`<p class="notice">地区统计尚未配置。设置 GEO_COUNTRY_HEADER（例如 Cloudflare 的 cf-ipcountry）后按国家汇总，不记录具体位置。</p>` : ''}
${panels([
    panel('全球分布', worldMap(report.countries, { mode }), {
      span: 'wide', note: '悬停或点击有记录的地区查看数据',
      action: html`<nav class="seg" aria-label="地图统计指标">${Object.entries(MAP_MODES).map(([key, label]) => html`<a href="${urlWith({ map: key })}"${key === mode ? html` aria-current="true"` : ''}>${label}</a>`)}</nav>`,
    }),
    panel('按国家', sortedTable({
      name: 'countries', rows, fallback: '-requests', empty: '所选范围内没有带国家的记录。',
      columns: [
        { key: 'country', label: '国家', value: (r) => country(r.key), cell: (r) => html`<a href="/installs?country=${r.key}">${country(r.key)}</a>` },
        { key: 'installs', label: '安装', num: true, value: (r) => r.installs, cell: (r) => dash(r.installs) },
        { key: 'registered', label: '注册', num: true, value: (r) => r.registered, cell: (r) => dash(r.registered) },
        { key: 'users', label: '使用人数', num: true, value: (r) => r.users, cell: (r) => dash(r.users) },
        { key: 'requests', label: '托管请求', num: true, value: (r) => r.requests, cell: (r) => dash(r.requests) },
        { key: 'orders', label: '订单', num: true, value: (r) => r.orders, cell: (r) => dash(r.orders) },
        { key: 'revenue', label: '净收入', num: true, value: (r) => r.revenue, cell: (r) => dash(r.revenue, (v) => minor(v, 'USD')) },
      ],
    }), { span: 'wide', note: '收入按 Creem 账单国家，USD 税前' }),
    ...languages.map(([title, items, cls]) => panel(title, items.length ? barList(items, { cls }) : emptyChart('暂无记录'), { span: 'side' })),
    panel('浏览器与系统', report.clients.length ? clientPanel(report.clients) : emptyChart('所选范围内暂无客户端数据（旧记录不含这些字段）'), {
      span: 'wide', note: '按托管请求；只保存浏览器家族、主版本与系统家族，不保存原始 User-Agent',
    }),
  ])}`,
  });
}
