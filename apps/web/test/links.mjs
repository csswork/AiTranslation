/** 站内链接：每一页（含各语言）指向的页面、素材和锚点都要存在。 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const PUBLIC = new URL('../public/', import.meta.url).pathname;
const pages = fs.readdirSync(PUBLIC, { recursive: true }).filter((file) => file.endsWith('.html'));
const html = new Map(pages.map((page) => [page, fs.readFileSync(PUBLIC + page, 'utf8')]));
const ids = new Map([...html].map(([page, text]) => [page, new Set([...text.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]))]));

const broken = [];
let count = 0;
for (const [page, text] of html) {
  for (const [, raw] of text.matchAll(/\b(?:href|src|poster|data-video)="([^"]+)"/g)) {
    if (/^(?:[a-z]+:|\/\/)/i.test(raw)) continue; // 站外、mailto、data
    count += 1;
    const [target, anchor] = raw.replace(/\?[^#]*/, '').split('#');
    let file = !target ? page : target.startsWith('/') ? target.slice(1) : path.join(path.dirname(page), target);
    if (!path.extname(file)) file = path.join(file, 'index.html');
    const found = html.has(file) || fs.existsSync(PUBLIC + file);
    if (!found || (anchor && !ids.get(file)?.has(anchor))) broken.push(`${page} → ${raw}`);
  }
}
assert.deepEqual(broken, [], '站内链接失效');
console.log(`${pages.length} 页共 ${count} 个站内链接与锚点都有效`);
