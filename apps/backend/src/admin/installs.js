/**
 * 管理端的扩展安装记录（访客领取记录）：全部安装的列表，以及用户详情里的安装历史。
 */
import { EXTENSION_STORES } from '../auth/extension.js';
import { entitledSql } from '../billing/entitlements.js';
import { FEATURE } from '../usage/features.js';
import { binder, likeTerm, pagedList, pick, searchTerm } from './listing.js';

export const INSTALL_FILTERS = {
  status: { guest: '访客', member: '已注册', subscribed: '订阅中', removed: '已移除' },
  used: { yes: '已开始使用', no: '还没用过' },
  issue: { yes: '有异常' },
};
const STORE_IDS = Object.fromEntries(Object.entries(EXTENSION_STORES).map(([id, name]) => [name.toLowerCase(), id]));
export const STORE_OPTIONS = Object.fromEntries(Object.values(EXTENSION_STORES).map((name) => [name.toLowerCase(), name]));

/** 一次安装现在对应的账户：访客合并后 user_id 置空，取合并进的账户；重装接回或浏览器已注册时取关联的账户。 */
const ACCOUNT = "COALESCE(g.merged_user_id, CASE WHEN g.outcome IN ('reinstall', 'claimed_member') THEN g.linked_user_id END, g.user_id)";

/**
 * range 内的每次安装：现在对应的账户与状态、安装时与现在的扩展版本，以及安装之后用了多少次、被拒多少次。
 * 「有异常」指没领到点数（同一网络超限、当日总量已满），或安装后有请求被拒。
 */
export async function listInstalls(db, range, params = {}, { perPage } = {}) {
  const { rows: countries } = await db.query('SELECT DISTINCT country FROM guest_claims WHERE country IS NOT NULL ORDER BY 1');
  const { bind, params: values } = binder([range.from, range.to]);
  const filters = {
    q: searchTerm(params.q).toLowerCase(), browser: pick(params.browser, STORE_OPTIONS), status: pick(params.status, INSTALL_FILTERS.status),
    used: pick(params.used, INSTALL_FILTERS.used), issue: pick(params.issue, INSTALL_FILTERS.issue),
    country: countries.some((c) => c.country === params.country) ? params.country : '',
  };
  const where = [];
  if (filters.q) {
    const exact = bind(filters.q);
    where.push(`(email = ${exact} OR username LIKE ${bind(likeTerm(filters.q))} OR account_id::text = ${exact})`);
  }
  if (filters.browser) where.push(`extension_id = ${bind(STORE_IDS[filters.browser])}`);
  if (filters.country) where.push(`country = ${bind(filters.country)}`);
  if (filters.status) where.push({ guest: "kind = 'guest'", member: "kind = 'member'", subscribed: 'subscribed', removed: 'kind IS NULL' }[filters.status]);
  if (filters.used) where.push(`requests ${filters.used === 'yes' ? '>' : '='} 0`);
  if (filters.issue) where.push("(outcome IN ('ip_limited', 'daily_cap') OR rejected > 0)");
  const list = await pagedList(db, {
    source: `(
      SELECT c.*, u.username, u.email, u.kind,
        ${entitledSql('u.id')} AS subscribed,
        (SELECT e.version FROM user_extensions e WHERE e.user_id = u.id AND e.extension_id = c.extension_id) AS current_version,
        (SELECT COUNT(*) FROM usage_events ev WHERE ev.user_id = u.id AND ev.status = 'ok' AND ev.created_at >= c.created_at)::int AS requests,
        (SELECT COUNT(*) FROM usage_rejections rj WHERE rj.user_id = u.id AND rj.created_at >= c.created_at)::int AS rejected
      FROM (
        SELECT g.id, g.created_at, g.country, g.ui_lang, g.extension_id, g.ext_version, g.browser, g.browser_major, g.os, g.outcome, ${ACCOUNT} AS account_id
        FROM guest_claims g WHERE g.created_at >= $1 AND g.created_at < $2
      ) c LEFT JOIN users u ON u.id = c.account_id
    ) t${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`,
    params: values, query: params, tie: 'created_at DESC, id', fallback: '-time', perPage,
    columns: {
      time: 'created_at', user: 'username', status: "CASE WHEN subscribed THEN 'subscribed' ELSE kind END", browser: 'extension_id',
      version: "string_to_array(COALESCE(ext_version, current_version), '.')::int[]", country: 'country', lang: 'ui_lang', outcome: 'outcome', requests: 'requests', rejected: 'rejected',
    },
  });
  return { ...list, filters, countries: countries.map((c) => c.country) };
}

