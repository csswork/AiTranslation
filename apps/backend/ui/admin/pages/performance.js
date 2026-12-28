/** 性能：响应耗时、请求字数、使用时段，以及按国家、人群、场景或扩展版本切换的响应速度表。 */
import { html } from 'hono/html';
import { SPEED_DIMENSIONS } from '../../../src/admin/reports.js';
import { FEATURE_LABELS } from '../../../src/usage/features.js';
import { heatmap, histogram } from '../charts.js';
import { emptyChart, pageHead, panel, panels, sortedTable } from '../components.js';
import { country, KIND, num, pct } from '../format.js';
import { layout, urlWith } from '../layout.js';

const SURFACE = { ...FEATURE_LABELS, selection: '划词弹窗', page: '网页元素', image: '图片', pdf: 'PDF' };
const NAMES = {
  country: (key) => (key ? country(key) : '未记录'),
  audience: (key) => KIND[key] || '未记录',
  surface: (key) => SURFACE[key] || '未标记（旧版扩展）',
  ext_version: (key) => key || '未记录（旧版扩展）',
};
/** 样本太少时百分位没有意义，只显示请求数。 */
const MIN_SAMPLE = 20;

function speedTable(rows, dimension) {
  const time = (key, label, field, sampleOf, title = '') => {
    const value = (r) => (r[field] != null && sampleOf(r) >= MIN_SAMPLE ? r[field] : null);
    return { key, label, num: true, title, value, cell: (r) => (value(r) == null ? '—' : `${num(value(r))} ms`) };
  };
  const share = (key, label, field) => ({ key, label, num: true, value: (r) => r[field] / r.n, cell: (r) => (r[field] ? pct(r[field], r.n) : '—') });
  const timed = (r) => r.timed;
  const streamed = (r) => r.streamed;
  const modelled = (r) => r.n - r.cached;
  return sortedTable({
    name: 'speed', rows, fallback: '-requests', empty: '所选范围内没有文字请求。',
    columns: [
      { key: 'name', label: SPEED_DIMENSIONS[dimension], value: (r) => NAMES[dimension](r.key) },
      { key: 'requests', label: '请求', num: true, value: (r) => r.n, cell: (r) => num(r.n) },
      time('total50', '总耗时 P50', 'server_p50', timed, '收到请求到响应就绪，不含网络往返'),
      time('total90', '总耗时 P90', 'server_p90', timed),
      time('first50', '首字 P50', 'ttft_p50', streamed, '只统计流式请求'),
      time('first90', '首字 P90', 'ttft_p90', streamed),
      time('prepare', '准备 P50', 'precheck_p50', timed, '鉴权、额度检查与预扣'),
      time('model50', '模型 P50', 'model_p50', modelled),
      time('model90', '模型 P90', 'model_p90', modelled),
      share('fallback', '改用备用', 'fallback'),
      share('cached', '缓存命中', 'cached'),
      share('failed', '失败', 'failed'),
    ],
  });
}

export function performancePage({ admin, range, report, dimension }) {
  const { latency, sizes, heat, speed } = report;
  const latencyBuckets = ['<1s', '1–2s', '2–4s', '4–8s', '≥8s'].map((label, i) => ({ label, value: latency[`b${i + 1}`] }));
  const sizeBuckets = ['≤50', '≤200', '≤500', '≤2000', '>2000'].map((label, i) => ({ label, value: sizes[`b${i + 1}`] }));
  return layout({
    title: '性能',
    admin,
    active: 'performance',
    charts: true,
    body: html`${pageHead({ title: '性能', desc: '托管请求的响应速度与使用时段。', range })}
${panels([
    panel('响应耗时', latency.p50 != null ? html`<dl class="stats">${['p50', 'p90', 'p95', 'p99'].map((p) => html`<div><dt>${p.toUpperCase()}</dt><dd>${num(latency[p])} ms</dd></div>`)}</dl>${histogram(latencyBuckets, { cls: 'c4' })}` : emptyChart('暂无成功的请求'), { note: '成功请求的模型耗时' }),
    panel('请求字数', histogram(sizeBuckets, { cls: 'c1' }) || emptyChart('暂无成功的请求'), { note: '每次请求的字符数' }),
    panel('响应速度', speedTable(speed, dimension), {
      span: 'wide', note: `文字请求；少于 ${MIN_SAMPLE} 条不计百分位`,
      action: html`<nav class="seg" aria-label="统计维度">${Object.entries(SPEED_DIMENSIONS).map(([key, label]) => html`<a href="${urlWith({ by: key })}"${key === dimension ? html` aria-current="true"` : ''}>${label}</a>`)}</nav>`,
    }),
    panel('使用时段', heatmap(heat, { timeZone: range.timeZone }) || emptyChart('暂无请求时段数据'), { span: 'wide', note: `星期 × 小时 · ${range.timeZone}` }),
  ])}`,
  });
}
