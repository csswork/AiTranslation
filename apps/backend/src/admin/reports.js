/**
 * 运营报表（A2）：概览、安装、API 消耗、地区与语言、性能、经营。每个页面只查自己要显示的数据。
 *
 * 口径：
 * - 时间范围来自 range.js（REPORT_TIMEZONE 的自然日）；指标与上一个等长周期对比，看全部时间时没有对比。
 * - 收入是订单税前金额（未扣 Creem 费用、未计折扣），退款按税前折算；趋势与环比只看 USD，其他币种单列。
 * - 模型成本是按管理员设置的单价估算的值，与服务商账单分开标记；MRR 按价格展示估算。
 * - 有效订阅包括仍在有效期内的一次性月付 / 年付（同时有订阅的只按订阅算一次）；MRR 只算自动续订。
 * - 国家只有两位代码（反向代理地理请求头或账单国家），语言是语言代码；不涉及原文译文。
 */

import { activePassCounts, ENTITLED } from '../billing/entitlements.js';
import { financeReport } from './finance.js';
import { likeTerm, pagedList, searchTerm } from './listing.js';

const IN_RANGE = 'created_at >= $1 AND created_at < $2';
/** 图表分组的起始日期：$3 是 day / week / month，$4 是时区，与 range.buckets 的 key 对应。 */
const BUCKET = (column = 'created_at') => `to_char(date_trunc($3, ${column} AT TIME ZONE $4), 'YYYY-MM-DD')`;
const bounds = (range) => [range.from, range.to];
const grouped = (range) => [range.from, range.to, range.unit, range.timeZone];
const query = async (db, sql, params = []) => (await db.query(sql, params)).rows;
/** PostgreSQL 的 bigint 以字符串返回；除名称类字段外转成 Number。 */
const numbers = (row, keep = []) => Object.fromEntries(Object.entries(row)
  .map(([k, v]) => [k, typeof v === 'string' && /^\d+$/.test(v) && !keep.includes(k) ? Number(v) : v]));

/** 一段时间的核心指标；本期与上期各算一次。 */
async function periodTotals(db, { from, to }) {
  const [row] = await query(db,
    `SELECT
       (SELECT COUNT(*) FROM guest_claims WHERE ${IN_RANGE})::int AS installs,
       (SELECT COUNT(*) FROM users WHERE kind = 'member' AND ${IN_RANGE})::int AS members,
       (SELECT COUNT(DISTINCT user_id) FROM usage_events WHERE status = 'ok' AND ${IN_RANGE})::int AS active_users,
       (SELECT COUNT(*) FROM usage_events WHERE ${IN_RANGE})::int AS requests,
       (SELECT COUNT(*) FROM usage_events WHERE status = 'failed' AND ${IN_RANGE})::int AS failed,
       (SELECT COALESCE(SUM(chars), 0) FROM usage_events WHERE status = 'ok' AND ${IN_RANGE})::bigint AS chars,
       (SELECT COALESCE(SUM(cost_micros), 0) FROM usage_events WHERE ${IN_RANGE})::bigint AS cost_micros,
       (SELECT COALESCE(SUM(input_tokens), 0) FROM usage_events WHERE ${IN_RANGE})::bigint AS input_tokens,
       (SELECT COALESCE(SUM(output_tokens), 0) FROM usage_events WHERE ${IN_RANGE})::bigint AS output_tokens,
       (SELECT COUNT(*) FROM usage_rejections WHERE ${IN_RANGE})::int AS rejected,
       (SELECT COALESCE(SUM(amount - refunded_amount), 0) FROM orders WHERE currency = 'USD' AND ${IN_RANGE})::bigint AS revenue_usd`,
    [from, to]);
  return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, Number(v)]));
}

