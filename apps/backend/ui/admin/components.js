/**
 * 管理端页面共用的部件。每个页面都按同一顺序排列：页头（标题 + 时间范围）→ 标签页 → 指标与图表 → 筛选栏 → 表格 → 分页。
 *
 * 表格约定：所有数据列都能点表头排序，默认排序也标在表头上。
 * - 数据库分页的列表（listing.js 的 pagedList）用 listTable，排序在数据库里完成；
 * - 一次取全的小表用 sortedTable，按列的 value 在渲染时排序。
 */
import { html } from 'hono/html';
import { RANGE_PRESETS } from '../../src/admin/range.js';
import { readSort } from '../../src/admin/listing.js';
import { sparkline, timeChart as renderTimeChart } from './charts.js';
import { num } from './format.js';
import { pagePath, pageQuery, urlWith } from './layout.js';

/* ---------- 页头与时间范围 ---------- */

/** 当前查询参数里除 omit 之外的部分，作为隐藏字段带进 GET 表单，提交后其他条件不丢。 */
const keepFields = (omit) => Object.entries(pageQuery()).filter(([key, value]) => value !== '' && !omit.includes(key))
  .map(([key, value]) => html`<input type="hidden" name="${key}" value="${value}">`);

const calendarIcon = html`<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>`;

/**
 * 时间范围：预设、全部时间，以及显示当前起止日期的日历按钮（admin.js 的日历；没有脚本时是两个日期框）。
 * label 说明按哪个时间筛选（例如「注册时间」）；换范围后回到第一页，其余筛选与排序保留。
 */
export function rangeBar(range, { label = '' } = {}) {
  const custom = range.key === 'custom';
  const slash = (day) => day.replaceAll('-', '/');
  return html`<div class="range" data-range="${range.key}">
  ${label ? html`<span class="range-label">${label}</span>` : ''}
  <nav class="seg" aria-label="${label || '时间范围'}">${Object.entries(RANGE_PRESETS).map(([key, text]) => html`<a href="${urlWith({ range: key, from: null, to: null, page: null })}"${key === range.key ? html` aria-current="true"` : ''}>${text}</a>`)}</nav>
  <details class="range-custom"${custom ? html` data-active` : ''} data-range-picker data-from="${range.fromDay}" data-to="${range.toDay}" data-today="${range.today}">
    <summary title="选择起止日期">${calendarIcon}<span>${range.fromDay === range.toDay ? slash(range.fromDay) : `${slash(range.fromDay)} – ${slash(range.toDay)}`}</span></summary>
    <form method="get" action="${pagePath()}">${keepFields(['range', 'from', 'to', 'page'])}
      <div class="range-fields" data-range-fields>
        <label>开始<input type="date" name="from" max="${range.today}" value="${range.fromDay}"></label>
        <label>结束<input type="date" name="to" max="${range.today}" value="${range.toDay}"></label>
        <button class="button primary" type="submit">应用</button>
      </div>
    </form>
  </details>
</div>`;
}

export const pageHead = ({ title, desc = '', range = null, rangeLabel = '', back = '' }) => html`${back}<header class="page-head">
  <div><h1>${title}</h1>${desc ? html`<p class="muted">${desc}</p>` : ''}</div>
  ${range ? rangeBar(range, { label: rangeLabel }) : ''}
</header>`;

/** 页内标签页：items 是 [地址, 名称, key, 数量?]。 */
export const tabs = (items, active, label = '分区') => html`<nav class="tabs" aria-label="${label}">${items.map(([href, text, key, count]) => html`<a href="${href}"${key === active ? html` aria-current="page"` : ''}>${text}${count ? html`<span>${num(count)}</span>` : ''}</a>`)}</nav>`;

/* ---------- 筛选栏 ---------- */

/**
 * 筛选栏：左边搜索，中间下拉筛选（选中即生效，没有脚本时点「筛选」），右边记录总数。
 * selects: [{ name, label, options, value }]，不选时显示「label：全部」（或 empty 指定的默认说明）。
 */
