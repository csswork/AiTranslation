/**
 * 管理端的记录列表：点数流水、托管请求、被拒请求、异常、支付回调、订阅、订单与审计。
 * 每个列表都按时间范围取数，在数据库里筛选、排序和分页，所以排序作用于全部记录，不只是当前页。
 * params 是查询参数；userId 为空时列出全部用户。
 */
import { INCOME_TYPES } from '../usage/activity.js';
import { FEATURE_LABELS } from '../usage/features.js';
import { binder, likeTerm, pagedList, pick, searchTerm } from './listing.js';

const asOptions = (keys) => Object.fromEntries(keys.map((key) => [key, key]));
/** 按用户名、邮箱或用户 ID 匹配。 */
const userMatch = (bind, term) => {
  const exact = bind(term.toLowerCase());
  return `(u.email = ${exact} OR u.username LIKE ${bind(likeTerm(term.toLowerCase()))} OR u.id::text = ${exact})`;
};

/* ---------- 点数流水 ---------- */

export const LEDGER_TYPES = { income: INCOME_TYPES, expense: ['usage', 'void'] };

export async function listLedger(db, range, params = {}, { direction, userId = null }) {
  const { bind, params: values } = binder([range.from, range.to]);
  const type = pick(params.type, asOptions(LEDGER_TYPES[direction]));
  const q = userId ? '' : searchTerm(params.q);
  const where = [`l.amount_units ${direction === 'income' ? '>' : '<'} 0`, 'l.created_at >= $1', 'l.created_at < $2'];
  if (userId) where.push(`l.user_id = ${bind(userId)}`);
  if (type) where.push(`l.entry_type = ${bind(type)}`);
  if (q) where.push(userMatch(bind, q));
  const list = await pagedList(db, {
    select: 'l.id, l.user_id, u.username, l.entry_type, l.amount_units, l.reason, l.created_at',
    source: `credit_ledger l JOIN users u ON u.id = l.user_id WHERE ${where.join(' AND ')}`,
    params: values, query: params, tie: 'l.id DESC', fallback: '-time',
    // 支出是负数：按点数从大到小应先列出扣得最多的。
    columns: { time: 'l.created_at', user: 'u.username', type: 'l.entry_type', amount: 'ABS(l.amount_units)', reason: 'l.reason' },
  });
  return { ...list, filters: { q, type } };
}

/* ---------- 托管请求 ---------- */

export const REQUEST_STATUS = { ok: '成功', failed: '失败', pending: '处理中' };
const REQUEST_COLUMNS = {
  time: 'e.created_at', user: 'u.username', feature: "COALESCE(e.surface, CASE WHEN e.kind = 'image' THEN 'image' END)", version: "string_to_array(e.ext_version, '.')::int[]",
  audience: 'e.audience', chars: 'e.chars', credits: 'e.cost_units', model: 'e.model', input: 'e.input_tokens', output: 'e.output_tokens',
  cost: 'e.cost_micros', latency: 'e.latency_ms', lang: 'e.target_lang', status: 'e.status', error: 'e.error',
};
const REQUEST_FIELDS = `e.id, e.user_id, u.username, e.kind, e.audience, e.chars, e.cost_units, e.provider, e.model, e.input_tokens, e.output_tokens,
  e.cost_micros, e.latency_ms, e.target_lang, e.status, e.error, e.created_at, e.surface, e.ext_version`;

export async function listRequests(db, range, params = {}, { userId = null } = {}) {
  const { bind, params: values } = binder([range.from, range.to]);
  const filters = { q: userId ? '' : searchTerm(params.q), status: pick(params.status, REQUEST_STATUS), feature: pick(params.feature, { ...FEATURE_LABELS, unknown: '' }) };
  const where = ['e.created_at >= $1', 'e.created_at < $2'];
  if (userId) where.push(`e.user_id = ${bind(userId)}`);
  if (filters.q) where.push(userMatch(bind, filters.q));
  if (filters.status) where.push(`e.status = ${bind(filters.status)}`);
  if (filters.feature) where.push(`COALESCE(${REQUEST_COLUMNS.feature}, 'unknown') = ${bind(filters.feature)}`);
  const list = await pagedList(db, {
    select: REQUEST_FIELDS, source: `usage_events e JOIN users u ON u.id = e.user_id WHERE ${where.join(' AND ')}`,
    params: values, columns: REQUEST_COLUMNS, tie: 'e.id DESC', query: params, fallback: '-time',
  });
  return { ...list, filters };
}