/** 按图表分组的趋势；每张表只扫描一次，没有记录的分组补 0。 */
async function series(db, range) {
  const parts = await Promise.all([
    query(db, `SELECT ${BUCKET()} AS key, COUNT(*)::int AS installs FROM guest_claims WHERE ${IN_RANGE} GROUP BY 1`, grouped(range)),
    query(db, `SELECT ${BUCKET()} AS key, COUNT(*)::int AS members FROM users WHERE kind = 'member' AND ${IN_RANGE} GROUP BY 1`, grouped(range)),
    query(db, `SELECT ${BUCKET()} AS key, COUNT(*)::int AS subs FROM subscriptions WHERE ${IN_RANGE} GROUP BY 1`, grouped(range)),
    query(db, `SELECT ${BUCKET()} AS key, COALESCE(SUM(amount - refunded_amount), 0)::bigint AS revenue_usd
               FROM orders WHERE currency = 'USD' AND ${IN_RANGE} GROUP BY 1`, grouped(range)),
    query(db, `SELECT ${BUCKET()} AS key, COUNT(DISTINCT user_id) FILTER (WHERE status = 'ok')::int AS active_users,
                      COUNT(*)::int AS requests, COUNT(*) FILTER (WHERE status = 'failed')::int AS failed,
                      COALESCE(SUM(cost_micros), 0)::bigint AS cost_micros,
                      COALESCE(SUM(input_tokens - COALESCE(cached_tokens, 0)), 0)::bigint AS input_tokens,
                      COALESCE(SUM(cached_tokens), 0)::bigint AS cached_tokens, COALESCE(SUM(output_tokens), 0)::bigint AS output_tokens
               FROM usage_events WHERE ${IN_RANGE} GROUP BY 1`, grouped(range)),
  ]);
  const zero = { installs: 0, members: 0, subs: 0, revenue_usd: 0, active_users: 0, requests: 0, failed: 0, cost_micros: 0, input_tokens: 0, cached_tokens: 0, output_tokens: 0 };
  const byKey = new Map(range.buckets.map(({ key }) => [key, { ...zero }]));
  for (const rows of parts) {
    for (const { key, ...values } of rows) {
      if (byKey.has(key)) Object.assign(byKey.get(key), Object.fromEntries(Object.entries(values).map(([k, v]) => [k, Number(v)])));
    }
  }
  return [...byKey].map(([key, values]) => ({ key, ...values }));
}

/** 转化漏斗：这段时间安装的访客里，有多少用过托管翻译、注册、订阅（访客合并后按转成的正式账户算）。 */
async function installFunnel(db, range) {
  const [row] = await query(db,
    `WITH c AS (SELECT COALESCE(merged_user_id, user_id) AS uid, merged_user_id FROM guest_claims WHERE ${IN_RANGE})
     SELECT COUNT(*)::int AS installs,
       COUNT(*) FILTER (WHERE uid IS NOT NULL AND EXISTS (SELECT 1 FROM usage_events e WHERE e.user_id = c.uid AND e.status = 'ok'))::int AS used,
       COUNT(*) FILTER (WHERE merged_user_id IS NOT NULL)::int AS registered,
       COUNT(*) FILTER (WHERE merged_user_id IS NOT NULL AND EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = c.merged_user_id))::int AS subscribed
     FROM c`, bounds(range));
  return row;
}

/** 首页。 */
export async function overviewReport(db, range) {
  const [current, previous, daily, funnel] = await Promise.all([
    periodTotals(db, range), range.previous && periodTotals(db, range.previous), series(db, range), installFunnel(db, range),
  ]);
  return { current, previous, series: daily, funnel };
}

/** 安装页：转化、来源、版本与升级。逐条记录见 installs.js。 */
export async function installReport(db, range) {
  const [funnel, previous, sources, sourceSeries, outcomes, versions, upgrades] = await Promise.all([
    installFunnel(db, range),
    range.previous && installFunnel(db, range.previous),
    // 安装来源：按扩展 ID 区分商店（迁移 012 之前的记录为空，显示为未记录）。
    query(db, `SELECT extension_id AS key, COUNT(*)::int AS installs, COUNT(*) FILTER (WHERE merged_user_id IS NOT NULL)::int AS registered
       FROM guest_claims WHERE ${IN_RANGE} GROUP BY 1 ORDER BY installs DESC`, bounds(range)),
    query(db, `SELECT ${BUCKET()} AS bucket, extension_id AS key, COUNT(*)::int AS installs FROM guest_claims WHERE ${IN_RANGE} GROUP BY 1, 2`, grouped(range)),
    query(db, `SELECT outcome AS key, COUNT(*)::int AS n, COALESCE(SUM(granted_units), 0)::text AS credit_units
       FROM guest_claims WHERE ${IN_RANGE} GROUP BY 1 ORDER BY n DESC`, bounds(range)),
    // 版本首次登记或升级时写入，是否活跃以最后使用时间为准。
    query(db, `SELECT version, extension_id, COUNT(DISTINCT user_id)::int AS users FROM user_extensions
       WHERE version IS NOT NULL AND last_seen_at >= $1 AND last_seen_at < $2
       GROUP BY 1, 2 ORDER BY string_to_array(version, '.')::int[] DESC, users DESC`, bounds(range)),
    query(db, `SELECT to_char(reported_at AT TIME ZONE $3, 'YYYY-MM-DD') AS day, extension_id, from_version, to_version, COUNT(*)::int AS upgrades
       FROM extension_upgrades WHERE reported_at >= $1 AND reported_at < $2
       GROUP BY 1, 2, 3, 4 ORDER BY day DESC, upgrades DESC, extension_id, from_version, to_version`, [...bounds(range), range.timeZone]),
  ]);
  return { funnel, previous, sources, sourceSeries, outcomes, versions, upgrades };
}

