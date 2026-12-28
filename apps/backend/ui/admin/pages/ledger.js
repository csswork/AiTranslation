/** 点数账本（A6）与请求明细；用户详情里的同类图表和表格也用这里的部件。 */
import { html } from 'hono/html';
import { LEDGER_TYPES, REQUEST_STATUS } from '../../../src/admin/lists.js';
import { sumBuckets } from '../../../src/admin/range.js';
import { displayCredits, UNITS_PER_CREDIT } from '../../../src/credits/units.js';
import { ACTIVITY_FIELDS } from '../../../src/usage/activity.js';
import { FEATURE_LABELS, UNCLASSIFIED_FEATURE, UNCLASSIFIED_LABEL } from '../../../src/usage/features.js';
import { filterBar, listTable, pageHead, panel, panels, rangeChart, tabs, UNIT_NAMES } from '../components.js';
import { dt, ENTRY, errorLabel, featureLabel, KIND, language, num, usd, userLink } from '../format.js';
import { layout } from '../layout.js';

const TABS = [['/ledger', '点数收入', 'income'], ['/ledger?tab=expense', '点数支出', 'expense'], ['/ledger?tab=requests', '请求明细', 'requests']];
const USER_SEARCH = '用户名、邮箱或用户 ID';

/** 点数支出与翻译请求两张图。只有 SVG 坐标转换成 Number，合计与悬停文字保留 BigInt 精度。 */
export function activityPanels(activity, range) {
  const rows = sumBuckets(activity.days, range, ACTIVITY_FIELDS);
  const { totals } = activity;
  const unit = UNIT_NAMES[range.unit];
  const points = (units) => `${displayCredits(units)} 点`;
  const chart = (items, scale, format, extra) => rangeChart(range, {
    width: 560, stacked: true, series: items.map(([name, field, cls]) => ({ name, cls, kind: 'bar', values: rows.map((row) => Number(row[field]) / scale) })),
    tooltipItems: (i) => [...items.map(([label, field, tone]) => ({ label, tone, value: format(rows[i][field]) })), ...extra(rows[i])],
  });
  return panels([
    panel('点数支出', chart([['托管扣点', 'usage_units', 'c1'], ['作废', 'void_units', 'c6']], Number(UNITS_PER_CREDIT), points,
      (row) => [{ label: '合计', value: points(row.spent_units), total: true }]), { note: `${unit} · 失败返还计入收入，不冲减支出`, value: html`<span data-spent>${points(totals.spent_units)}</span>` }),
    panel('翻译请求', chart([['成功', 'ok', 'c1'], ['失败（已返还）', 'failed', 'c5'], ['处理中', 'pending', 'c6']], 1, num,
      (row) => [{ label: '合计', value: num(row.requests), total: true }, { label: '字数', value: num(row.chars) }]), { note: unit, value: html`<span data-requests>${num(totals.requests)}</span>` }),
  ]);
}

export function ledgerSection(list, direction, { showUser = true } = {}) {
  const f = list.filters;
  return html`${filterBar({
    search: showUser ? { value: f.q, placeholder: USER_SEARCH } : null, total: list.total, page: list.page, pages: list.pages,
    selects: [{ name: 'type', label: '类型', options: Object.fromEntries(LEDGER_TYPES[direction].map((type) => [type, ENTRY[type]])), value: f.type }],
  })}
${listTable({
    name: direction, list, empty: '所选范围内没有点数记录。',
    columns: [
      { key: 'time', label: '时间', desc: true, cell: (e) => dt(e.created_at) },
      ...(showUser ? [{ key: 'user', label: '用户', cell: (e) => userLink(e.user_id, e.username) }] : []),
      { key: 'type', label: '类型', cell: (e) => ENTRY[e.entry_type] || e.entry_type },
      { key: 'amount', label: '点数', num: true, attrs: () => html` dir="ltr"`, cell: (e) => displayCredits(e.amount_units, { signed: true }) },
      { key: 'reason', label: '原因', cell: (e) => e.reason || '' },
    ],
  })}`;
}

/** 请求所属功能：识图请求按上报的功能归图片翻译或截图翻译（旧记录归图片翻译）并标出「识图」。 */
const requestFeature = (e) => (e.kind === 'image'
  ? html`${featureLabel(e.surface || 'image')} <span class="muted">识图</span>`
  : e.surface ? featureLabel(e.surface) : html`<span class="muted">${UNCLASSIFIED_LABEL}</span>`);

export function requestsSection(list, { showUser = true } = {}) {
  const f = list.filters;
  return html`${filterBar({
    search: showUser ? { value: f.q, placeholder: USER_SEARCH } : null, total: list.total, page: list.page, pages: list.pages,
    selects: [
      { name: 'status', label: '结果', options: REQUEST_STATUS, value: f.status },
      { name: 'feature', label: '功能', options: { ...FEATURE_LABELS, [UNCLASSIFIED_FEATURE]: UNCLASSIFIED_LABEL }, value: f.feature },
    ],
  })}
${listTable({
    name: 'requests', list, empty: '所选范围内没有托管请求。', rowAttrs: (e) => html` data-status="${e.status}"`,
    columns: [
      { key: 'time', label: '时间', desc: true, cell: (e) => dt(e.created_at) },
      ...(showUser ? [{ key: 'user', label: '用户', cell: (e) => userLink(e.user_id, e.username) }] : []),
      { key: 'feature', label: '功能', attrs: () => html` data-feature`, cell: requestFeature },
      { key: 'version', label: '版本', desc: true, attrs: () => html` dir="ltr"`, cell: (e) => e.ext_version || '—' },
      { key: 'audience', label: '类型', cell: (e) => KIND[e.audience] || '—' },
      { key: 'status', label: '结果', cell: (e) => html`${e.status === 'failed' ? '失败（已返还）' : REQUEST_STATUS[e.status]}${e.error ? html` <span class="muted" title="${e.error}">${errorLabel(e.error)}</span>` : ''}` },
      { key: 'chars', label: '字数', num: true, cell: (e) => num(e.chars) },
      { key: 'credits', label: '点数', num: true, cell: (e) => (e.audience === 'subscriber' ? '订阅' : displayCredits(e.status === 'failed' ? 0n : e.cost_units)) },
      { key: 'lang', label: '语言', cell: (e) => language(e.target_lang) },
      { key: 'model', label: '模型', cell: (e) => e.model || '—' },
      { key: 'input', label: '输入', num: true, title: '输入 token', cell: (e) => (e.input_tokens == null ? '—' : num(e.input_tokens)) },
      { key: 'output', label: '输出', num: true, title: '输出 token', cell: (e) => (e.output_tokens == null ? '—' : num(e.output_tokens)) },
      { key: 'cost', label: '成本', num: true, cell: (e) => (e.cost_micros == null ? '—' : usd(e.cost_micros)) },
      { key: 'latency', label: '耗时', num: true, cell: (e) => (e.latency_ms == null ? '—' : `${num(e.latency_ms)} ms`) },
    ],
  })}`;
}

export const ledgerPage = ({ admin, range, tab, activity, list }) => layout({
  title: '点数账本',
  admin,
  active: 'ledger',
  charts: true,
  body: html`${pageHead({ title: '点数账本', desc: '全部用户的点数收支与托管请求。', range })}
${activityPanels(activity, range)}
${tabs(TABS, tab)}
<section class="card">${tab === 'requests' ? requestsSection(list) : ledgerSection(list, tab)}</section>`,
});
