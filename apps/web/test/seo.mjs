/**
 * 搜索引擎相关：功能介绍页的标题、描述、h1、canonical、结构化数据、演示视频与封面，
 * 页头「功能」子菜单（每一页都要能通往全部功能页），以及站点地图。每种语言都查。
 * 功能页清单在 test/feature-pages.json，顺序就是子菜单的顺序（用户端页头按同样顺序，后端测试对照）。
 */
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { fingerprint } from '../i18n/lastmod.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
const CONFIG = JSON.parse(fs.readFileSync(ROOT + 'i18n/locales.json', 'utf8'));
const enabled = CONFIG.locales.filter((l) => l.enabled);
const FEATURES = JSON.parse(fs.readFileSync(new URL('./feature-pages.json', import.meta.url), 'utf8'));
const sitemap = fs.readFileSync(ROOT + 'public/sitemap.xml', 'utf8');
const OTHER = ['index.html', 'changelog.html', 'privacy.html', 'terms.html', '404.html'];

function graph(html, file) {
  const m = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(m, file + ' 缺结构化数据');
  const data = JSON.parse(m[1]);
  return (type) => data['@graph'].filter((node) => node['@type'] === type);
}
const count = (html, re) => (html.match(re) || []).length;
/** 中文源页写相对地址，生成的各语言页写成带语言前缀的绝对地址；404 一律写根路径 */
const linksTo = (html, prefix, page) => html.includes('href="' + prefix + page + '"') || (prefix === '/' && html.includes('href="' + page + '"'));

for (const loc of enabled) {
  const prefix = loc.path ? '/' + loc.path + '/' : '/';
  const dir = ROOT + 'public' + prefix;

  // 每一页的页头都有功能子菜单，按清单顺序列出全部功能页
  // 404 只有根目录一份（构建不按语言生成）
  for (const page of [...OTHER.filter((p) => !loc.path || p !== '404.html'), ...FEATURES]) {
    const html = fs.readFileSync(dir + page, 'utf8');
    const menu = /<details class="nav-menu"[\s\S]*?<\/details>/.exec(html)?.[0] || '';
    assert.ok(menu, loc.code + '/' + page + ' 页头缺功能子菜单');
    const hrefs = [...menu.matchAll(/<li><a href="([^"]+)"/g)].map((m) => m[1].split('/').pop());
    assert.deepEqual(hrefs, FEATURES, loc.code + '/' + page + ' 子菜单的功能页不全或顺序不对');
  }

  for (const page of FEATURES) {
    const file = loc.code + '/' + page;
    const url = CONFIG.site + prefix + page;
    assert.ok(sitemap.includes('<loc>' + url + '</loc>'), 'sitemap 缺 ' + url);
    const html = fs.readFileSync(dir + page, 'utf8');
    const title = /<title>([^<]+)<\/title>/.exec(html)?.[1] || '';
    const description = /<meta name="description" content="([^"]+)"/.exec(html)?.[1] || '';
    assert.ok(title.length >= 10, file + ' 标题太短');
    assert.ok(description.length >= 50, file + ' 描述太短');
    assert.equal(count(html, /<h1[\s>]/g), 1, file + ' 应当只有一个 h1');
    assert.ok(html.includes('<link rel="canonical" href="' + url + '"'), file + ' canonical 不对');
    assert.ok(html.includes('<meta property="og:url" content="' + url + '"'), file + ' og:url 不对');
    for (const other of enabled) assert.ok(html.includes('hreflang="' + other.htmlLang + '"'), file + ' 缺 ' + other.htmlLang + ' 的 hreflang');

    const ld = graph(html, file);
    assert.equal(ld('WebPage')[0]?.url, url, file + ' WebPage 地址不对');
    const crumbs = ld('BreadcrumbList')[0]?.itemListElement || [];
    assert.equal(crumbs.at(-1)?.item, url, file + ' 面包屑末项不对');
    assert.ok(crumbs.length === 3 && crumbs.every((item) => item.name && !/[<>]/.test(item.name)), file + ' 面包屑应有三级且名称是纯文字');
    const faqs = count(html, /<details class="faq-item">/g);
    assert.ok(faqs >= 4, file + ' 常见问题太少');
    assert.equal(ld('FAQPage')[0]?.mainEntity.length, faqs, file + ' 常见问题与结构化数据条数不一致');

    // 有演示视频的页：VideoObject 的视频和封面文件都存在
    const video = /data-video="([^"]+)"/.exec(html)?.[1];
    if (video) {
      const node = ld('VideoObject')[0];
      assert.ok(node, file + ' 缺 VideoObject');
      for (const asset of [node.contentUrl, node.thumbnailUrl]) {
        assert.ok(fs.existsSync(ROOT + 'public/' + asset.replace(CONFIG.site + '/', '')), file + ' 视频素材不存在：' + asset);
      }
      assert.match(node.uploadDate, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/, file + ' uploadDate 要有时间和时区');
      assert.ok(!Number.isNaN(Date.parse(node.uploadDate)), file + ' uploadDate 不是有效时间');
      assert.ok(sitemap.includes('<video:publication_date>' + node.uploadDate + '</video:publication_date>'), file + ' 站点地图的视频发布时间不一致');
      assert.match(node.duration, /^PT\d+S$/, file + ' duration 格式不对');
    }
    // 每个功能页都链到其他全部功能页，不留孤页
    for (const other of FEATURES) if (other !== page) assert.ok(linksTo(html, prefix, other), file + ' 没有链接到 ' + other);
  }
}