export function filterBar({ search = null, selects = [], total = null, unit = '条', page = 1, pages = 1 }) {
  const names = [...(search ? ['q'] : []), ...selects.map((s) => s.name)];
  const active = Boolean(search?.value) || selects.some((s) => s.value);
  return html`<div class="filters">
  <form method="get" action="${pagePath()}" role="search" data-auto-submit>${keepFields([...names, 'page'])}
    ${search ? html`<input type="search" name="q" value="${search.value}" placeholder="${search.placeholder}" aria-label="${search.placeholder}" dir="ltr">` : ''}
    ${selects.map((s) => html`<select name="${s.name}" aria-label="${s.label}"${s.value ? html` data-active` : ''}><option value="">${s.empty || `${s.label}：全部`}</option>${Object.entries(s.options).map(([key, text]) => html`<option value="${key}"${s.value === key ? html` selected` : ''}>${text}</option>`)}</select>`)}
    <button class="button" type="submit">${search ? '搜索' : '筛选'}</button>
    ${active ? html`<a href="${urlWith(Object.fromEntries([...names, 'page'].map((name) => [name, null])))}">清除</a>` : ''}
  </form>
  ${total == null ? '' : html`<span class="filters-total" data-total="${total}">共 ${num(total)} ${unit}${pages > 1 ? ` · 第 ${num(page)} / ${num(pages)} 页` : ''}</span>`}
</div>`;
}

/* ---------- 表格 ---------- */

/** 表头链接：点当前列反向，点其他列时数值与时间先从大到小，文字先按顺序。 */
function headCell(column, sort, suffix, anchor) {
  const cls = column.num ? html` class="num"` : '';
  if (column.key === undefined) return html`<th${cls}>${column.label}</th>`;
  const active = sort.key === column.key;
  const desc = active ? !sort.desc : Boolean(column.num || column.desc);
  return html`<th${cls}${active ? html` aria-sort="${sort.desc ? 'descending' : 'ascending'}"` : ''}><a href="${urlWith({ [`sort${suffix}`]: `${desc ? '-' : ''}${column.key}`, [`page${suffix}`]: null }, anchor)}"${column.title ? html` title="${column.title}"` : ''}>${column.label}<span aria-hidden="true">${active ? (sort.desc ? '↓' : '↑') : ''}</span></a></th>`;
}

/**
 * columns: [{ key, label, num, desc, title, value(row), cell(row), attrs(row) }]。没有 key 的列（操作按钮）不能排序。
 * cell 省略时按 value 显示。name 写进 data-table，也用作表头链接的锚点。
 */
function table({ name, columns, rows, sort, suffix, empty, rowAttrs }) {
  const id = `table-${name}`;
  return html`<div class="table-wrap" id="${id}"><table data-table="${name}">
  <thead><tr>${columns.map((column) => headCell(column, sort, suffix, `#${id}`))}</tr></thead>
  <tbody>${rows.map((row) => html`<tr${rowAttrs ? rowAttrs(row) : ''}>${columns.map((column) => html`<td${column.num ? html` class="num"` : ''}${column.attrs ? column.attrs(row) : ''}>${column.cell ? column.cell(row) : column.value(row)}</td>`)}</tr>`)}</tbody>
</table>${rows.length ? '' : html`<p class="table-empty">${empty}</p>`}</div>`;
}

/** 排在数据库里的列表：list 是 pagedList 的结果，表格下方带分页。 */
export function listTable({ name, columns, list, empty = '所选范围内没有记录。', rowAttrs = null, pager = true }) {
  const { rows, sort, suffix, page, pages } = list;
  const link = (n) => urlWith({ [`page${suffix}`]: n > 1 ? n : null }, `#table-${name}`);
  return html`${table({ name, columns, rows, sort, suffix, empty, rowAttrs })}
${pager && pages > 1 ? html`<nav class="pager" aria-label="分页">${page > 1 ? html`<a href="${link(page - 1)}">← 上一页</a>` : html`<span></span>`}<span>第 ${num(page)} / ${num(pages)} 页</span>${page < pages ? html`<a href="${link(page + 1)}">下一页 →</a>` : html`<span></span>`}</nav>` : ''}`;
}

const collator = new Intl.Collator('zh-CN', { numeric: true });
/** 按一列的值比较；空值始终排最后，相等时保持原有顺序。 */
export function sortRows(rows, column, desc, pinLast = () => false) {
  const blank = (value) => value === null || value === undefined || value === '';
  return [...rows].sort((a, b) => {
    if (pinLast(a) !== pinLast(b)) return pinLast(a) ? 1 : -1;
    const x = column.value(a);
    const y = column.value(b);
    if (blank(x) || blank(y)) return Number(blank(x)) - Number(blank(y));
    const order = typeof x === 'string' ? collator.compare(x, y) : x < y ? -1 : x > y ? 1 : 0;
    return desc ? -order : order;
  });
}