/* ---------- 首页「最近安装」与「最近使用」 ---------- */

/** 首页把所选范围内的记录全部列出；这个上限只防止「全部时间」把页面撑到打不开，超过时页面会写明。 */
export const RECENT_LIMIT = 500;
/** 「最近安装」的快捷筛选 → 安装列表的筛选参数；「在安装页查看」带着同样的参数。 */
export const RECENT_FILTERS = {
  all: { label: '全部', params: {} },
  used: { label: '已使用', params: { used: 'yes' } },
  idle: { label: '还没用过', params: { used: 'no' } },
  member: { label: '已注册', params: { status: 'member' } },
  subscribed: { label: '订阅中', params: { status: 'subscribed' } },
  issue: { label: '有异常', params: { issue: 'yes' } },
};
/** 「最近使用」的快捷筛选 → SQL 条件。 */
export const USED_FILTERS = {
  all: { label: '全部', where: 'TRUE' },
  guest: { label: '访客', where: "kind = 'guest'" },
  member: { label: '已注册', where: "kind = 'member'" },
  subscribed: { label: '订阅中', where: 'subscribed' },
  issue: { label: '有异常', where: 'rejected > 0' },
};

/** 各账户在自己的时段（since 含、until 不含）里的用量、最常用的三个功能与主要被拒原因，以及现在的点数。与 items 同序返回。 */
async function accountDetails(db, items) {
  const { rows } = await db.query(
    `SELECT us.requests, us.chars, us.first_used, us.last_used, fe.features, rj.reject_reason, cr.balance_units, cr.credit_units
     FROM unnest($1::uuid[], $2::timestamptz[], $3::timestamptz[]) WITH ORDINALITY AS t(account_id, since, until, position)
     CROSS JOIN LATERAL (
       SELECT COUNT(*)::int AS requests, COALESCE(SUM(e.chars), 0)::bigint AS chars, MIN(e.created_at) AS first_used, MAX(e.created_at) AS last_used
       FROM usage_events e WHERE e.user_id = t.account_id AND e.status = 'ok' AND e.created_at >= t.since AND e.created_at < t.until
     ) us
     CROSS JOIN LATERAL (
       SELECT COALESCE(json_agg(f ORDER BY f.n DESC, f.key), '[]') AS features FROM (
         SELECT ${FEATURE} AS key, COUNT(*)::int AS n FROM usage_events e
         WHERE e.user_id = t.account_id AND e.status = 'ok' AND e.created_at >= t.since AND e.created_at < t.until GROUP BY 1 ORDER BY n DESC, key LIMIT 3
       ) f
     ) fe
     CROSS JOIN LATERAL (
       SELECT mode() WITHIN GROUP (ORDER BY r.reason) AS reject_reason FROM usage_rejections r
       WHERE r.user_id = t.account_id AND r.created_at >= t.since AND r.created_at < t.until
     ) rj
     CROSS JOIN LATERAL (
       SELECT COALESCE(SUM(l.amount_units + COALESCE((SELECT SUM(x.amount_units) FROM credit_ledger x WHERE x.grant_id = l.id), 0)), 0)::text AS balance_units,
              COALESCE(SUM(l.amount_units), 0)::text AS credit_units
       FROM credit_ledger l WHERE l.user_id = t.account_id AND l.grant_id IS NULL AND l.amount_units > 0 AND (l.expires_at IS NULL OR l.expires_at > now())
     ) cr ORDER BY t.position`,
    [items.map((r) => r.account_id), items.map((r) => r.since), items.map((r) => r.until)],
  );
  return rows;
}
const dayFormat = (timeZone) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
const FAR_FUTURE = new Date('9999-01-01T00:00:00Z');

/**
 * 首页「最近安装」：range 内的全部安装（按 show 筛选），最近的在前，带每次安装之后的使用情况。
 * days 是每一天的安装次数与已使用人数，stores 与 firstUseSeconds（从安装到首次使用的中位数）覆盖整个 range；
 * 这些汇总都不受 show 影响。
 */
