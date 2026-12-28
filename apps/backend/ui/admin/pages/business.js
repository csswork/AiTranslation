/** 经营收支：收入、支出与利润；录入支出在第二个标签页。 */
import { html } from 'hono/html';
import { EXPENSE_CATEGORIES, RECURRING } from '../../../src/admin/finance.js';
import { sumBuckets } from '../../../src/admin/range.js';
import { barList, donut } from '../charts.js';
import { emptyChart, filterBar, kpiCard, kpis, more, pageHead, panel, panels, rangeChart, sortedTable, tabs, UNIT_NAMES } from '../components.js';
import { cents, country, minor, num, pct, PLAN_NAMES, PLAN_TONES } from '../format.js';
import { layout } from '../layout.js';

const TABS = [['/business', '收支概况', 'summary'], ['/expenses', '支出录入', 'expenses']];
const dollars = { format: (v) => `$${Number(v).toFixed(v > 0 && v < 1 ? 4 : 2)}`, axisFormat: (v) => `$${Math.abs(v) >= 1000 ? `${Math.round(v / 100) / 10}k` : Math.round(v * 100) / 100}` };

export function businessPage({ admin, range, report }) {
  const { finance: f, subs } = report;
  const cur = f.current;
  const prev = f.previous || {};
  const unit = UNIT_NAMES[range.unit];
  const series = sumBuckets(f.daily, range, ['net', 'newNet', 'renewalNet', 'expenses', 'api', 'fees', 'other']);
  const col = (key) => series.map((row) => row[key] / 100);
  const running = (values) => { let sum = 0; return values.map((v) => (sum += v)); };
  const profit = series.map((row) => (row.net - row.expenses) / 100);
  const apiName = f.useBills ? '模型 API（账单）' : '模型 API（估算）';
  const parts = [
    { label: apiName, value: cur.api, cls: 'c5' },
    { label: '支付手续费（估算）', value: cur.fees, cls: 'c3' },
    ...Object.entries(f.byCategory).map(([key, value], i) => ({ label: EXPENSE_CATEGORIES[key] || key, value, cls: ['c1', 'c4', 'c6', 'c2'][i % 4] })),
  ].filter((p) => p.value > 0);
  const otherCurrencies = report.currencies.filter((c) => c.currency !== 'USD');
  return layout({
    title: '经营收支',
    admin,
    active: 'business',
    charts: true,
    body: html`${pageHead({ title: '经营收支', desc: `USD 税前金额；${f.useBills ? '模型成本按录入的账单' : '模型成本按用量估算'}，手续费按费率估算。`, range })}
${tabs(TABS, 'summary')}
${kpis([
    kpiCard({ label: '净收入', value: cents(cur.net), cur: cur.net, prev: prev.net, spark: col('net'), cls: 'c2', sub: cur.refunded ? `毛收入 ${cents(cur.gross)} · 退款 ${cents(cur.refunded)}` : `${num(cur.orders)} 笔订单` }),
    kpiCard({ label: '总支出', value: cents(cur.expenses), cur: cur.expenses, prev: prev.expenses, inverse: true, spark: col('expenses'), cls: 'c5', sub: f.useBills ? '模型成本按账单' : '模型成本按估算' }),
    kpiCard({ label: cur.profit >= 0 ? '利润' : '亏损', value: cents(cur.profit), sub: cur.margin != null ? `利润率 ${(cur.margin * 100).toFixed(1)}%` : '还没有收入' }),
    kpiCard({ label: '续费收入', value: cents(cur.renewalNet), cur: cur.renewalNet, prev: prev.renewalNet, sub: cur.net ? `占净收入 ${pct(cur.renewalNet, cur.net)}` : '' }),
    kpiCard({ label: '当前有效订阅', href: '/subscriptions', value: num(subs.active), sub: `自动续订 ${num(subs.recurring)} · 一次性 ${num(subs.oneTime)}` }),
    kpiCard({ label: '月经常性收入（MRR）', value: cents(subs.mrrCents), sub: subs.recurring ? `年化 ${cents(subs.mrrCents * 12)} · 按价格展示估算` : '只算自动续订' }),
  ])}
${panels([
    panel('收支与利润', rangeChart(range, { width: 660, ...dollars, empty: '暂无收支记录，录入支出或产生订单后显示趋势', series: [
      { name: '净收入', values: col('net'), cls: 'c2', kind: 'bar' },
      { name: '支出', values: col('expenses'), cls: 'c5', kind: 'bar' },
      { name: '利润', values: profit, cls: 'c1' },
    ] }), { span: 'main', note: `${unit} · 折线为利润` }),
    panel('支出构成', donut(parts, { format: cents, valueLabel: '金额', center: cents(cur.expenses).replace('US', '') }) || emptyChart('暂无支出记录'), { span: 'side' }),
  ])}
${more('收入明细', html`${panels([
    panel('新购与续费', rangeChart(range, { ...dollars, stacked: true, empty: '所选范围内没有收入', series: [
      { name: '新购', values: col('newNet'), cls: 'c2', kind: 'bar' },
      { name: '续费', values: col('renewalNet'), cls: 'c4', kind: 'bar' },
    ] }), { span: 'wide', note: `${unit} · 净额，USD 税前` }),
    panel('收入按方案', donut(f.byPlan.map((p) => ({ label: `${PLAN_NAMES[p.plan]} · ${p.orders} 笔`, value: Math.round(p.net), cls: PLAN_TONES[p.plan] })), { format: cents, valueLabel: '金额', center: cents(cur.net).replace('US', '') }) || emptyChart('所选范围内没有收入')),
    panel('收入地区', report.countries.length ? barList(report.countries.map((c) => ({ label: country(c.key), value: Number(c.revenue), note: `${c.orders} 笔` })), { format: cents, cls: 'c2' }) : emptyChart('所选范围内没有收入'), { note: 'Creem 账单国家' }),
    panel('其他币种收入', otherCurrencies.length ? html`<ul class="plain">${otherCurrencies.map((c) => html`<li dir="ltr">${minor(c.gross - c.refunded, c.currency)} <span class="muted">（${c.orders} 笔，不计入上面的 USD 合计）</span></li>`)}</ul>` : '', { span: 'wide' }),
  ])}`, { note: `毛收入 ${cents(cur.gross)} · ${num(f.payers)} 位付费用户，人均 ${cents(f.payers ? cur.net / f.payers : 0)}` })}
${more('支出明细', html`${panels([
    panel('支出', rangeChart(range, { ...dollars, stacked: true, empty: '所选范围内没有支出', series: [
      { name: apiName, values: col('api'), cls: 'c5', kind: 'bar' },
      { name: '支付手续费', values: col('fees'), cls: 'c3', kind: 'bar' },
      { name: '其他支出', values: col('other'), cls: 'c1', kind: 'bar' },
    ] }), { span: 'wide', note: `${unit} · 循环支出按天分摊` }),
  ])}${Object.keys(f.byCategory).length ? '' : html`<p class="fine">服务器、域名、发信等固定支出还没有录入，利润只扣除了模型与支付手续费。<a href="/expenses">去录入</a></p>`}`, {
    note: `模型 ${cents(cur.api)} · 手续费 ${cents(cur.fees)} · 其他 ${cents(cur.other)}${cur.apiBills ? ` · 录入的模型账单 ${cents(cur.apiBills)}，估算 ${cents(cur.apiEstimate)}` : ''}`,
  })}
${more('累计趋势', rangeChart(range, { ...dollars, empty: '暂无收支记录', series: [
    { name: '累计净收入', values: running(col('net')), cls: 'c2' },
    { name: '累计支出', values: running(col('expenses')), cls: 'c5' },
    { name: '累计利润', values: running(profit), cls: 'c1' },
  ] }), { note: '所选范围内累计的收入、支出与利润' })}`,
  });
}

