/**
 * 管理端的扩展安装记录（访客领取记录）：全部安装的列表，以及用户详情里的安装历史。
 */
import { EXTENSION_STORES } from '../auth/extension.js';
import { ENTITLED } from '../billing/entitlements.js';
import { binder, likeTerm, pagedList, pick, searchTerm } from './listing.js';

export const INSTALL_FILTERS = {
  status: { guest: '访客', member: '已注册', subscribed: '订阅中', removed: '已移除' },
  used: { yes: '已开始使用', no: '还没用过' },
};
const STORE_IDS = Object.fromEntries(Object.entries(EXTENSION_STORES).map(([id, name]) => [name.toLowerCase(), id]));
export const STORE_OPTIONS = Object.fromEntries(Object.values(EXTENSION_STORES).map((name) => [name.toLowerCase(), name]));

/**
 * range 内的每次安装：现在对应的账户与状态、安装时与现在的扩展版本，以及安装之后用了多少次托管翻译。
 * 访客合并后 user_id 置空，取合并进的账户；重装接回或浏览器已注册时取关联的账户。
 */
export async function listInstalls(db, range, params = {}, { perPage } = {}) {
  const { rows: countries } = await db.query('SELECT DISTINCT country FROM guest_claims WHERE country IS NOT NULL ORDER BY 1');
  const { bind, params: values } = binder([range.from, range.to, ENTITLED]);
  const filters = {
    q: searchTerm(params.q).toLowerCase(), browser: pick(params.browser, STORE_OPTIONS), status: pick(params.status, INSTALL_FILTERS.status),
    used: pick(params.used, INSTALL_FILTERS.used), country: countries.some((c) => c.country === params.country) ? params.country : '',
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
  const list = await pagedList(db, {
    source: `(
      SELECT c.*, u.username, u.email, u.kind,
        EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = u.id AND s.status = ANY($3) AND (s.current_period_end IS NULL OR s.current_period_end > now())) AS subscribed,
        (SELECT e.version FROM user_extensions e WHERE e.user_id = u.id AND e.extension_id = c.extension_id) AS current_version,
        (SELECT COUNT(*) FROM usage_events ev WHERE ev.user_id = u.id AND ev.status = 'ok' AND ev.created_at >= c.created_at)::int AS requests
      FROM (
        SELECT g.id, g.created_at, g.country, g.ui_lang, g.extension_id, g.ext_version, g.outcome,
          COALESCE(g.merged_user_id, CASE WHEN g.outcome IN ('reinstall', 'claimed_member') THEN g.linked_user_id END, g.user_id) AS account_id
        FROM guest_claims g WHERE g.created_at >= $1 AND g.created_at < $2
      ) c LEFT JOIN users u ON u.id = c.account_id
    ) t${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`,
    params: values, query: params, tie: 'created_at DESC, id', fallback: '-time', perPage,
    columns: {
      time: 'created_at', user: 'username', status: "CASE WHEN subscribed THEN 'subscribed' ELSE kind END", browser: 'extension_id',
      version: "string_to_array(COALESCE(ext_version, current_version), '.')::int[]", country: 'country', lang: 'ui_lang', outcome: 'outcome', requests: 'requests',
    },
  });
  return { ...list, filters, countries: countries.map((c) => c.country) };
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
