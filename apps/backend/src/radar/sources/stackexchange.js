/**
 * Stack Exchange（公开 API；无 key 每天 300 次，设 RADAR_STACKEXCHANGE_KEY 提高到 1 万次）。
 * 按关键词在几个相关站点搜索上次之后的新问题；跳过已关闭的问题。遵守响应里的 backoff。
 * https://api.stackexchange.com/docs/advanced-search
 */
import { htmlToText } from '../text.js';

const API = 'https://api.stackexchange.com/2.3/search/advanced';
export const SITES = ['superuser', 'webapps', 'languagelearning', 'japanese', 'chinese'];

export const stackexchange = {
  key: 'stackexchange',
  label: 'Stack Exchange',
  langs: ['en'],

  async fetch({ keywords, since, fetchJson, key = '', sleep = defaultSleep }) {
    const items = [];
    let latest = since;
    let quota = null;
    outer: for (const site of SITES) {
      for (const [, keyword] of keywords) {
        const url = new URL(API);
        url.searchParams.set('site', site);
        url.searchParams.set('q', keyword);
        url.searchParams.set('fromdate', String(since + 1));
        url.searchParams.set('sort', 'creation');
        url.searchParams.set('order', 'desc');
        url.searchParams.set('pagesize', '30');
        url.searchParams.set('filter', 'withbody');
        if (key) url.searchParams.set('key', key);
        const data = await fetchJson(url);
        for (const q of data?.items || []) {
          const item = normalize(q, site);
          if (!item) continue;
          items.push(item);
          latest = Math.max(latest, q.creation_date || 0);
        }
        quota = data?.quota_remaining ?? quota;
        if (quota !== null && quota < 20) break outer;
        if (data?.backoff) await sleep(Math.min(Number(data.backoff), 60) * 1000);
      }
    }
    return { items, cursor: String(latest), note: quota !== null ? `剩余配额 ${quota}` : null };
  },
};

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function normalize(q, site) {
  const id = String(q?.question_id || '');
  if (!/^\d{1,12}$/.test(id)) return null;
  const link = typeof q.link === 'string' && /^https:\/\/([a-z]+\.)?(stackexchange|superuser)\.com\//.test(q.link)
    ? q.link
    : `https://${site === 'superuser' ? 'superuser.com' : `${site}.stackexchange.com`}/q/${id}`;
  return {
    source: 'stackexchange',
    externalId: `${site}:${id}`,
    url: link,
    title: htmlToText(q.title),
    text: htmlToText(q.body),
    postedAt: q.creation_date ? new Date(q.creation_date * 1000) : null,
    open: !q.closed_date,
  };
}