/** 单个用户被拒绝的请求（与请求明细同页，参数带后缀 _rejected）。 */
export const listRejections = (db, range, params, { userId }) => pagedList(db, {
  select: 'reason, chars, cost_units, target_lang, created_at',
  source: 'usage_rejections WHERE created_at >= $1 AND created_at < $2 AND user_id = $3',
  params: [range.from, range.to, userId], query: params, suffix: '_rejected', tie: 'id', fallback: '-time',
  columns: { time: 'created_at', reason: 'reason', chars: 'chars', credits: 'cost_units', lang: 'target_lang' },
});

/* ---------- 异常 ---------- */

export const FAILURE_RESULTS = { failed: '失败（已返还）', fallback: '备用模型完成' };

/** 出错的托管请求：失败的，以及主力失败、由备用模型完成的。counts 是所选范围内各错误码的次数。 */
export async function listFailures(db, range, params = {}) {
  const base = "e.created_at >= $1 AND e.created_at < $2 AND (e.status = 'failed' OR e.error IS NOT NULL)";
  const { rows: counts } = await db.query(
    `SELECT error AS key, COUNT(*)::int AS n FROM usage_events e WHERE ${base} AND e.error IS NOT NULL GROUP BY 1 ORDER BY n DESC, key`, [range.from, range.to]);
  const { bind, params: values } = binder([range.from, range.to]);
  const filters = { q: searchTerm(params.q), result: pick(params.result, FAILURE_RESULTS), error: pick(params.error, asOptions(counts.map((c) => c.key))) };
  const where = [base];
  if (filters.q) where.push(userMatch(bind, filters.q));
  if (filters.result) where.push(`e.status ${filters.result === 'failed' ? '=' : '<>'} 'failed'`);
  if (filters.error) where.push(`e.error = ${bind(filters.error)}`);
  const list = await pagedList(db, {
    select: REQUEST_FIELDS, source: `usage_events e JOIN users u ON u.id = e.user_id WHERE ${where.join(' AND ')}`,
    params: values, columns: { ...REQUEST_COLUMNS, provider: 'e.provider' }, tie: 'e.id DESC', query: params, fallback: '-time',
  });
  return { ...list, filters, counts };
}

export const PAYMENT_STATES = { open: '未处理', done: '已处理' };

export async function listPaymentEvents(db, range, params = {}) {
  const { bind, params: values } = binder([range.from, range.to]);
  const filters = { q: searchTerm(params.q), state: pick(params.state, PAYMENT_STATES) };
  const where = ['received_at >= $1', 'received_at < $2'];
  if (filters.q) where.push(`(event_type LIKE ${bind(likeTerm(filters.q))} OR object_id = ${bind(filters.q)})`);
  if (filters.state) where.push(`processed_at IS ${filters.state === 'done' ? 'NOT ' : ''}NULL`);
  const list = await pagedList(db, {
    select: 'event_type, object_id, received_at, processed_at, error', source: `payment_events WHERE ${where.join(' AND ')}`,
    params: values, query: params, tie: 'id', fallback: '-time',
    columns: { time: 'received_at', event: 'event_type', object: 'object_id', state: 'processed_at' },
  });
  return { ...list, filters };
}

/* ---------- 订阅与订单 ---------- */

export const SUBSCRIPTION_STATUS = { active: '有效', trialing: '试用中', scheduled_cancel: '到期取消', past_due: '扣款失败', paused: '已暂停', canceled: '已取消', expired: '已过期' };
export const ORDER_STATUS = { paid: '已付款', partially_refunded: '部分退款', refunded: '已退款', disputed: '争议中' };