/** 一次取全的小表：排序参数是 sort_<name>，每列用 value 比较。pinLast 的行始终放在最后。 */
export function sortedTable({ name, columns, rows, fallback, empty = '所选范围内没有记录。', rowAttrs = null, pinLast }) {
  const suffix = `_${name}`;
  const sort = readSort(pageQuery()[`sort${suffix}`], columns.map((c) => c.key).filter((key) => key !== undefined), fallback);
  const column = columns.find((c) => c.key === sort.key);
  return table({ name, columns, rows: sortRows(rows, column, sort.desc, pinLast), sort, suffix, empty, rowAttrs });
}

/* ---------- 指标、面板与图表 ---------- */

/** 环比：上一周期为 0 时只在有增长时显示「新增」；没有上一周期（全部时间）时不显示。 */
export function delta(cur, prev, { inverse = false } = {}) {
  if (cur == null || prev == null || (!cur && !prev)) return '';
  if (!prev) return html`<span class="delta ${inverse ? 'down' : 'up'}">新增</span>`;
  const change = (cur - prev) / prev;
  if (Math.abs(change) < 0.005) return html`<span class="delta flat">持平</span>`;
  const good = inverse ? change < 0 : change > 0;
  return html`<span class="delta ${good ? 'up' : 'down'}">${change > 0 ? '▲' : '▼'} ${Math.abs(Math.round(change * 100))}%</span>`;
}

/** 指标卡片；href 让整张卡片可以点进对应的专题页。 */
export function kpiCard({ label, value, sub = '', cur, prev, inverse = false, spark = [], cls = 'c1', href = '' }) {
  return html`<section class="kpi">
  <div class="kpi-head">${href ? html`<a class="kpi-label" href="${href}">${label}</a>` : html`<span class="kpi-label">${label}</span>`}${delta(cur, prev, { inverse })}</div>
  <strong>${value}</strong>
  ${sub ? html`<span class="kpi-sub">${sub}</span>` : ''}
  ${sparkline(spark, cls)}
</section>`;
}
export const kpis = (cards) => html`<div class="kpis">${cards}</div>`;

/** 面板：span 为 main（占 2/3）、side（占 1/3）、wide（整行），省略时占一半。没有内容时不显示。 */
export const panel = (title, body, { note = '', span = '', value = '', action = '' } = {}) => (body
  ? html`<section class="card panel${span ? ` panel-${span}` : ''}"><div class="panel-head"><div><h2>${title}</h2>${note ? html`<p>${note}</p>` : ''}</div>${value ? html`<strong class="panel-value">${value}</strong>` : ''}${action}</div>${body}</section>`
  : '');
export const panels = (items) => html`<div class="panels">${items}</div>`;
export const emptyChart = (text = '所选范围内暂无可展示的数据') => html`<div class="chart-empty">${text}</div>`;
/** 次要内容默认收起；里面的表格（table 为表名）排过序后保持展开。 */
export const more = (title, body, { note = '', table: name = '' } = {}) => html`<details class="more"${name && pageQuery()[`sort_${name}`] ? html` open` : ''}><summary>${title}${note ? html`<span>${note}</span>` : ''}</summary><div class="more-body">${body}</div></details>`;

export const UNIT_NAMES = { day: '每日', week: '每周', month: '每月' };

/**
 * 时间图：横轴是 range.buckets（按天、周或月）。日期已经按报表时区切分，不在这里再换算时区。
 * 按周、按月时提示里写出这一组的起止日期。
 */
export function rangeChart(range, options) {
  const byKey = new Map(range.buckets.map((bucket) => [bucket.key, bucket]));
  const short = (day) => day.slice(5).replace('-', '/');
  return renderTimeChart({
    width: 760, height: 250, interactive: true, labels: range.buckets.map((b) => b.key),
    labelFormat: (key) => (range.unit === 'month' ? key.slice(0, 7).replace('-', '/') : short(byKey.get(key).from)),
    tooltipDateFormat: (key) => {
      const { from, to } = byKey.get(key);
      return `${from === to ? from : `${from} — ${to}`} ${range.timeZone}`;
    },
    ...options,
  }) || emptyChart(options.empty);
}
