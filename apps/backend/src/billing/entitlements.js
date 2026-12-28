/**
 * 订阅权益：以已验签的支付回调写入的订阅状态与订单为准，客户端显示的内容不作为依据。
 * 订阅用户托管翻译不扣点（界面显示「无限使用」），用量照常记录；管理员可设隐藏的每月字数上限。
 *
 * 一次性月付 / 年付（month_pass / year_pass）不自动续订，权益与订阅相同。付款记在 orders，不另建表：
 * 已付款（含部分退款）的这类订单按付款时间先后接续，每笔从「付款时」与「前一笔到期时」较晚的那个起算
 * 30 / 365 天；全额退款或进入争议的订单不计，后面的自动往前接上。
 */
import { creditSummary } from '../credits/ledger.js';
import { creditView } from '../credits/units.js';

// 可以使用的订阅状态。scheduled_cancel 在本期结束前仍有效；past_due 在扣款重试期间、本期结束前保留权益。
export const ENTITLED = ['active', 'trialing', 'paid', 'scheduled_cancel', 'past_due'];

export const PASS_DAYS = { month_pass: 30, year_pass: 365 };
export const PASS_PLANS = Object.keys(PASS_DAYS);
const DAY_MS = 86400_000;

/** 计入权益的一次性订单：已付款或部分退款。 */
const PASS_PAID = `plan = ANY($1) AND status IN ('paid', 'partially_refunded')`;

/** 一位用户的一次性订单（按付款时间排好）接续后的到期时间（毫秒）。 */
const passEnd = (rows) => rows.reduce((end, row) => Math.max(end, row.created_at.getTime()) + PASS_DAYS[row.plan] * DAY_MS, 0);

/** 一次性方案的到期时间：按付款先后接续计算。没有仍有效的方案则 null。plan 为最近购买的那种。 */
export async function activePass(db, userId, now = new Date()) {
  const { rows } = await db.query(
    `SELECT plan, created_at FROM orders WHERE ${PASS_PAID} AND user_id = $2 ORDER BY created_at, id`,
    [PASS_PLANS, userId],
  );
  const end = passEnd(rows);
  if (end <= now.getTime()) return null;
  return { plan: rows.at(-1).plan, status: 'active', current_period_end: new Date(end), provider_customer_id: null, one_time: true };
}

/**
 * 运营报表用：一次性方案仍在有效期内、且没有有效自动续订订阅的用户数，按最近购买的方案分（{ month_pass, year_pass }）。
 * 有订阅的用户已按订阅计数，这里排除，避免同一人算两次。
 */
export async function activePassCounts(db, now = new Date()) {
  const { rows } = await db.query(
    `SELECT o.user_id, o.plan, o.created_at FROM orders o
     WHERE ${PASS_PAID} AND o.user_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = o.user_id AND s.status = ANY($2)
                         AND (s.current_period_end IS NULL OR s.current_period_end > now()))
     ORDER BY o.user_id, o.created_at, o.id`,
    [PASS_PLANS, ENTITLED],
  );
  const byUser = new Map();
  for (const row of rows) byUser.set(row.user_id, [...(byUser.get(row.user_id) || []), row]);
  const counts = Object.fromEntries(PASS_PLANS.map((plan) => [plan, 0]));
  for (const list of byUser.values()) if (passEnd(list) > now.getTime()) counts[list.at(-1).plan] += 1;
  return counts;
}

const sqlList = (values) => values.map((value) => `'${value}'`).join(', ');

/**
 * SQL 条件：account（用户 ID 列）现在有有效权益，与 activeSubscription 同一口径，供列表一次判断很多用户。
 * 一次性方案接续后的到期时间等于「每笔付款时间 + 它和之后各笔的天数」中最晚的那个。
 */
export const entitledSql = (account) => `(
  EXISTS (SELECT 1 FROM subscriptions es WHERE es.user_id = ${account} AND es.status IN (${sqlList(ENTITLED)}) AND (es.current_period_end IS NULL OR es.current_period_end > now()))
  OR EXISTS (SELECT 1 FROM (
    SELECT eo.created_at + SUM(CASE eo.plan ${PASS_PLANS.map((plan) => `WHEN '${plan}' THEN ${PASS_DAYS[plan]}`).join(' ')} END) OVER (ORDER BY eo.created_at DESC, eo.id DESC) * interval '1 day' AS ends
    FROM orders eo WHERE eo.user_id = ${account} AND eo.plan IN (${sqlList(PASS_PLANS)}) AND eo.status IN ('paid', 'partially_refunded')
  ) passes WHERE ends > now()))`;

/** SQL 条件：account 买过订阅或一次性方案（不论现在是否有效，不含全额退款与争议的一次性订单）。 */
export const everPaidSql = (account) => `(
  EXISTS (SELECT 1 FROM subscriptions ps WHERE ps.user_id = ${account})
  OR EXISTS (SELECT 1 FROM orders po WHERE po.user_id = ${account} AND po.plan IN (${sqlList(PASS_PLANS)}) AND po.status IN ('paid', 'partially_refunded')))`;

/** 当前有效的权益：自动续订的订阅优先，其次是一次性方案（都没有则 null）。 */
export async function activeSubscription(db, userId) {
  return (await activeRecurring(db, userId)) || activePass(db, userId);
}

/** 当前有效的自动续订订阅（没有则 null）。 */
export async function activeRecurring(db, userId) {
  const { rows: [row] } = await db.query(
    `SELECT plan, status, current_period_end, provider_customer_id
     FROM subscriptions
     WHERE user_id = $1 AND status = ANY($2)
       AND (current_period_end IS NULL OR current_period_end > now())
     ORDER BY current_period_end DESC NULLS FIRST
     LIMIT 1`,
    [userId, ENTITLED],
  );
  return row || null;
}

/** 最近一条订阅记录（含已取消），用户端账单页显示和打开 Creem 客户门户用。 */
export async function latestSubscription(db, userId) {
  const { rows: [row] } = await db.query(
    `SELECT plan, status, current_period_end, canceled_at, provider_customer_id, updated_at
     FROM subscriptions WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 1`,
    [userId],
  );
  return row || null;
}

export const subscriptionView = (sub) => (sub
  ? {
    plan: sub.plan,
    status: sub.status,
    unlimited: true,
    renews: !sub.one_time && sub.status !== 'scheduled_cancel',
    oneTime: Boolean(sub.one_time),
    periodEnd: sub.current_period_end,
  }
  : null);

/** 扩展、官网和用户端共用的账户状态：用户类型、点数余额与订阅。 */
export async function accountState(db, user) {
  const [credits, sub] = await Promise.all([
    creditSummary(db, user.id),
    user.kind === 'member' ? activeSubscription(db, user.id) : null,
  ]);
  return {
    kind: user.kind,
    credits: creditView(credits.balance),
    subscription: subscriptionView(sub),
    frozen: Boolean(user.hosted_frozen_at),
  };
}
