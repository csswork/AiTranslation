/** 管理端「推广机会」页的查询与状态修改。 */
import { MIN_RELEVANCE } from './score.js';
import { SOURCES } from './run.js';

export const STATUSES = { new: '待处理', replied: '已回复', ignored: '已忽略' };
export const RADAR_SORTS = { relevance: '相关度最高', posted: '最新发布', created: '最近抓取' };
export const RADAR_PAGE_SIZE = 50;

export function readRadarFilters(query) {
  return {
    status: Object.hasOwn(STATUSES, query.status) ? query.status : 'new',
    source: Object.hasOwn(SOURCES, query.source) ? query.source : '',
    low: query.low === '1',
    sort: Object.hasOwn(RADAR_SORTS, query.sort) ? query.sort : 'relevance',
  };
}

export async function listRadarItems(pool, { status, source, low, sort = 'relevance' }) {
  const order = { relevance: 'relevance DESC NULLS LAST, posted_at DESC NULLS LAST', posted: 'posted_at DESC NULLS LAST', created: 'created_at DESC' }[sort];
  const { rows } = await pool.query(
    `SELECT id, source, url, title, excerpt, lang, topic, posted_at, relevance, intent, mention_ok, angle, draft,
            scored_at, status, sent_text, acted_at, created_at
     FROM radar_items
     WHERE status = $1 AND ($2 = '' OR source = $2)
       AND ($3 OR (scored_at IS NOT NULL AND relevance >= $4))
     ORDER BY ${order}, id
     LIMIT $5`,
    [status, source, low, MIN_RELEVANCE, RADAR_PAGE_SIZE],
  );
  return rows;
}

export async function radarCounts(pool) {
  const { rows } = await pool.query(
    `SELECT status, COUNT(*)::int AS n,
            COUNT(*) FILTER (WHERE scored_at IS NOT NULL AND relevance >= $1)::int AS relevant
     FROM radar_items GROUP BY status`,
    [MIN_RELEVANCE],
  );
  return Object.fromEntries(rows.map((r) => [r.status, r]));
}

export async function recentRadarRuns(pool, limit = 20) {
  const { rows } = await pool.query('SELECT * FROM radar_runs ORDER BY started_at DESC LIMIT $1', [limit]);
  return rows;
}

/** 改状态；sentText 为实际发出的文字（可选，用来对比草稿改进提示词）。返回修改前的状态，找不到返回 null。 */
export async function setRadarStatus(pool, id, status, sentText = '') {
  if (!Object.hasOwn(STATUSES, status)) throw new Error('无效状态');
  const { rows: [row] } = await pool.query(
    `UPDATE radar_items r SET status = $2,
            sent_text = CASE WHEN $2 = 'replied' THEN NULLIF($3, '') ELSE NULL END,
            acted_at = CASE WHEN $2 = 'new' THEN NULL ELSE now() END
     FROM (SELECT id, status FROM radar_items WHERE id = $1) old
     WHERE r.id = old.id RETURNING old.status AS previous`,
    [id, status, String(sentText || '').trim().slice(0, 4000)],
  );
  return row ? row.previous : null;
}