export function expensesPage({ admin, expenses, category, today, note }) {
  const running = expenses.filter((e) => e.recurring !== 'none' && (!e.end_date || e.end_date >= today));
  const perMonth = running.reduce((n, e) => n + (e.recurring === 'yearly' ? e.amount_cents / 12 : e.amount_cents), 0);
  const rows = category ? expenses.filter((e) => e.category === category) : expenses;
  return layout({
    title: '支出录入',
    admin,
    active: 'business',
    note,
    body: html`${pageHead({ title: '经营收支', desc: '录入服务器、域名、发信、推广等支出。收入、模型成本和手续费自动统计，不用录入。' })}
${tabs(TABS, 'expenses')}
<details class="more"${expenses.length ? '' : html` open`}><summary>录入支出<span>金额按美元；每月或每年循环的按天分摊到报表</span></summary><div class="more-body">
  <form method="post" action="/expenses" class="expense-form">
    <label>类别<select name="category" required>${Object.entries(EXPENSE_CATEGORIES).map(([key, label]) => html`<option value="${key}">${label}</option>`)}</select></label>
    <label>金额（USD）<input name="amount" inputmode="decimal" required placeholder="10.00" dir="ltr"></label>
    <label>周期<select name="recurring">${Object.entries(RECURRING).map(([key, label]) => html`<option value="${key}">${label}</option>`)}</select></label>
    <label>日期 / 开始<input name="start_date" type="date" required value="${today}"></label>
    <label>结束（循环支出可选）<input name="end_date" type="date"></label>
    <label class="span">备注<input name="note" maxlength="200" placeholder="例如 Hetzner CX22、huaci.app 续费"></label>
    <button class="button primary" type="submit">添加</button>
  </form>
  <p class="fine">录入「模型 API 账单」后，可在「规则与服务配置 · 收支口径」里改为按账单计算模型成本。</p>
</div></details>
<section class="card">
  <h2>已录入</h2>
  ${filterBar({ total: rows.length, unit: `项${running.length ? ` · 当前固定支出 ${cents(perMonth)} / 月` : ''}`, selects: [{ name: 'category', label: '类别', options: EXPENSE_CATEGORIES, value: category }] })}
  ${sortedTable({
    name: 'expenses', rows, fallback: '-start', empty: '还没有录入支出。',
    columns: [
      { key: 'category', label: '类别', value: (e) => EXPENSE_CATEGORIES[e.category] || e.category },
      { key: 'amount', label: '金额', num: true, attrs: () => html` dir="ltr"`, value: (e) => e.amount_cents, cell: (e) => cents(e.amount_cents) },
      { key: 'recurring', label: '周期', value: (e) => RECURRING[e.recurring] },
      { key: 'start', label: '开始', desc: true, value: (e) => e.start_date },
      { key: 'end', label: '结束', desc: true, value: (e) => e.end_date, cell: (e) => e.end_date || (e.recurring === 'none' ? '—' : '持续') },
      { key: 'note', label: '备注', value: (e) => e.note || '' },
      { key: 'by', label: '录入', value: (e) => e.created_by || '', cell: (e) => html`<span class="muted">${e.created_by || ''}</span>` },
      { label: '', cell: (e) => html`<form method="post" action="/expenses/${e.id}/delete" class="inline"><input name="reason" required maxlength="200" placeholder="删除原因"><button class="link-button" type="submit">删除</button></form>` },
    ],
  })}
</section>`,
  });
}