export async function recentInstalls(db, range, show) {
  const filter = pick(show, RECENT_FILTERS) || 'all';
  const list = await listInstalls(db, range, RECENT_FILTERS[filter].params, { perPage: RECENT_LIMIT });
  const used = "EXISTS (SELECT 1 FROM usage_events e WHERE e.user_id = c.account_id AND e.status = 'ok' AND e.created_at >= c.created_at)";
  const claims = `(SELECT g.created_at, g.extension_id, ${ACCOUNT} AS account_id FROM guest_claims g WHERE g.created_at >= $1 AND g.created_at < $2) c`;
  const [details, { rows: positions }, days, stores, { rows: [firstUse] }] = await Promise.all([
    accountDetails(db, list.rows.map((r) => ({ account_id: r.account_id, since: r.created_at, until: FAR_FUTURE }))),
    // 同一网络的第几次安装，只有超出领取次数的卡片会用到。
    db.query(`SELECT g.id, (SELECT COUNT(*) FROM guest_claims n WHERE n.ip_hash = g.ip_hash AND n.created_at <= g.created_at)::int AS n
       FROM guest_claims g WHERE g.id = ANY($1::uuid[])`, [list.rows.filter((r) => r.outcome === 'ip_limited').map((r) => r.id)]),
    db.query(
      `SELECT to_char(c.created_at AT TIME ZONE $3, 'YYYY-MM-DD') AS day, COUNT(*)::int AS total, COUNT(DISTINCT c.account_id) FILTER (WHERE ${used})::int AS used
       FROM ${claims} GROUP BY 1`, [range.from, range.to, range.timeZone]),
    db.query(`SELECT c.extension_id, COUNT(*)::int AS installs FROM ${claims} GROUP BY 1 ORDER BY installs DESC`, [range.from, range.to]),
    db.query(
      `SELECT (PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM first_used - created_at)))::int AS seconds FROM (
         SELECT c.created_at, (SELECT MIN(e.created_at) FROM usage_events e WHERE e.user_id = c.account_id AND e.status = 'ok' AND e.created_at >= c.created_at) AS first_used
         FROM ${claims}) t WHERE first_used IS NOT NULL`, [range.from, range.to]),
  ]);
  const day = dayFormat(range.timeZone);
  const position = new Map(positions.map((r) => [r.id, r.n]));
  return {
    view: 'installs', show: filter, total: list.total,
    rows: list.rows.map((r, i) => ({ ...r, ...details[i], network_position: position.get(r.id), day: day.format(r.created_at) })),
    days: new Map(days.rows.map((r) => [r.day, r])), stores: stores.rows, firstUseSeconds: firstUse.seconds,
  };
}

/**
 * 首页「最近使用」：range 内用过托管翻译的全部账户，按最近一次使用排列；用量只算 range 内的。
 * 客户端、国家与扩展版本取最近一次请求的，安装信息取这个账户最近的一次安装（只在网页注册的没有）。
 * totals 与 days 不受 show 影响；人数与「活跃用户」指标同一口径。
 */
