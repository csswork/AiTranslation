/** 异常（A8）：出错的托管请求与支付回调。 */
import { html } from 'hono/html';
import { FAILURE_RESULTS, PAYMENT_STATES } from '../../../src/admin/lists.js';
import { filterBar, listTable, pageHead, tabs } from '../components.js';
import { dt, errorLabel, featureLabel, num, PROVIDER_NAMES, userLink } from '../format.js';
import { layout, urlWith } from '../layout.js';

const TABS = [['/events', '托管请求', 'requests'], ['/events?tab=payments', '支付回调', 'payments']];

function failuresSection(list) {
  const f = list.filters;
  return html`${list.counts.length ? html`<div class="chips" aria-label="错误类型">${list.counts.map((c) => html`<a href="${urlWith({ error: f.error === c.key ? null : c.key, page: null })}"${f.error === c.key ? html` aria-current="true"` : ''} title="${c.key}">${errorLabel(c.key)}<b>${num(c.n)}</b></a>`)}</div>` : ''}
<section class="card">
  ${filterBar({
    search: { value: f.q, placeholder: '用户名、邮箱或用户 ID' }, total: list.total, page: list.page, pages: list.pages,
    selects: [
      { name: 'result', label: '结果', options: FAILURE_RESULTS, value: f.result },
      { name: 'error', label: '错误', options: Object.fromEntries(list.counts.map((c) => [c.key, errorLabel(c.key)])), value: f.error },
    ],
  })}
  ${listTable({
    name: 'failures', list, empty: '所选范围内没有出错的请求。',
    columns: [
      { key: 'time', label: '时间', desc: true, cell: (e) => dt(e.created_at) },
      { key: 'user', label: '用户', cell: (e) => userLink(e.user_id, e.username) },
      { key: 'feature', label: '功能', cell: (e) => featureLabel(e.surface || (e.kind === 'image' ? 'image' : 'unknown')) },
      { key: 'provider', label: '服务商', cell: (e) => PROVIDER_NAMES[e.provider] || e.provider || '—' },
      { key: 'model', label: '模型', attrs: () => html` dir="ltr"`, cell: (e) => e.model || '—' },
      { key: 'chars', label: '字数', num: true, cell: (e) => num(e.chars) },
      { key: 'latency', label: '耗时', num: true, cell: (e) => (e.latency_ms == null ? '—' : `${num(e.latency_ms)} ms`) },
      { key: 'error', label: '错误', cell: (e) => (e.error ? html`<span title="${e.error}">${errorLabel(e.error)}</span>` : '—') },
      { key: 'status', label: '结果', cell: (e) => FAILURE_RESULTS[e.status === 'failed' ? 'failed' : 'fallback'] },
    ],
  })}
  <p class="fine">失败的请求已自动返还点数。</p>
</section>`;
}

function paymentsSection(list) {
  const f = list.filters;
  return html`<section class="card">
  ${filterBar({
    search: { value: f.q, placeholder: '事件类型或对象 ID' }, total: list.total, page: list.page, pages: list.pages,
    selects: [{ name: 'state', label: '状态', options: PAYMENT_STATES, value: f.state }],
  })}
  ${listTable({
    name: 'payments', list, empty: '所选范围内没有支付回调。',
    columns: [
      { key: 'time', label: '收到', desc: true, cell: (p) => dt(p.received_at) },
      { key: 'event', label: '事件', cell: (p) => p.event_type },
      { key: 'object', label: '对象', attrs: () => html` dir="ltr"`, cell: (p) => (p.object_id ? html`<code>${p.object_id}</code>` : '—') },
      { key: 'state', label: '处理时间', desc: true, cell: (p) => (p.processed_at ? dt(p.processed_at) : html`<span class="tag warn">${p.error || '未处理'}</span>`) },
    ],
  })}
  <p class="fine">处理失败的回调会由 Creem 自动重试；重试成功后状态变为已处理。</p>
</section>`;
}

export const eventsPage = ({ admin, range, tab, list }) => layout({
  title: '异常',
  admin,
  active: 'events',
  body: html`${pageHead({ title: '异常', desc: '出错的托管请求与支付回调。', range })}
${tabs(TABS, tab)}
${tab === 'payments' ? paymentsSection(list) : failuresSection(list)}`,
});