/** 当前有效订阅（与时间范围无关）与估算 MRR。 */
async function activeSubscriptions(db, settings) {
  const [recurring, passes] = await Promise.all([
    query(db, `SELECT plan, COUNT(*)::int AS n FROM subscriptions
       WHERE status = ANY($1) AND (current_period_end IS NULL OR current_period_end > now()) GROUP BY plan`, [ENTITLED]),
    activePassCounts(db),
  ]);
  const plans = { ...Object.fromEntries(recurring.map((r) => [r.plan || 'unknown', r.n])), ...passes };
  const recurringCount = recurring.reduce((n, r) => n + r.n, 0);
  const oneTime = Object.values(passes).reduce((n, v) => n + v, 0);
  // MRR（月经常性收入）按价格展示估算：月付按月价，年付折成月均。
  const mrrCents = Math.round(((plans.monthly || 0) * Number(settings.price_monthly || 0) + (plans.yearly || 0) * Number(settings.price_yearly || 0) / 12) * 100);
  return { active: recurringCount + oneTime, recurring: recurringCount, oneTime, plans, mrrCents };
}

/** API 消耗：token、成本、模型路由与被拒原因。每位用户的明细见 apiUsageByUser。 */
export async function apiReport(db, range, settings = {}) {
  const [current, previous, daily, providers, models, audiences, rejections, subs] = await Promise.all([
    periodTotals(db, range),
    range.previous && periodTotals(db, range.previous),
    series(db, range),
    query(db, `SELECT CASE WHEN provider = 'cache' THEN 'cache' WHEN error = 'primary_failed' THEN 'fallback' WHEN status = 'failed' THEN 'failed' ELSE 'primary' END AS key,
              COUNT(*)::int AS requests FROM usage_events WHERE ${IN_RANGE} GROUP BY 1 ORDER BY requests DESC`, bounds(range)),
    query(db, `SELECT provider, model, COUNT(*)::int AS requests, COUNT(*) FILTER (WHERE status = 'failed')::int AS failed,
              COALESCE(SUM(input_tokens), 0)::bigint AS input_tokens, COALESCE(SUM(cached_tokens), 0)::bigint AS cached_tokens,
              COALESCE(SUM(output_tokens), 0)::bigint AS output_tokens, COALESCE(SUM(cost_micros), 0)::bigint AS cost_micros,
              COALESCE(SUM(chars) FILTER (WHERE status = 'ok'), 0)::bigint AS chars, ROUND(AVG(latency_ms))::int AS latency
       FROM usage_events WHERE provider IS NOT NULL AND ${IN_RANGE} GROUP BY provider, model ORDER BY cost_micros DESC`, bounds(range)),
    query(db, `SELECT COALESCE(audience, 'member') AS key, COUNT(*)::int AS requests, COUNT(DISTINCT user_id)::int AS users, COALESCE(SUM(cost_micros), 0)::bigint AS cost_micros
       FROM usage_events WHERE ${IN_RANGE} GROUP BY 1 ORDER BY requests DESC`, bounds(range)),
    query(db, `SELECT reason AS key, COUNT(*)::int AS n, COUNT(DISTINCT user_id)::int AS users
       FROM usage_rejections WHERE ${IN_RANGE} GROUP BY 1 ORDER BY n DESC`, bounds(range)),
    activeSubscriptions(db, settings),
  ]);
  // 缓存命中已包含在输入里，只从每日序列汇总一次；没有服务商标记的历史记录也计入。
  const cachedTokens = daily.reduce((n, d) => n + d.cached_tokens, 0);
  const subscriberCost = Number(audiences.find((a) => a.key === 'subscriber')?.cost_micros || 0);
  return {
    current: { ...current, cached_tokens: cachedTokens }, previous, series: daily, providers, rejections, subs,
    models: models.map((m) => numbers(m, ['provider', 'model'])),
    audiences: audiences.map((a) => numbers(a, ['key'])),
    // 分母含一次性方案：用一次性方案的人用量也记为订阅用户。
    costPerSubscriberMicros: subs.active && subscriberCost ? Math.round(subscriberCost / subs.active) : null,
  };
}

