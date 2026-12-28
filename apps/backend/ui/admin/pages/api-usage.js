/** API 用量：消耗概况（token、成本、模型路由、被拒原因）与每位用户的明细，分成两个标签页。 */
import { html } from 'hono/html';
import { displayCredits } from '../../../src/credits/units.js';
import { barList, donut } from '../charts.js';
import { emptyChart, filterBar, kpiCard, kpis, listTable, pageHead, panel, panels, rangeChart, sortedTable, tabs, UNIT_NAMES } from '../components.js';
import { AUDIENCE, dash, dt, KIND, num, pct, PROVIDER_NAMES, REJECTIONS, shortId, usd } from '../format.js';
import { layout } from '../layout.js';

const TABS = [['/api-usage', '消耗概况', 'summary'], ['/api-usage/users', '按用户', 'users']];
const ROUTES = { primary: ['主力模型', 'c1'], cache: ['缓存命中', 'c2'], fallback: ['主力失败 · 备用成功', 'c4'], failed: ['失败（已返还）', 'c5'] };

/** 按服务商与模型的消耗；用户详情里只有部分列。 */
export const modelTable = (rows, { full = true } = {}) => sortedTable({
  name: 'models', rows, fallback: '-cost', empty: '所选范围内没有模型调用。',
  columns: [
    { key: 'provider', label: '服务商', value: (m) => PROVIDER_NAMES[m.provider] || m.provider },
    { key: 'model', label: '模型', attrs: () => html` dir="ltr"`, value: (m) => m.model || '', cell: (m) => (m.model ? html`<code>${m.model}</code>` : '—') },
    { key: 'requests', label: '请求', num: true, value: (m) => m.requests, cell: (m) => num(m.requests) },
    ...(full ? [{ key: 'failed', label: '失败', num: true, value: (m) => m.failed, cell: (m) => dash(m.failed) }] : []),
    { key: 'input', label: '输入 token', num: true, value: (m) => m.input_tokens, cell: (m) => num(m.input_tokens) },
    ...(full ? [{ key: 'cached', label: '缓存命中', num: true, value: (m) => (m.input_tokens ? m.cached_tokens / m.input_tokens : null), cell: (m) => (m.cached_tokens ? pct(m.cached_tokens, m.input_tokens) : '—') }] : []),
    { key: 'output', label: '输出 token', num: true, value: (m) => m.output_tokens, cell: (m) => num(m.output_tokens) },
    ...(full ? [{ key: 'latency', label: '平均耗时', num: true, value: (m) => m.latency, cell: (m) => (m.latency != null ? `${num(m.latency)} ms` : '—') }] : []),
    { key: 'cost', label: '成本（估算）', num: true, value: (m) => m.cost_micros, cell: (m) => usd(m.cost_micros) },
    ...(full ? [{ key: 'unit', label: '每万字', num: true, value: (m) => (m.chars ? m.cost_micros / m.chars : null), cell: (m) => (m.chars ? usd((m.cost_micros / m.chars) * 10_000) : '—') }] : []),
  ],
});

