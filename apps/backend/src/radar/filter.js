/**
 * 规则预筛：数据源的搜索可能模糊匹配，这里按关键词在标题和正文里复核，并去掉排除词、过旧、已关闭、太短的内容。
 * 只有通过预筛的条目才入库、交给模型。
 */
import { guessLang } from './text.js';

export const MAX_AGE_DAYS = 7;
const MIN_CHARS = 15;
// 一条内容命中多个分组时，取最能直接推荐产品的那个。
const PRIORITY = ['alt', 'image', 'local', 'learn'];

const lower = (s) => String(s ?? '').toLowerCase();

/** 返回 { topic, lang }，或 { skip: 原因 }。 */
export function screen(item, { keywords, exclude, now = Date.now(), maxAgeDays = MAX_AGE_DAYS }) {
  if (!item.open) return { skip: 'closed' };
  if (item.postedAt && now - item.postedAt.getTime() > maxAgeDays * 86_400_000) return { skip: 'old' };
  const haystack = lower(`${item.title || ''}\n${item.text || ''}`);
  if ([...haystack].length < MIN_CHARS) return { skip: 'short' };
  if (exclude.some((word) => haystack.includes(lower(word)))) return { skip: 'excluded' };
  const hit = new Set(keywords.filter(([, word]) => matches(haystack, lower(word))).map(([topic]) => topic));
  const topic = PRIORITY.find((t) => hit.has(t));
  if (!topic) return { skip: 'no_keyword' };
  return { topic, lang: guessLang(`${item.title || ''} ${item.text || ''}`) };
}

/** 多词关键词按「每个词都出现」匹配（搜索接口也是这样理解的），单个词按子串匹配。 */
function matches(haystack, keyword) {
  const words = keyword.split(/\s+/).filter(Boolean);
  return words.every((w) => haystack.includes(w));
}