/** 地区与语言、浏览器与系统。 */
export async function audienceReport(db, range) {
  const [installs, usage, revenue, targetLangs, sourceLangs, uiLangs, clients] = await Promise.all([
    query(db, `SELECT country AS key, COUNT(*)::int AS installs, COUNT(*) FILTER (WHERE merged_user_id IS NOT NULL)::int AS registered
       FROM guest_claims WHERE country IS NOT NULL AND ${IN_RANGE} GROUP BY 1 ORDER BY installs DESC`, bounds(range)),
    query(db, `SELECT country AS key, COUNT(*)::int AS requests, COUNT(DISTINCT user_id)::int AS users
       FROM usage_events WHERE country IS NOT NULL AND ${IN_RANGE} GROUP BY 1 ORDER BY requests DESC`, bounds(range)),
    query(db, `SELECT country AS key, COUNT(*)::int AS orders, COALESCE(SUM(amount - refunded_amount), 0)::bigint AS revenue
       FROM orders WHERE currency = 'USD' AND country IS NOT NULL AND ${IN_RANGE} GROUP BY 1 ORDER BY revenue DESC`, bounds(range)),
    query(db, `SELECT target_lang AS key, COUNT(*)::int AS requests, COUNT(DISTINCT user_id)::int AS users
       FROM usage_events WHERE status = 'ok' AND target_lang IS NOT NULL AND ${IN_RANGE} GROUP BY 1 ORDER BY requests DESC LIMIT 12`, bounds(range)),
    query(db, `SELECT COALESCE(source_lang, 'auto') AS key, COUNT(*)::int AS requests
       FROM usage_events WHERE status = 'ok' AND target_lang IS NOT NULL AND ${IN_RANGE} GROUP BY 1 ORDER BY requests DESC LIMIT 12`, bounds(range)),
    query(db, `SELECT ui_lang AS key, COUNT(*)::int AS installs FROM guest_claims
       WHERE ui_lang IS NOT NULL AND ${IN_RANGE} GROUP BY 1 ORDER BY installs DESC LIMIT 12`, bounds(range)),
    // 只按低基数枚举汇总，旧记录或未带 UA 的请求不显示。
    query(db, `SELECT browser, browser_major, os, COUNT(*)::int AS requests
       FROM usage_events WHERE browser IS NOT NULL AND ${IN_RANGE} GROUP BY 1, 2, 3 ORDER BY requests DESC`, bounds(range)),
  ]);
  return { countries: { installs, usage, revenue }, targetLangs, sourceLangs, uiLangs, clients };
}

export const SPEED_DIMENSIONS = { country: '国家', audience: '人群', surface: '场景', ext_version: '扩展版本' };