export function apiUsagePage({ admin, range, report }) {
  const { current: cur, series } = report;
  const prev = report.previous || {};
  const col = (key) => series.map((row) => row[key]);
  const unit = UNIT_NAMES[range.unit];
  const tokens = (row) => row.input_tokens + row.cached_tokens + row.output_tokens;
  return layout({
    title: 'API 用量',
    admin,
    active: 'api',
    charts: true,
    body: html`${pageHead({ title: 'API 用量', desc: '托管翻译调用模型的消耗与成本；自带 Key 的请求不经过服务器，不在这里。', range })}
${tabs(TABS, 'summary')}
${kpis([
    kpiCard({ label: '托管请求', value: num(cur.requests), cur: cur.requests, prev: prev.requests, spark: col('requests'), cls: 'c1', sub: cur.failed ? `失败 ${pct(cur.failed, cur.requests)}` : '' }),
    kpiCard({ label: '翻译字数', value: num(cur.chars), cur: cur.chars, prev: prev.chars }),
    kpiCard({ label: '输入 token', value: num(cur.input_tokens), cur: cur.input_tokens, prev: prev.input_tokens, spark: series.map((r) => r.input_tokens + r.cached_tokens), cls: 'c1', sub: cur.cached_tokens ? `缓存命中 ${pct(cur.cached_tokens, cur.input_tokens)}` : '' }),
    kpiCard({ label: '输出 token', value: num(cur.output_tokens), cur: cur.output_tokens, prev: prev.output_tokens, spark: col('output_tokens'), cls: 'c4' }),
    kpiCard({ label: '模型成本（估算）', value: usd(cur.cost_micros), cur: cur.cost_micros, prev: prev.cost_micros, inverse: true, spark: col('cost_micros'), cls: 'c5', sub: cur.chars ? `每万字 ${usd((cur.cost_micros / cur.chars) * 10_000)}` : '' }),
    kpiCard({ label: '被拒绝的请求', value: num(cur.rejected), cur: cur.rejected, prev: prev.rejected, inverse: true, sub: '没有调用模型，不扣点' }),
  ])}
${panels([
    panel('token', rangeChart(range, {
      width: 660, stacked: true, empty: '模型返回用量数据后，将在这里展示消耗',
      series: [
        { name: '输入（未命中缓存）', values: col('input_tokens'), cls: 'c1', kind: 'bar' },
        { name: '输入（缓存命中）', values: col('cached_tokens'), cls: 'c6', kind: 'bar' },
        { name: '输出', values: col('output_tokens'), cls: 'c4', kind: 'bar' },
      ],
      tooltipItems: (i) => [
        { label: '输入（未命中缓存）', value: num(series[i].input_tokens), tone: 'c1' },
        { label: '输入（缓存命中）', value: num(series[i].cached_tokens), tone: 'c6' },
        { label: '输出', value: num(series[i].output_tokens), tone: 'c4' },
        { label: '合计', value: num(tokens(series[i])), total: true },
      ],
    }), { span: 'main', note: `${unit} · 输入含缓存命中`, value: `${num(cur.input_tokens + cur.output_tokens)} token` }),
    panel('模型路由', donut(report.providers.map((p) => ({ label: ROUTES[p.key][0], value: p.requests, cls: ROUTES[p.key][1] }))) || emptyChart('暂无模型调用'), { span: 'side', note: '主力、缓存、备用与失败' }),
    panel('模型成本', rangeChart(range, {
      width: 660, empty: '暂无模型成本数据', series: [{ name: '模型成本（估算）', values: col('cost_micros').map((v) => v / 1_000_000), cls: 'c6' }],
      format: (v) => usd(v * 1_000_000), axisFormat: (v) => `$${Number(v).toFixed(2)}`,
    }), { span: 'main', note: `${unit} · 按模型单价估算` }),
    panel('成本按用户类型', report.audiences.some((a) => a.cost_micros > 0)
      ? barList(report.audiences.filter((a) => a.cost_micros > 0).map((a) => ({ label: AUDIENCE[a.key]?.[0] || a.key, value: a.cost_micros, cls: AUDIENCE[a.key]?.[1], note: `${num(a.users)} 人` })), { format: usd })
      : emptyChart('暂无模型成本数据'), { span: 'side', note: report.costPerSubscriberMicros != null ? `平均每位订阅用户 ${usd(report.costPerSubscriberMicros)}` : '' }),
    panel('按服务商与模型', modelTable(report.models), { span: 'wide', note: '成本按「规则与服务配置」里的单价估算' }),
    panel('被拒绝的请求', sortedTable({
      name: 'rejections', rows: report.rejections, fallback: '-count', empty: '所选范围内没有被拒绝的请求。',
      columns: [
        { key: 'reason', label: '原因', value: (r) => REJECTIONS[r.key] || r.key },
        { key: 'count', label: '次数', num: true, value: (r) => r.n, cell: (r) => num(r.n) },
        { key: 'users', label: '人数', num: true, value: (r) => r.users, cell: (r) => num(r.users) },
      ],
    }), { span: 'wide' }),
  ])}`,
  });
}

export function apiUsersPage({ admin, range, list }) {
  const t = list.totals;
  return layout({
    title: 'API 用量 · 按用户',
    admin,
    active: 'api',
    body: html`${pageHead({ title: 'API 用量', desc: '每位使用托管翻译的用户；被拒指点数不足、过频等未调用模型的请求。', range })}
${tabs(TABS, 'users')}
${kpis([
    kpiCard({ label: '用户', value: num(t.users) }),
    kpiCard({ label: '请求', value: num(t.requests), sub: `失败 ${num(t.failed)} · 被拒 ${num(t.rejected)}` }),
    kpiCard({ label: 'token', value: num(t.input_tokens + t.output_tokens), sub: `输入 ${num(t.input_tokens)} · 输出 ${num(t.output_tokens)}` }),
    kpiCard({ label: '成本（估算）', value: usd(t.cost_micros), sub: t.users ? `人均 ${usd(t.cost_micros / t.users)}` : '' }),
  ])}
<section class="card">
  ${filterBar({ search: { value: list.q, placeholder: '用户名、邮箱或用户 ID' }, total: list.total, unit: '位', page: list.page, pages: list.pages })}
  ${listTable({
    name: 'api-users', list, empty: list.q ? '没有匹配的用户。' : '所选范围内没有用户使用托管翻译。',
    columns: [
      { key: 'user', label: '用户', cell: (u) => html`<a href="/users/${u.user_id}?tab=usage">${u.username || shortId(u.user_id)}</a>${u.email ? html` <span class="muted" dir="ltr">${u.email}</span>` : ''}${u.hosted_frozen_at ? html` <span class="tag warn">已冻结</span>` : ''}` },
      { key: 'kind', label: '类型', cell: (u) => KIND[u.audience] },
      { key: 'requests', label: '请求', num: true, cell: (u) => num(u.requests) },
      { key: 'failed', label: '失败', num: true, cell: (u) => dash(u.failed) },
      { key: 'rejected', label: '被拒', num: true, cell: (u) => dash(u.rejected) },
      { key: 'chars', label: '字数', num: true, cell: (u) => num(u.chars) },
      { key: 'tokens', label: 'token（入 / 出）', num: true, cell: (u) => `${num(u.input_tokens)} / ${num(u.output_tokens)}` },
      { key: 'credits', label: '扣点', num: true, cell: (u) => (u.audience === 'subscriber' ? '订阅' : displayCredits(u.credit_units)) },
      { key: 'cost', label: '成本（估算）', num: true, cell: (u) => usd(u.cost_micros) },
      { key: 'last', label: '最近使用', desc: true, cell: (u) => dt(u.last_used) },
    ],
  })}
</section>`,
  });
}
