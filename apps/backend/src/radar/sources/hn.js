/**
 * Hacker News（Algolia 公开搜索接口，无需认证）。按关键词搜索上次之后的新帖和新评论。
 * https://hn.algolia.com/api
 */
import { htmlToText } from '../text.js';

const API = 'https://hn.algolia.com/api/v1/search_by_date';

export const hn = {
  key: 'hn',
  label: 'Hacker News',
  langs: ['en'],

  /** 返回 { items, cursor }；cursor 是本次看到的最新发布时间（秒）。 */
  async fetch({ keywords, since, fetchJson }) {
    const items = [];
    let latest = since;
    for (const [, keyword] of keywords) {
      const url = new URL(API);
      url.searchParams.set('query', keyword);
      url.searchParams.set('tags', '(story,comment)');
      url.searchParams.set('numericFilters', `created_at_i>${since}`);
      url.searchParams.set('hitsPerPage', '50');
      const data = await fetchJson(url);
      for (const hit of data?.hits || []) {
        const item = normalize(hit);
        if (!item) continue;
        items.push(item);
        latest = Math.max(latest, hit.created_at_i || 0);
      }
    }
    return { items, cursor: String(latest) };
  },
};

export function normalize(hit) {
  const id = String(hit?.objectID || '');
  if (!/^\d{1,12}$/.test(id)) return null;
  const isComment = Array.isArray(hit._tags) ? hit._tags.includes('comment') : Boolean(hit.comment_text);
  const title = isComment ? hit.story_title : hit.title;
  const text = htmlToText(isComment ? hit.comment_text : hit.story_text);
  return {
    source: 'hn',
    externalId: id,
    url: `https://news.ycombinator.com/item?id=${id}`,
    title: title ? `${isComment ? '评论 · ' : ''}${htmlToText(title)}` : null,
    text,
    postedAt: hit.created_at_i ? new Date(hit.created_at_i * 1000) : null,
    open: true,
  };
}