/** 性能：使用时段、响应耗时与请求字数分布，以及按一个维度汇总的响应速度。 */
export async function performanceReport(db, range, dimension = 'country') {
  if (!Object.hasOwn(SPEED_DIMENSIONS, dimension)) throw new Error('无效的统计维度');
  const [heat, [latency], [sizes], speed] = await Promise.all([
    // 星期 × 小时的请求分布（ISO 星期：1 = 周一）。
    query(db, `SELECT EXTRACT(ISODOW FROM created_at AT TIME ZONE $3)::int AS dow, EXTRACT(HOUR FROM created_at AT TIME ZONE $3)::int AS hour, COUNT(*)::int AS n
       FROM usage_events WHERE ${IN_RANGE} GROUP BY 1, 2`, [...bounds(range), range.timeZone]),
    query(db, `SELECT
         (PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY latency_ms))::int AS p50,
         (PERCENTILE_CONT(0.9) WITHIN GROUP (ORDER BY latency_ms))::int AS p90,
         (PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY latency_ms))::int AS p95,
         (PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY latency_ms))::int AS p99,
         COUNT(*) FILTER (WHERE latency_ms < 1000)::int AS b1,
         COUNT(*) FILTER (WHERE latency_ms >= 1000 AND latency_ms < 2000)::int AS b2,
         COUNT(*) FILTER (WHERE latency_ms >= 2000 AND latency_ms < 4000)::int AS b3,
         COUNT(*) FILTER (WHERE latency_ms >= 4000 AND latency_ms < 8000)::int AS b4,
         COUNT(*) FILTER (WHERE latency_ms >= 8000)::int AS b5
       FROM usage_events WHERE status = 'ok' AND latency_ms IS NOT NULL AND ${IN_RANGE}`, bounds(range)),
    query(db, `SELECT
         COUNT(*) FILTER (WHERE chars <= 50)::int AS b1,
         COUNT(*) FILTER (WHERE chars > 50 AND chars <= 200)::int AS b2,
         COUNT(*) FILTER (WHERE chars > 200 AND chars <= 500)::int AS b3,
         COUNT(*) FILTER (WHERE chars > 500 AND chars <= 2000)::int AS b4,
         COUNT(*) FILTER (WHERE chars > 2000)::int AS b5
       FROM usage_events WHERE status = 'ok' AND ${IN_RANGE}`, bounds(range)),
    // 文字请求的耗时拆分（见迁移 015）。percentile 忽略空值，所以总耗时、准备、首字只统计迁移之后的请求；
    // 模型耗时（latency_ms）包含更早的数据。
    query(db, `SELECT ${dimension} AS key, COUNT(*)::int AS n,
              COUNT(server_ms)::int AS timed, COUNT(ttft_ms)::int AS streamed,
              (PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY server_ms))::int AS server_p50,
              (PERCENTILE_CONT(0.9) WITHIN GROUP (ORDER BY server_ms))::int AS server_p90,
              (PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY ttft_ms))::int AS ttft_p50,
              (PERCENTILE_CONT(0.9) WITHIN GROUP (ORDER BY ttft_ms))::int AS ttft_p90,
              (PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY precheck_ms))::int AS precheck_p50,
              (PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY latency_ms) FILTER (WHERE provider IS DISTINCT FROM 'cache'))::int AS model_p50,
              (PERCENTILE_CONT(0.9) WITHIN GROUP (ORDER BY latency_ms) FILTER (WHERE provider IS DISTINCT FROM 'cache'))::int AS model_p90,
              COUNT(*) FILTER (WHERE status = 'failed')::int AS failed,
              COUNT(*) FILTER (WHERE error = 'primary_failed')::int AS fallback,
              COUNT(*) FILTER (WHERE provider = 'cache')::int AS cached
       FROM usage_events WHERE kind = 'text' AND ${IN_RANGE} GROUP BY 1 ORDER BY n DESC`, bounds(range)),
  ]);
  return { heat, latency, sizes, speed };
}

/** 经营：收支、利润与订阅。 */
export async function businessReport(db, range, settings = {}) {
  const [finance, subs, currencies, countries] = await Promise.all([
    financeReport(db, { labels: range.labels, prevLabels: range.previous?.labels || [], timeZone: range.timeZone, settings }),
    activeSubscriptions(db, settings),
    query(db, `SELECT currency, COUNT(*)::int AS orders, COALESCE(SUM(amount), 0)::bigint AS gross, COALESCE(SUM(refunded_amount), 0)::bigint AS refunded
       FROM orders WHERE ${IN_RANGE} GROUP BY currency ORDER BY gross DESC`, bounds(range)),
    query(db, `SELECT country AS key, COUNT(*)::int AS orders, COALESCE(SUM(amount - refunded_amount), 0)::bigint AS revenue
       FROM orders WHERE currency = 'USD' AND country IS NOT NULL AND ${IN_RANGE} GROUP BY 1 ORDER BY revenue DESC`, bounds(range)),
  ]);
  return { finance, subs, currencies, countries };
}

/* ---------- 每位用户的 API 用量 ---------- */

const API_USER_COLUMNS = {
  user: 'username', kind: 'audience', requests: 'requests', failed: 'failed', rejected: 'rejected', chars: 'chars',
  tokens: 'input_tokens + output_tokens', credits: 'credit_units', cost: 'cost_micros', last: 'last_used',
};