export async function recentUsers(db, range, show) {
  const filter = pick(show, USED_FILTERS) || 'all';
  const params = [range.from, range.to];
  const source = `(
    SELECT a.*, u.username, u.email, u.kind, ${entitledSql('u.id')} AS subscribed,
      (SELECT COUNT(*) FROM usage_rejections rj WHERE rj.user_id = u.id AND rj.created_at >= $1 AND rj.created_at < $2)::int AS rejected
    FROM (
      SELECT user_id AS account_id, COUNT(*)::int AS requests, SUM(chars)::bigint AS chars, MAX(created_at) AS last_used
      FROM usage_events WHERE status = 'ok' AND created_at >= $1 AND created_at < $2 GROUP BY 1
    ) a JOIN users u ON u.id = a.account_id
  ) t`;
  const [{ rows: [totals] }, days, { rows }, { rows: [{ total }] }] = await Promise.all([
    db.query(`SELECT COUNT(*)::int AS users, COALESCE(SUM(requests), 0)::int AS requests, COALESCE(SUM(chars), 0)::bigint AS chars,
        COUNT(*) FILTER (WHERE kind = 'member')::int AS members, COUNT(*) FILTER (WHERE subscribed)::int AS subscribed FROM ${source}`, params),
    db.query(`SELECT to_char(last_used AT TIME ZONE $3, 'YYYY-MM-DD') AS day, COUNT(*)::int AS total FROM ${source} GROUP BY 1`, [...params, range.timeZone]),
    db.query(
      `SELECT t.account_id, t.username, t.email, t.kind, t.subscribed, t.rejected, ev.browser, ev.browser_major, ev.os, ev.ext_version,
         COALESCE(ev.country, g.country) AS country, g.ui_lang, g.outcome, g.created_at, COALESCE(x.extension_id, g.extension_id) AS extension_id, x.version AS current_version
       FROM (SELECT * FROM ${source} WHERE ${USED_FILTERS[filter].where} ORDER BY last_used DESC, account_id LIMIT ${RECENT_LIMIT}) t
       LEFT JOIN LATERAL (SELECT e.browser, e.browser_major, e.os, e.country, e.ext_version FROM usage_events e
         WHERE e.user_id = t.account_id AND e.status = 'ok' AND e.created_at >= $1 AND e.created_at < $2 ORDER BY e.created_at DESC LIMIT 1) ev ON true
       LEFT JOIN LATERAL (SELECT c.* FROM guest_claims c WHERE c.guest_id = t.account_id OR c.merged_user_id = t.account_id OR c.linked_user_id = t.account_id
         ORDER BY c.created_at DESC LIMIT 1) g ON true
       LEFT JOIN LATERAL (SELECT n.extension_id, n.version FROM user_extensions n WHERE n.user_id = t.account_id ORDER BY n.last_seen_at DESC NULLS LAST LIMIT 1) x ON true
       ORDER BY t.last_used DESC, t.account_id`, params),
    db.query(`SELECT COUNT(*)::int AS total FROM ${source} WHERE ${USED_FILTERS[filter].where}`, params),
  ]);
  const details = await accountDetails(db, rows.map((r) => ({ account_id: r.account_id, since: range.from, until: range.to })));
  const day = dayFormat(range.timeZone);
  return {
    view: 'used', show: filter, total, totals,
    rows: rows.map((r, i) => ({ ...r, ...details[i], day: day.format(details[i].last_used) })),
    days: new Map(days.rows.map((r) => [r.day, r])),
  };
}

/**
 * 用户详情里的安装历史：与这个用户有关的每次扩展安装。
 *
 * 一条记录与用户的关系（relation）：
 * - own：这个访客自己的安装；
 * - merged：访客合并进了这个正式账户（转入额度 transferred_units；转入规则见 credits/ledger.js）；
 * - linked：欢迎页识别出同一浏览器属于这个账户（已注册浏览器的新访客点数作废，或重装后接回这个访客）；
 * - via_merged：重装后接回的旧访客后来合并进了这个账户。
 * 访客合并或删除后 user_id 会被置空，所以按 guest_id 关联（迁移 010 之前合并的旧记录可能缺少这些字段）。
 */

export async function installHistory(db, userId, { limit = 100 } = {}) {
  const { rows } = await db.query(
    `WITH merged AS (SELECT guest_id FROM guest_claims WHERE merged_user_id = $1 AND guest_id IS NOT NULL)
     SELECT g.id, g.guest_id, g.outcome, g.granted_units::text, g.transferred_units::text, g.merged_at, g.created_at,
            g.country, g.ui_lang, g.extension_id, g.ext_version, g.browser, g.browser_major, g.os,
            left(g.ip_hash, 8) AS network, g.user_id IS NOT NULL AS guest_alive,
            g.merged_user_id, mu.username AS merged_username, g.linked_user_id, lu.username AS linked_username,
            CASE
              WHEN g.merged_user_id = $1 THEN 'merged'
              WHEN g.guest_id = $1 THEN 'own'
              WHEN g.linked_user_id = $1 THEN 'linked'
              ELSE 'via_merged'
            END AS relation
     FROM guest_claims g
     LEFT JOIN users mu ON mu.id = g.merged_user_id
     LEFT JOIN users lu ON lu.id = g.linked_user_id
     WHERE g.guest_id = $1 OR g.merged_user_id = $1 OR g.linked_user_id = $1
        OR g.linked_user_id IN (SELECT guest_id FROM merged)
     ORDER BY g.created_at DESC
     LIMIT $2`,
    [userId, limit],
  );
  const merged = rows.filter((r) => r.relation === 'merged');
  return {
    rows: rows.map((r) => ({
      ...r,
      granted_units: BigInt(r.granted_units),
      transferred_units: r.transferred_units == null ? null : BigInt(r.transferred_units),
    })),
    summary: {
      installs: rows.length,
      merged: merged.length,
      transferredUnits: merged.reduce((sum, r) => sum + BigInt(r.transferred_units || 0), 0n),
      notTransferred: merged.filter((r) => r.transferred_units === '0').length,
    },
  };
}
