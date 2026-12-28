/** 订阅与订单（A5）：两个标签页，默认列出全部时间，否则较早开通、仍然有效的订阅会看不到。 */
import { html } from 'hono/html';
import { ORDER_STATUS, SUBSCRIPTION_STATUS } from '../../../src/admin/lists.js';
import { filterBar, listTable, pageHead, tabs } from '../components.js';
import { d, dt, minor, PLAN_NAMES, userLink } from '../format.js';
import { layout } from '../layout.js';

const TABS = [['/subscriptions', '订阅', 'subscriptions'], ['/subscriptions?tab=orders', '订单', 'orders']];
const plan = { key: 'plan', label: '方案', cell: (r) => PLAN_NAMES[r.plan] || r.plan || '—' };
const code = (value) => html`<code>${value}</code>`;
const ltr = () => html` dir="ltr"`;

const SUBSCRIPTION_COLUMNS = [
  { key: 'user', label: '用户', cell: (s) => userLink(s.user_id, s.username) },
  plan,
  { key: 'status', label: '状态', cell: (s) => html`<span title="${s.status}">${SUBSCRIPTION_STATUS[s.status] || s.status}</span>` },
  { key: 'created', label: '开通', desc: true, cell: (s) => d(s.created_at) },
  { key: 'end', label: '本期结束', desc: true, cell: (s) => d(s.current_period_end) },
  { key: 'updated', label: '更新', desc: true, cell: (s) => dt(s.updated_at) },
  { key: 'provider', label: 'Creem 订阅', attrs: ltr, cell: (s) => code(s.provider_subscription_id) },
];
const ORDER_COLUMNS = [
  { key: 'time', label: '时间', desc: true, cell: (o) => dt(o.created_at) },
  { key: 'user', label: '用户', cell: (o) => userLink(o.user_id, o.username) },
  plan,
  { key: 'amount', label: '金额（税前）', num: true, attrs: ltr, cell: (o) => minor(o.amount, o.currency) },
  { key: 'refunded', label: '已退款', num: true, attrs: ltr, cell: (o) => (o.refunded_amount ? minor(o.refunded_amount, o.currency) : '—') },
  { key: 'status', label: '状态', cell: (o) => html`<span title="${o.status}">${ORDER_STATUS[o.status] || o.status}</span>` },
  { key: 'provider', label: 'Creem 交易', attrs: ltr, cell: (o) => code(o.provider_order_id) },
];

export function subscriptionsPage({ admin, range, tab, list }) {
  const orders = tab === 'orders';
  const f = list.filters;
  return layout({
    title: '订阅与订单',
    admin,
    active: 'subscriptions',
    body: html`${pageHead({ title: '订阅与订单', range, rangeLabel: orders ? '付款时间' : '开通时间' })}
${tabs(TABS, tab)}
<section class="card">
  ${filterBar({
    search: { value: f.q, placeholder: orders ? '用户、邮箱或 Creem 交易 ID' : '用户、邮箱或 Creem 订阅 ID' }, total: list.total, unit: orders ? '笔' : '个', page: list.page, pages: list.pages,
    selects: [
      { name: 'status', label: '状态', options: orders ? ORDER_STATUS : SUBSCRIPTION_STATUS, value: f.status },
      { name: 'plan', label: '方案', options: PLAN_NAMES, value: f.plan },
    ],
  })}
  ${listTable({ name: tab, list, columns: orders ? ORDER_COLUMNS : SUBSCRIPTION_COLUMNS, empty: orders ? '没有匹配的订单。' : '没有匹配的订阅。' })}
  ${orders ? html`<p class="fine">退款在 Creem 后台发起，结果通过回调写回这里。</p>` : ''}
</section>`,
  });
}