/** 每位用户的成功、失败、被拒次数，字数、token、扣点、估算成本与最近使用时间；totals 是全部匹配用户的合计。 */
export async function apiUsageByUser(db, range, params = {}) {
  const term = searchTerm(params.q).toLowerCase();
  const source = `(
    SELECT u.id AS user_id, u.username, u.kind, u.email, u.hosted_frozen_at, COALESCE(ev.audience, u.kind) AS audience,
      COALESCE(ev.ok, 0) + COALESCE(ev.failed, 0) AS requests, COALESCE(ev.failed, 0) AS failed, COALESCE(rj.rejected, 0) AS rejected,
      COALESCE(ev.chars, 0) AS chars, COALESCE(ev.input_tokens, 0) AS input_tokens, COALESCE(ev.output_tokens, 0) AS output_tokens,
      COALESCE(ev.cost_micros, 0) AS cost_micros, COALESCE(ev.credit_units, 0) AS credit_units, GREATEST(ev.last_event, rj.last_rejection) AS last_used
    FROM (
      SELECT user_id, COUNT(*) FILTER (WHERE status = 'ok')::int AS ok, COUNT(*) FILTER (WHERE status = 'failed')::int AS failed,
        COALESCE(SUM(chars) FILTER (WHERE status = 'ok'), 0)::bigint AS chars, COALESCE(SUM(input_tokens), 0)::bigint AS input_tokens,
        COALESCE(SUM(output_tokens), 0)::bigint AS output_tokens, COALESCE(SUM(cost_micros), 0)::bigint AS cost_micros,
        COALESCE(SUM(cost_units) FILTER (WHERE status = 'ok'), 0) AS credit_units, MAX(created_at) AS last_event,
        (ARRAY_AGG(audience ORDER BY created_at DESC))[1] AS audience
      FROM usage_events WHERE ${IN_RANGE} GROUP BY user_id
    ) ev FULL OUTER JOIN (
      SELECT user_id, COUNT(*)::int AS rejected, MAX(created_at) AS last_rejection FROM usage_rejections WHERE ${IN_RANGE} GROUP BY user_id
    ) rj ON rj.user_id = ev.user_id
    JOIN users u ON u.id = COALESCE(ev.user_id, rj.user_id)
    WHERE $3 = '' OR u.email = $3 OR u.username LIKE $4 OR u.id::text = $3
  ) t`;
  const values = [...bounds(range), term, likeTerm(term)];
  const [list, [totals]] = await Promise.all([
    pagedList(db, { source, params: values, columns: API_USER_COLUMNS, tie: 'user_id', query: params, fallback: '-cost' }),
    query(db, `SELECT COUNT(*)::int AS users, COALESCE(SUM(requests), 0)::bigint AS requests, COALESCE(SUM(failed), 0)::bigint AS failed, COALESCE(SUM(rejected), 0)::bigint AS rejected,
        COALESCE(SUM(input_tokens), 0)::bigint AS input_tokens, COALESCE(SUM(output_tokens), 0)::bigint AS output_tokens, COALESCE(SUM(cost_micros), 0)::bigint AS cost_micros
      FROM ${source}`, values),
  ]);
  return { ...list, q: term, totals: numbers(totals) };
}

/** 单个用户的 API 消耗：所选范围与全部时间的汇总，以及所选范围内用过的模型。 */
export async function apiUsageForUser(db, userId, range) {
  const summary = async (from, to) => numbers((await query(db,
    `SELECT COUNT(*) FILTER (WHERE status = 'ok')::int AS ok, COUNT(*) FILTER (WHERE status = 'failed')::int AS failed,
            COALESCE(SUM(chars) FILTER (WHERE status = 'ok'), 0)::bigint AS chars,
            COALESCE(SUM(input_tokens), 0)::bigint AS input_tokens, COALESCE(SUM(cached_tokens), 0)::bigint AS cached_tokens,
            COALESCE(SUM(output_tokens), 0)::bigint AS output_tokens, COALESCE(SUM(cost_micros), 0)::bigint AS cost_micros,
            (SELECT COUNT(*) FROM usage_rejections r WHERE r.user_id = $3 AND r.created_at >= $1 AND r.created_at < $2)::int AS rejected,
            MIN(created_at) AS first_used, MAX(created_at) AS last_used
     FROM usage_events WHERE user_id = $3 AND ${IN_RANGE}`, [from, to, userId]))[0]);
  const [current, all, models] = await Promise.all([
    summary(range.from, range.to),
    summary(new Date(0), new Date(Date.now() + 86_400_000)),
    query(db, `SELECT provider, model, COUNT(*)::int AS requests, COALESCE(SUM(input_tokens), 0)::bigint AS input_tokens,
              COALESCE(SUM(output_tokens), 0)::bigint AS output_tokens, COALESCE(SUM(cost_micros), 0)::bigint AS cost_micros
       FROM usage_events WHERE user_id = $3 AND provider IS NOT NULL AND ${IN_RANGE} GROUP BY provider, model ORDER BY requests DESC`, [...bounds(range), userId]),
  ]);
  return { current, all, models: models.map((m) => numbers(m, ['provider', 'model'])) };
}
