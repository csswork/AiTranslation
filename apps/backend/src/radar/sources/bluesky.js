/**
 * Bluesky：公开 AppView 的 app.bsky.feed.searchPosts（api.bsky.app，无需认证）。
 * 按关键词与语言搜最新帖子，每个关键词只取一页（25 条）。
 * https://docs.bsky.app/docs/api/app-bsky-feed-search-posts
 */
const API = 'https://api.bsky.app/xrpc/app.bsky.feed.searchPosts';
const DID = /^did:(plc:[a-z2-7]{24}|web:[a-z0-9.-]{1,100})$/;
const RKEY = /^[A-Za-z0-9._~:-]{1,64}$/;

export const bluesky = {
  key: 'bluesky',
  label: 'Bluesky',
  langs: ['en', 'zh', 'ja'],

  async fetch({ keywords, since, fetchJson, now = Date.now() }) {
    const items = [];
    let latest = since;
    for (const [, keyword, lang] of keywords) {
      const url = new URL(API);
      url.searchParams.set('q', keyword);
      url.searchParams.set('sort', 'latest');
      url.searchParams.set('since', new Date((since + 1) * 1000).toISOString());
      url.searchParams.set('lang', lang);
      url.searchParams.set('limit', '25');
      const data = await fetchJson(url);
      for (const post of data?.posts || []) {
        const item = normalize(post, now);
        if (!item) continue;
        items.push(item);
        latest = Math.max(latest, Math.floor(item.postedAt.getTime() / 1000));
      }
    }
    return { items, cursor: String(latest) };
  },
};

/** 帖子地址用作者 DID 而不是用户名拼出；发布时间取 createdAt，但不晚于索引时间与当前时间（客户端可以乱填）。 */
export function normalize(post, now = Date.now()) {
  const match = /^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([^/]+)$/.exec(String(post?.uri || ''));
  if (!match || !DID.test(match[1]) || !RKEY.test(match[2])) return null;
  const text = typeof post.record?.text === 'string' ? post.record.text.trim() : '';
  const times = [Date.parse(post.record?.createdAt), Date.parse(post.indexedAt), now].filter(Number.isFinite);
  return {
    source: 'bluesky',
    externalId: `${match[1]}/${match[2]}`,
    url: `https://bsky.app/profile/${match[1]}/post/${match[2]}`,
    title: null,
    text,
    postedAt: new Date(Math.min(...times)),
    open: true,
  };
}