// 页头的隐私、价格、安装是单独页：每种语言都存在、有 h1、在站点地图里，页头指向它们
for (const loc of enabled) {
  const prefix = loc.path ? '/' + loc.path + '/' : '/';
  const dir = ROOT + 'public' + prefix;
  const nav = /<nav class="nav-links">[\s\S]*?<\/nav>/.exec(fs.readFileSync(dir + 'index.html', 'utf8'))[0];
  for (const page of ['privacy.html', 'pricing.html', 'install.html']) {
    const file = loc.code + '/' + page;
    assert.ok(linksTo(nav, prefix, page), loc.code + ' 页头没有指向 ' + page);
    assert.ok(sitemap.includes('<loc>' + CONFIG.site + prefix + page + '</loc>'), 'sitemap 缺 ' + file);
    const html = fs.readFileSync(dir + page, 'utf8');
    assert.equal(count(html, /<h1[\s>]/g), 1, file + ' 应当只有一个 h1');
    const ld = graph(html, file);
    assert.equal(ld('BreadcrumbList')[0]?.itemListElement.at(-1)?.item, CONFIG.site + prefix + page, file + ' 面包屑不对');
    const faqs = count(html, /<details class="faq-item">/g);
    if (faqs) assert.equal(ld('FAQPage')[0]?.mainEntity.length, faqs, file + ' 常见问题与结构化数据条数不一致');
  }
}

// 首页的功能区块链接到对应的功能介绍页
const home = fs.readFileSync(ROOT + 'public/index.html', 'utf8');
const more = [...home.matchAll(/<p class="feature-more"><a class="link" href="([^"]+)"/g)].map((m) => m[1]);
assert.ok(more.length >= 9, '首页功能区块缺少通往功能介绍页的链接');

// 演示视频分两版：中文页（简体、繁体）用 -zh，其他语言用 -en；引用的文件都存在，不留只给构建看的属性
for (const loc of enabled) {
  const edition = loc.code.startsWith('zh') ? 'zh' : 'en';
  const dir = ROOT + 'public' + (loc.path ? '/' + loc.path + '/' : '/');
  for (const page of ['index.html', ...FEATURES]) {
    const html = fs.readFileSync(dir + page, 'utf8');
    const assets = [...html.matchAll(/assets\/((?:demo|poster)-[\w-]+\.(?:mp4|jpg))/g)].map((m) => m[1]);
    assert.ok(assets.length, loc.code + '/' + page + ' 没有演示视频');
    for (const asset of new Set(assets)) {
      assert.match(asset, new RegExp('-' + edition + '\\.'), loc.code + '/' + page + ' 用错了视频版本：' + asset);
      assert.ok(fs.existsSync(ROOT + 'public/assets/' + asset), loc.code + '/' + page + ' 素材不存在：' + asset);
    }
    if (loc.path) assert.ok(!/data-(?:cues|video-duration)-en=/.test(html), loc.code + '/' + page + ' 残留只给构建看的 -en 属性');
    // 画面里没有文字：标题与说明都在页面上，时间点和说明一一对应、从 0 开始递增，视频地址带版本号（换片后不吃旧缓存）
    const frames = html.split(/(?=<div class="frame[^"]*" data-video=)/).slice(1);
    for (const frame of frames) {
      const where = loc.code + '/' + page + ' ' + /data-video="([^"]+)"/.exec(frame)[1];
      assert.match(where, /\.mp4\?v=[0-9a-f]{8}$/, where + ' 缺版本号');
      const cues = (/ data-cues="([^"]*)"/.exec(frame)?.[1] || '').split(' ').map(Number);
      const caps = [.../<ol class="demo-caps">([\s\S]*?)<\/ol>/.exec(frame)[1].matchAll(/<li>([^\n]+)<\/li>/g)];
      assert.ok(caps.length >= 3 && caps.length === cues.length, where + ' 说明与时间点条数不一致');
      assert.ok(cues[0] === 0 && cues.every((at, i) => i === 0 || at > cues[i - 1]), where + ' 时间点应从 0 开始递增');
      assert.match(frame, /<div class="demo-title" aria-hidden="true"><p>[^<]+<\/p><\/div>/, where + ' 缺片头标题');
    }
  }
}

