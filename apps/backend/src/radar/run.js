/**
 * 跑一轮推广机会雷达：各数据源取新内容 → 预筛 → 入库去重 → 给未打分的条目打分起草 → 清理过期条目。
 * 单个数据源失败不影响其他数据源；每个数据源与打分各写一条 radar_runs。
 */
import { EXCLUDE, KEYWORDS } from './catalog.js';
import { screen } from './filter.js';
import { hn } from './sources/hn.js';
import { stackexchange } from './sources/stackexchange.js';
import { clip } from './text.js';

export const SOURCES = { hn, stackexchange };
// 只访问这些主机；适配器拼出的地址不在其中就拒绝（防止配置或代码错误把请求发到别处）。
const ALLOWED_HOSTS = new Set(['hn.algolia.com', 'api.stackexchange.com']);
const FIRST_LOOKBACK_SECONDS = 2 * 86_400;
const REQUEST_TIMEOUT_MS = 15_000;
export const MAX_DRAFTS = 40;
const SCORE_WINDOW_DAYS = 3;

export function createFetchJson(fetchImpl = (...args) => fetch(...args)) {
  return async function fetchJson(url) {
    const target = new URL(url);
    if (target.protocol !== 'https:' || !ALLOWED_HOSTS.has(target.host)) throw new Error(`不允许的地址：${target.host}`);
    let lastError;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const res = await fetchImpl(target, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        if (!res.ok) throw new Error(`${target.host} HTTP ${res.status}`);
        return await res.json();
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError;
  };
}

async function lastCursor(pool, source) {
  const { rows: [row] } = await pool.query(
    `SELECT cursor FROM radar_runs WHERE source = $1 AND error IS NULL AND finished_at IS NOT NULL AND cursor IS NOT NULL
     ORDER BY started_at DESC LIMIT 1`,
    [source],
  );
  return row ? Number(row.cursor) : null;
}

async function collect(pool, adapter, { fetchJson, now, options, fullText }) {
  const { rows: [run] } = await pool.query('INSERT INTO radar_runs (source) VALUES ($1) RETURNING id', [adapter.key]);
  const nowSeconds = Math.floor(now / 1000);
  const since = (await lastCursor(pool, adapter.key)) ?? nowSeconds - FIRST_LOOKBACK_SECONDS;
  const keywords = KEYWORDS.filter(([, , lang]) => adapter.langs.includes(lang));
  try {
    const { items, cursor, note } = await adapter.fetch({ keywords, since, fetchJson, ...options[adapter.key] });
    let kept = 0;
    const seen = new Set();
    for (const item of items) {
      if (seen.has(item.externalId)) continue;
      seen.add(item.externalId);
      const verdict = screen(item, { keywords, exclude: EXCLUDE, now });
      if (verdict.skip) continue;
      const { rows: inserted } = await pool.query(
        `INSERT INTO radar_items (source, external_id, url, title, excerpt, lang, topic, posted_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (source, external_id) DO NOTHING RETURNING id`,
        [item.source, item.externalId, item.url, item.title ? clip(item.title, 300) : null, clip(item.text || '', 500),
          verdict.lang, verdict.topic, item.postedAt],
      );
      // 库里只存 500 字摘要；本轮新入库的条目打分时用更长的正文。
      if (inserted[0]) fullText.set(inserted[0].id, clip(item.text || '', 1500));
      kept += inserted.length;
    }
    await pool.query(
      'UPDATE radar_runs SET cursor = $2, fetched = $3, kept = $4, error = $5, finished_at = now() WHERE id = $1',
      [run.id, cursor, seen.size, kept, null],
    );
    return { source: adapter.key, fetched: seen.size, kept, note };
  } catch (error) {
    await pool.query('UPDATE radar_runs SET error = $2, finished_at = now() WHERE id = $1', [run.id, clip(error.message, 300)]);
    return { source: adapter.key, error: error.message };
  }
}

/** 给最近几天入库、还没打分的条目打分；超出本轮上限的留到下一轮。 */
async function scorePending(pool, score, { maxDrafts, fullText }) {
  const { rows: [run] } = await pool.query(`INSERT INTO radar_runs (source) VALUES ('model') RETURNING id`);
  const { rows } = await pool.query(
    `SELECT id, source, title, excerpt, lang, topic FROM radar_items
     WHERE scored_at IS NULL AND status = 'new' AND created_at > now() - make_interval(days => $1)
     ORDER BY posted_at DESC NULLS LAST LIMIT $2`,
    [SCORE_WINDOW_DAYS, maxDrafts],
  );
  let drafted = 0;
  let tokensIn = 0;
  let tokensOut = 0;
  const errors = [];
  for (const row of rows) {
    try {
      const r = await score({ ...row, text: fullText.get(row.id) ?? row.excerpt });
      tokensIn += r.usage.inputTokens;
      tokensOut += r.usage.outputTokens;
      if (r.draft) drafted += 1;
      await pool.query(
        `UPDATE radar_items SET relevance = $2, intent = $3, mention_ok = $4, angle = $5, draft = $6, scored_at = now() WHERE id = $1`,
        [row.id, r.relevance, r.intent, r.mentionOk, r.angle, r.draft],
      );
    } catch (error) {
      errors.push(error.code || error.message);
    }
  }
  const error = errors.length ? `${errors.length} 条打分失败：${[...new Set(errors)].join('、')}` : null;
  await pool.query(
    'UPDATE radar_runs SET fetched = $2, kept = $3, drafted = $4, tokens_in = $5, tokens_out = $6, error = $7, finished_at = now() WHERE id = $1',
    [run.id, rows.length, rows.length - errors.length, drafted, tokensIn, tokensOut, error],
  );
  return { scored: rows.length - errors.length, drafted, tokensIn, tokensOut, error };
}

/** 未处理与忽略的条目 30 天后删除，已回复的 180 天后删除；运行记录留 90 天。 */
export async function cleanup(pool) {
  const items = await pool.query(
    `DELETE FROM radar_items WHERE (status <> 'replied' AND created_at < now() - interval '30 days')
       OR (status = 'replied' AND created_at < now() - interval '180 days')`,
  );
  const runs = await pool.query(`DELETE FROM radar_runs WHERE started_at < now() - interval '90 days'`);
  return { items: items.rowCount, runs: runs.rowCount };
}

export async function runRadar(pool, {
  score = null,
  sources = Object.keys(SOURCES),
  fetchJson = createFetchJson(),
  now = Date.now(),
  maxDrafts = MAX_DRAFTS,
  options = {},
} = {}) {
  const collected = [];
  const fullText = new Map();
  for (const key of sources) {
    const adapter = SOURCES[key];
    if (!adapter) throw new Error(`未知的数据源：${key}`);
    collected.push(await collect(pool, adapter, { fetchJson, now, options, fullText }));
  }
  const scoring = score ? await scorePending(pool, score, { maxDrafts, fullText }) : null;
  const removed = await cleanup(pool);
  return { collected, scoring, removed };
}
