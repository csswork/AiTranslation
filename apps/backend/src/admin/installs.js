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

/* ---------- 首页「最近安装」 ---------- */

export const RECENT_INSTALLS = 12;
/** 首页的快捷筛选 → 安装列表的筛选参数；「查看全部」带着同样的参数进入安装页。 */
export const RECENT_FILTERS = {
  all: { label: '全部', params: {} },
  used: { label: '已使用', params: { used: 'yes' } },
  idle: { label: '还没用过', params: { used: 'no' } },
  member: { label: '已注册', params: { status: 'member' } },
  subscribed: { label: '订阅中', params: { status: 'subscribed' } },
  issue: { label: '有异常', params: { issue: 'yes' } },
};

/** 几次安装的使用情况：安装之后的字数、首次与最近使用、最常用的三个功能、主要被拒原因，账户的点数，以及这是同一网络的第几次安装。 */
async function installDetails(db, installs) {
  const { rows } = await db.query(
    `SELECT g.id, us.chars, us.first_used, us.last_used, fe.features, rj.reject_reason, cr.balance_units, cr.credit_units,
       (SELECT COUNT(*) FROM guest_claims n WHERE n.ip_hash = g.ip_hash AND n.created_at <= g.created_at)::int AS network_position
     FROM unnest($1::uuid[], $2::uuid[]) AS t(id, account_id) JOIN guest_claims g ON g.id = t.id
     CROSS JOIN LATERAL (
       SELECT COALESCE(SUM(e.chars), 0)::bigint AS chars, MIN(e.created_at) AS first_used, MAX(e.created_at) AS last_used
       FROM usage_events e WHERE e.user_id = t.account_id AND e.status = 'ok' AND e.created_at >= g.created_at
     ) us
     CROSS JOIN LATERAL (
       SELECT COALESCE(json_agg(f ORDER BY f.n DESC, f.key), '[]') AS features FROM (
         SELECT ${FEATURE} AS key, COUNT(*)::int AS n FROM usage_events e
         WHERE e.user_id = t.account_id AND e.status = 'ok' AND e.created_at >= g.created_at GROUP BY 1 ORDER BY n DESC, key LIMIT 3
       ) f
     ) fe
     CROSS JOIN LATERAL (
       SELECT mode() WITHIN GROUP (ORDER BY r.reason) AS reject_reason FROM usage_rejections r WHERE r.user_id = t.account_id AND r.created_at >= g.created_at
     ) rj
     CROSS JOIN LATERAL (
       SELECT COALESCE(SUM(l.amount_units + COALESCE((SELECT SUM(x.amount_units) FROM credit_ledger x WHERE x.grant_id = l.id), 0)), 0)::text AS balance_units,
              COALESCE(SUM(l.amount_units), 0)::text AS credit_units
       FROM credit_ledger l WHERE l.user_id = t.account_id AND l.grant_id IS NULL AND l.amount_units > 0 AND (l.expires_at IS NULL OR l.expires_at > now())
     ) cr`,
    [installs.map((r) => r.id), installs.map((r) => r.account_id)],
  );
  return new Map(rows.map((r) => [r.id, r]));
}

/**
 * 首页「最近安装」：range 内最近的几次安装（按 show 筛选）与使用情况。
 * days 是列出的每一天的安装次数与已使用人数，stores 与 firstUseSeconds（从安装到首次使用的中位数）覆盖整个 range；
 * 这些汇总都不受 show 影响。
 */
export async function recentInstalls(db, range, show) {
  const filter = pick(show, RECENT_FILTERS) || 'all';
  const list = await listInstalls(db, range, RECENT_FILTERS[filter].params, { perPage: RECENT_INSTALLS });
  const dayOf = new Intl.DateTimeFormat('en-CA', { timeZone: range.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const rows = list.rows.map((r) => ({ ...r, day: dayOf.format(r.created_at) }));
  const used = "EXISTS (SELECT 1 FROM usage_events e WHERE e.user_id = c.account_id AND e.status = 'ok' AND e.created_at >= c.created_at)";
  const claims = `(SELECT g.created_at, g.extension_id, ${ACCOUNT} AS account_id FROM guest_claims g WHERE g.created_at >= $1 AND g.created_at < $2) c`;
  const [details, days, stores, { rows: [firstUse] }] = await Promise.all([
    installDetails(db, rows),
    db.query(
      `SELECT to_char(c.created_at AT TIME ZONE $3, 'YYYY-MM-DD') AS day, COUNT(*)::int AS installs, COUNT(DISTINCT c.account_id) FILTER (WHERE ${used})::int AS used
       FROM ${claims} WHERE to_char(c.created_at AT TIME ZONE $3, 'YYYY-MM-DD') = ANY($4) GROUP BY 1`,
      [range.from, range.to, range.timeZone, [...new Set(rows.map((r) => r.day))]]),
    db.query(`SELECT c.extension_id, COUNT(*)::int AS installs FROM ${claims} GROUP BY 1 ORDER BY installs DESC`, [range.from, range.to]),
    db.query(
      `SELECT (PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM first_used - created_at)))::int AS seconds FROM (
         SELECT c.created_at, (SELECT MIN(e.created_at) FROM usage_events e WHERE e.user_id = c.account_id AND e.status = 'ok' AND e.created_at >= c.created_at) AS first_used
         FROM ${claims}) t WHERE first_used IS NOT NULL`, [range.from, range.to]),
  ]);
  return {
    show: filter, total: list.total, rows: rows.map((r) => ({ ...r, ...details.get(r.id) })),
    days: new Map(days.rows.map((r) => [r.day, r])), stores: stores.rows, firstUseSeconds: firstUse.seconds,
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