export async function listSubscriptions(db, range, params = {}, plans = {}) {
  const { bind, params: values } = binder([range.from, range.to]);
  const filters = { q: searchTerm(params.q), status: pick(params.status, SUBSCRIPTION_STATUS), plan: pick(params.plan, plans) };
  const where = ['s.created_at >= $1', 's.created_at < $2'];
  if (filters.q) where.push(`(${userMatch(bind, filters.q)} OR s.provider_subscription_id = ${bind(filters.q)})`);
  if (filters.status) where.push(`s.status = ${bind(filters.status)}`);
  if (filters.plan) where.push(`s.plan = ${bind(filters.plan)}`);
  const list = await pagedList(db, {
    select: 's.*, u.username', source: `subscriptions s LEFT JOIN users u ON u.id = s.user_id WHERE ${where.join(' AND ')}`,
    params: values, query: params, tie: 's.id', fallback: '-updated',
    columns: { user: 'u.username', plan: 's.plan', status: 's.status', created: 's.created_at', end: 's.current_period_end', provider: 's.provider_subscription_id', updated: 's.updated_at' },
  });
  return { ...list, filters };
}

export async function listOrders(db, range, params = {}, plans = {}) {
  const { bind, params: values } = binder([range.from, range.to]);
  const filters = { q: searchTerm(params.q), status: pick(params.status, ORDER_STATUS), plan: pick(params.plan, plans) };
  const where = ['o.created_at >= $1', 'o.created_at < $2'];
  if (filters.q) where.push(`(${userMatch(bind, filters.q)} OR o.provider_order_id = ${bind(filters.q)})`);
  if (filters.status) where.push(`o.status = ${bind(filters.status)}`);
  if (filters.plan) where.push(`o.plan = ${bind(filters.plan)}`);
  const list = await pagedList(db, {
    select: 'o.*, u.username', source: `orders o LEFT JOIN users u ON u.id = o.user_id WHERE ${where.join(' AND ')}`,
    params: values, query: params, tie: 'o.id', fallback: '-time',
    columns: { time: 'o.created_at', user: 'u.username', plan: 'o.plan', amount: 'o.amount', refunded: 'o.refunded_amount', status: 'o.status', provider: 'o.provider_order_id' },
  });
  return { ...list, filters };
}

/* ---------- 操作审计 ---------- */

export async function listAudit(db, range, params = {}) {
  const { rows: actions } = await db.query('SELECT DISTINCT action FROM admin_audit ORDER BY 1');
  const { bind, params: values } = binder([range.from, range.to]);
  const options = asOptions(actions.map((a) => a.action));
  const filters = { q: searchTerm(params.q), action: pick(params.action, options) };
  const where = ['a.created_at >= $1', 'a.created_at < $2'];
  if (filters.action) where.push(`a.action = ${bind(filters.action)}`);
  if (filters.q) {
    const like = bind(likeTerm(filters.q));
    where.push(`(a.target_id = ${bind(filters.q)} OR a.reason ILIKE ${like} OR u.email LIKE ${like} OR t.email LIKE ${like} OR t.username LIKE ${like})`);
  }
  const list = await pagedList(db, {
    // 对象在库里还存在时带上名称，页面不必显示内部 ID；target_id 是文本，按文本比较。
    select: `a.*, u.email AS admin_email, COALESCE(t.email, t.username) AS user_name,
      x.category AS expense_category, x.amount_cents AS expense_cents, x.note AS expense_note, r.title AS radar_title`,
    source: `admin_audit a LEFT JOIN users u ON u.id = a.admin_id
      LEFT JOIN users t ON a.target_type = 'user' AND t.id::text = a.target_id
      LEFT JOIN expenses x ON a.target_type = 'expense' AND x.id::text = a.target_id
      LEFT JOIN radar_items r ON a.target_type = 'radar_item' AND r.id::text = a.target_id
      WHERE ${where.join(' AND ')}`,
    params: values, query: params, tie: 'a.id', fallback: '-time',
    columns: { time: 'a.created_at', admin: 'u.email', action: 'a.action', target: "a.target_type || ' ' || COALESCE(t.email, t.username, x.category, r.title, a.target_id, '')", reason: 'a.reason' },
  });
  return { ...list, filters, options };
}
