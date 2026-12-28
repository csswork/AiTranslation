/**
 * 站点地图的 lastmod：每个地址记「内容指纹 + 日期」（i18n/lastmod.json），构建时指纹变了才把日期改成当天。
 * 不用文件修改时间或构建时间：CI 每次重新检出、重新生成，那样全站会天天显示「刚更新」，搜索引擎就不再信这个字段。
 *
 * 指纹只看读者看得到的东西：标题、描述、<main> 里的文字与演示视频。页头页脚、样式类名、当前版本号的变化不算。
 * 改这里的规则会让全部指纹失配、日期一起变成当天，没有必要不要改。
 */
import { createHash } from 'node:crypto';

export function fingerprint(html) {
  const pick = (re) => (re.exec(html) || [])[1] || '';
  const main = pick(/<main[^>]*>([\s\S]*?)<\/main>/)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/(<[^>]*\bdata-extension-version\b[^>]*>)[^<]*/g, '$1')
    .replace(/<[^>]*?\bdata-video="\/?([^"]*)"[^>]*>/g, ' $1 ')
    .replace(/<[^>]+>/g, ' ');
  const text = [pick(/<title>([\s\S]*?)<\/title>/), pick(/<meta name="description" content="([^"]*)"/), main].join('\n');
  return createHash('sha256').update(text.replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 12);
}
