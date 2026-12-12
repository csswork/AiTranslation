/**
 * V2EX：没有搜索接口，拉取几个节点的最新主题，再由预筛按关键词过滤。
 *
 * - 配了个人访问令牌（RADAR_V2EX_TOKEN）时用 API 2.0 `/api/v2/nodes/:node/topics` 分页，每节点最多 3 页、
 *   翻到比上次更早的主题就停；限额 600 次/小时。令牌最长 180 天，快过期时在运行记录里给出提醒。
 * - 没配令牌时退回公开的 v1 `/api/topics/show.json`，每个节点只能拿到最新 10 条（热门节点约 6 小时的量）。
 * https://www.v2ex.com/help/api
 */
import { htmlToText } from '../text.js';

const BASE = 'https://www.v2ex.com';
export const NODE = /^[a-z0-9-]{1,40}$/;
const MAX_PAGES = 3;
const EXPIRY_WARN_DAYS = 14;

export const v2ex = {
  key: 'v2ex',
  label: 'V2EX',
  langs: ['zh'],

  async fetch({ since, fetchJson, nodes = [], token = '', now = Date.now() }) {
    const items = [];
    let latest = since;
    const headers = token ? { authorization: `Bearer ${token}` } : {};
    for (const node of nodes) {
      if (!NODE.test(node)) continue;
      const pages = token ? MAX_PAGES : 1;
      for (let p = 1; p <= pages; p += 1) {
        const topics = token
          ? unwrap(await fetchJson(`${BASE}/api/v2/nodes/${node}/topics?p=${p}`, { headers }))
          : await fetchJson(`${BASE}/api/topics/show.json?node_name=${node}`);
        if (!Array.isArray(topics) || !topics.length) break;
        for (const t of topics) {
          const item = normalize(t);
          if (!item || (t.created || 0) <= since) continue;
          items.push(item);
          latest = Math.max(latest, t.created);
        }
        if (Math.min(...topics.map((t) => t.created || 0)) <= since) break;
      }
    }
    const result = { items, cursor: String(latest) };
    if (!token) return { ...result, note: '未配置 RADAR_V2EX_TOKEN：每个节点只取最新 10 条' };
    const expiry = await tokenExpiry(fetchJson, headers).catch(() => null);
    if (!expiry) return result;
    const days = Math.floor((expiry - now) / 86_400_000);
    return {
      ...result,
      note: `令牌 ${days} 天后过期`,
      warning: days <= EXPIRY_WARN_DAYS ? `V2EX 令牌 ${Math.max(days, 0)} 天后过期，请在 V2EX 设置里新建令牌并更新 RADAR_V2EX_TOKEN。` : null,
    };
  },
};

function unwrap(data) {
  if (data && data.success === false) throw new Error(`V2EX：${String(data.message || '请求失败').slice(0, 100)}`);
  return data?.result;
}

/** 令牌信息：created（秒）+ expiration（秒数）。字段不全时返回 null。 */
async function tokenExpiry(fetchJson, headers) {
  const info = unwrap(await fetchJson(`${BASE}/api/v2/token`, { headers }));
  const created = Number(info?.created);
  const ttl = Number(info?.expiration);
  return created > 0 && ttl > 0 ? (created + ttl) * 1000 : null;
}

export function normalize(t) {
  const id = String(t?.id || '');
  if (!/^\d{1,12}$/.test(id)) return null;
  return {
    source: 'v2ex',
    externalId: id,
    url: `${BASE}/t/${id}`,
    title: htmlToText(t.title),
    text: htmlToText(t.content || t.content_rendered || ''),
    postedAt: t.created ? new Date(t.created * 1000) : null,
    open: !t.deleted,
  };
}