// 站点地图：与已发布的页面一一对应（404 不收），每条都有真实的 lastmod、与页面一致的 x-default，有演示视频的页带视频信息
const entries = new Map(sitemap.split('<url>').slice(1).map((block) => [/<loc>([^<]+)<\/loc>/.exec(block)[1], block]));
const published = enabled.flatMap((loc) => fs.readdirSync(ROOT + 'public/' + loc.path).filter((file) => file.endsWith('.html') && file !== '404.html')
  .map((file) => ({ file: ROOT + 'public/' + (loc.path ? loc.path + '/' : '') + file, url: CONFIG.site + (loc.path ? '/' + loc.path + '/' : '/') + (file === 'index.html' ? '' : file) })));
assert.deepEqual([...entries.keys()].sort(), published.map(({ url }) => url).sort(), '站点地图与已发布的页面不一致');
const today = new Date().toISOString().slice(0, 10);
for (const { file, url } of published) {
  const block = entries.get(url);
  const html = fs.readFileSync(file, 'utf8');
  const lastmod = /<lastmod>(\d{4}-\d{2}-\d{2})<\/lastmod>/.exec(block)?.[1];
  assert.ok(lastmod && lastmod <= today, url + ' 的 lastmod 缺失或晚于今天');
  const fallback = /hreflang="x-default" href="([^"]+)"/;
  assert.equal(fallback.exec(block)?.[1], fallback.exec(html)[1], url + ' 的 x-default 与页面不一致');
  assert.equal(block.includes('<video:video>'), html.includes('"@type":"VideoObject"'), url + ' 的视频信息与结构化数据不一致');
}
// lastmod 的指纹：改正文算更新，只升版本号、改页头或样式类名不算
{
  const page = (main, head = '') => '<title>标题</title><meta name="description" content="描述" />' + head + '<main>' + main + '</main>';
  const base = fingerprint(page('<p class="a">正文 <b data-extension-version>v1.0.0</b></p>'));
  assert.equal(fingerprint(page('<p class="b">正文 <b data-extension-version>v1.1.0</b></p>', '<nav>新菜单</nav>')), base, '版本号、页头、类名变化不该算更新');
  assert.notEqual(fingerprint(page('<p class="a">新正文 <b data-extension-version>v1.0.0</b></p>')), base, '正文变化应当算更新');
}

// 最低浏览器版本以扩展为准（Chrome、Edge 在 manifest，Firefox 在打包脚本）：首页与安装页的正文、结构化数据都要写对
const minimum = JSON.parse(fs.readFileSync(ROOT + '../extension/manifest.json', 'utf8')).minimum_chrome_version;
const firefox = /strict_min_version: '(\d+)/.exec(fs.readFileSync(ROOT + '../extension/scripts/prepare-store-package.mjs', 'utf8'))[1];
for (const loc of enabled) {
  const dir = ROOT + 'public' + (loc.path ? '/' + loc.path + '/' : '/');
  for (const page of ['index.html', 'install.html']) {
    const html = fs.readFileSync(dir + page, 'utf8');
    const stated = [...html.matchAll(/<p>([\s\S]*?)<\/p>/g)].map((m) => m[1].replace(/<[^>]+>/g, ''))
      .filter((text) => /Chrome|Edge/.test(text)).flatMap((text) => text.match(/(?<!\d)1\d\d(?!\d)/g) || []);
    assert.deepEqual([...new Set(stated)].sort(), [minimum, firefox].sort(), loc.code + '/' + page + ' 写的最低浏览器版本与扩展不一致');
  }
  const [app] = graph(fs.readFileSync(dir + 'index.html', 'utf8'), loc.code)('SoftwareApplication');
  assert.equal(app.browserRequirements, `Google Chrome ${minimum}+, Microsoft Edge ${minimum}+ or Mozilla Firefox ${firefox}+ (desktop)`, loc.code);
}

console.log(FEATURES.length + ' 个功能介绍页 × ' + enabled.length + ' 种语言：子菜单、标题、结构化数据、视频与站点地图通过');
