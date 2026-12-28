/** 概览（A2）：只放每天要看的数字、两张趋势图、转化漏斗和最近的安装；其余内容在各专题页。 */
import { html } from 'hono/html';
import { funnel } from '../charts.js';
import { emptyChart, kpiCard, kpis, pageHead, panel, panels, rangeChart, UNIT_NAMES } from '../components.js';
import { minor, num, pct, usd } from '../format.js';
import { layout } from '../layout.js';
import { installTable } from './installs.js';

export function overviewPage({ admin, range, report, installs }) {
  const { current: cur, series } = report;
  const prev = report.previous || {};
  const col = (key) => series.map((row) => row[key]);
  const unit = UNIT_NAMES[range.unit];
  const steps = [
    { label: '安装', value: report.funnel.installs },
    { label: '用过翻译', value: report.funnel.used },
    { label: '注册', value: report.funnel.registered },
    { label: '订阅', value: report.funnel.subscribed },
  ];
  return layout({
    title: '概览',
    admin,
    active: 'overview',
    charts: true,
    body: html`${pageHead({ title: '概览', range })}
${kpis([
    kpiCard({ label: '安装', href: '/installs', value: num(cur.installs), cur: cur.installs, prev: prev.installs, spark: col('installs'), cls: 'c3' }),
    kpiCard({ label: '新注册', href: '/users', value: num(cur.members), cur: cur.members, prev: prev.members, spark: col('members'), cls: 'c1' }),
    kpiCard({ label: '活跃用户', href: '/api-usage/users', value: num(cur.active_users), cur: cur.active_users, prev: prev.active_users, spark: col('active_users'), cls: 'c2', sub: '用过托管翻译' }),
    kpiCard({ label: '托管请求', href: '/api-usage', value: num(cur.requests), cur: cur.requests, prev: prev.requests, spark: col('requests'), cls: 'c1',
      sub: cur.failed ? `失败 ${pct(cur.failed, cur.requests)}` : '' }),
    kpiCard({ label: '模型成本（估算）', href: '/api-usage', value: usd(cur.cost_micros), cur: cur.cost_micros, prev: prev.cost_micros, inverse: true, spark: col('cost_micros'), cls: 'c5' }),
    kpiCard({ label: '净收入', href: '/business', value: minor(cur.revenue_usd, 'USD'), cur: cur.revenue_usd, prev: prev.revenue_usd, spark: col('revenue_usd'), cls: 'c2', sub: 'USD 税前，已扣退款' }),
  ])}
${panels([
    panel('增长趋势', rangeChart(range, { width: 560, series: [
      { name: '安装', values: col('installs'), cls: 'c3' },
      { name: '新注册', values: col('members'), cls: 'c1' },
      { name: '活跃用户', values: col('active_users'), cls: 'c2' },
      { name: '新订阅', values: col('subs'), cls: 'c4' },
    ].filter((s) => s.values.some((v) => v > 0)) }), { note: unit }),
    panel('托管请求', rangeChart(range, { width: 560, stacked: true, empty: '暂无托管请求', series: [
      { name: '成功', values: series.map((row) => row.requests - row.failed), cls: 'c1', kind: 'bar' },
      { name: '失败', values: col('failed'), cls: 'c5', kind: 'bar' },
    ] }), { note: unit }),
    panel('转化漏斗', report.funnel.installs ? funnel(steps) : emptyChart('所选范围内没有安装'), { span: 'wide', note: '这段时间安装的用户后来做了什么' }),
    panel('最近安装', installTable(installs, { pager: false }), {
      span: 'wide', note: installs.total > installs.rows.length ? `所选范围内共 ${num(installs.total)} 次，列出前 ${num(installs.rows.length)} 次` : `所选范围内共 ${num(installs.total)} 次`,
      action: html`<a class="panel-action" href="/installs">查看全部 →</a>`,
    }),
  ])}
<p class="fine">环比为上一个等长周期；选「全部」时没有环比。</p>`,
  });
}
