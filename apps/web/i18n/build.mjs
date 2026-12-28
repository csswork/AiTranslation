/**
 * huaci.app 宣传站的多语言工具（无第三方依赖）。
 *
 * 中文页面 public/*.html 是唯一的源：
 *   node i18n/build.mjs                 # 抽取中文段 + 生成所有启用的语言 + sitemap + lang.js
 *   node i18n/build.mjs --check         # 只检查：没译的段、过期产物、失配的 hreflang（CI 用）
 *   node i18n/build.mjs --coverage      # 检查中文页里有没有漏抽的段
 *   node i18n/build.mjs --extract       # 只把中文段抽到 i18n/zh-Hans.json
 *   node i18n/build.mjs --locale en     # 只生成某个语言
 *   node i18n/build.mjs --translate en  # 用 API 补该语言缺失的段（需要环境变量里的 Key）
 *
 * 译文按「段」存，键就是中文原文：
 *   文本段：叶子级元素的 innerHTML，行内标签（<a>、<span class=mono>）原样保留在里面
 *   属性段：'@title|原文'、'@aria-label|原文'、'@meta:og:title|原文'
 * 中文一改，旧键消失、新键出现，--check 会列出来要重译哪些。
 *
 * 不改的东西：<svg> 子树（首屏示意图是产品截图，保持原样）、HTML 注释、class/href 等非文案属性。
 */
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fingerprint } from './lastmod.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PUBLIC = path.join(ROOT, 'public');
// 本文件所在的 i18n/ 就是译文目录：locales.json + 每种语言一个 <code>.json
const CATALOG_DIR = HERE;
const CONFIG = JSON.parse(fs.readFileSync(path.join(CATALOG_DIR, 'locales.json'), 'utf8'));
const SITE = CONFIG.site;
const BASE = CONFIG.base;
/** 404 只做中文一份：Vercel 只会给它自己的 404.html，语言靠切换器兜底 */
const SKIP_GENERATE = new Set(['404.html']);
const PAGES = fs.readdirSync(PUBLIC).filter((f) => f.endsWith('.html')).sort();
const GEN_PAGES = PAGES.filter((p) => !SKIP_GENERATE.has(p));

const VOID_TAGS = new Set(['area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr']);
const SKIP_TAGS = new Set(['script','style','svg']);
/** 块级元素：父级里出现带中文的块级子元素时，父级不成段，交给子元素各自成段 */
const BLOCK = new Set(['address','article','aside','blockquote','body','caption','dd','details','dialog','div','dl','dt','fieldset','figcaption','figure','footer','form','h1','h2','h3','h4','h5','h6','head','header','hr','html','li','main','nav','noscript','ol','p','pre','section','select','summary','table','tbody','td','tfoot','th','thead','title','tr','ul']);
const TEXT_ATTRS = new Set(['title','aria-label','alt']);
const META_KEYS = new Set(['description','og:title','og:description','og:image:alt','og:site_name']);
const CJK = /[\u3400-\u9FFF]/;
const ALT_START = '<!-- i18n:alternates -->';
const ALT_END = '<!-- /i18n:alternates -->';
const LD_START = '<!-- i18n:jsonld -->';
const LD_END = '<!-- /i18n:jsonld -->';

const norm = (s) => s.replace(/\s+/g, ' ').trim();
const read = (p) => fs.readFileSync(p, 'utf8');
const pagePath = (page) => path.join(PUBLIC, page);
const byCode = (code) => CONFIG.locales.find((l) => l.code === code);
const enabled = () => CONFIG.locales.filter((l) => l.enabled);

/* ------------------------------------------------------------------ 扫描 */

/**
 * 把一页里的可译段扫出来：{ start, end, key, kind, tag }。
 * 规则：某个元素有中文、且没有子孙元素已经成段 → 它自己成段（innerHTML 整段翻译）。
 */
function scan(html) {
  const edits = [];
  const stack = [];
  const skip = [];
  const re = /<!--[\s\S]*?-->|<[^>]*>|[^<]+/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const tok = m[0];
    const start = m.index;
    if (tok.startsWith('<!--')) continue;
    if (tok[0] !== '<') {
      if (CJK.test(tok)) {
        // 从里往外标；碰到被跳过的容器就停，别让 SVG 里的文字把外层 div 也标成「有中文」
        for (let i = stack.length - 1; i >= 0; i -= 1) {
          stack[i].hasCJK = true;
          if (stack[i].skipped) break;
        }
      }
      continue;
    }
    if (tok.startsWith('</')) {
      const tag = tok.slice(2).replace(/[\s>].*$/, '').toLowerCase();
      let idx = -1;
      for (let i = stack.length - 1; i >= 0; i -= 1) if (stack[i].tag === tag) { idx = i; break; }
      if (idx === -1) continue;
      if (SKIP_TAGS.has(tag)) {
        const at = skip.lastIndexOf(tag);
        if (at !== -1) skip.splice(at, 1);
      }
      // 逐个弹出（正常只弹一个；标签没闭合时把中间那些一起关掉），关闭时决定要不要成段
      while (stack.length > idx) {
        const el = stack.pop();
        if (el.hasCJK && !el.blockCJK && !el.skipped && !SKIP_TAGS.has(el.tag)) {
          const key = norm(html.slice(el.innerStart, start));
          if (key && CJK.test(key)) edits.push({ start: el.innerStart, end: start, key, kind: 'text', tag: el.tag });
        }
        const parent = stack[stack.length - 1];
        if (parent && !parent.skipped) {
          if (el.hasCJK) parent.hasCJK = true;
          // 子元素是块级、或它内部还有块级中文、或它带着要单独翻的属性 → 父级不许整段吞掉
          if (el.blockCJK || el.hasTextAttr || (BLOCK.has(el.tag) && el.hasCJK)) parent.blockCJK = true;
        }
      }
      continue;
    }
    const nameMatch = /^<([a-zA-Z][-a-zA-Z0-9]*)/.exec(tok);
    if (!nameMatch) continue;
    const tag = nameMatch[1].toLowerCase();
    const selfClose = /\/>\s*$/.test(tok);
    // SVG 整体不翻（装饰性图形），但里面的 <text> 是给读者看的文案（首屏示意图里那几句），要翻
    if (skip.length > 0) {
      const readable = tag === 'text';
      if (!selfClose && !VOID_TAGS.has(tag)) stack.push({ tag, innerStart: start + tok.length, hasCJK: false, blockCJK: false, hasTextAttr: false, skipped: !readable });
      continue;
    }
    // 属性：只认白名单，值里得有中文
    const attrs = {};
    const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*"([^"]*)"/g;
    let a;
    while ((a = attrRe.exec(tok)) !== null) attrs[a[1].toLowerCase()] = { value: a[2], at: start + a.index + a[0].indexOf('"') + 1 };
    // 显式声明「不要翻译」的子树（translate="no" 或 class 里有 notranslate）整块跳过：
    // 语言切换器就是这一类——它的语言名必须按各自语言原样显示。
    const noTranslate = (attrs.translate && attrs.translate.value.toLowerCase() === 'no')
      || (attrs.class && /(^|\s)notranslate(\s|$)/i.test(attrs.class.value));
    let textAttr = false;
    for (const [attrName, info] of Object.entries(attrs)) {
      if (noTranslate) break;
      if (!info.value || !CJK.test(info.value)) continue;
      if (!info.value || !CJK.test(info.value)) continue;
      let key = null;
      if (TEXT_ATTRS.has(attrName)) key = '@' + attrName + '|' + norm(info.value);
      else if (tag === 'meta' && attrName === 'content') {
        const name = (attrs.name && attrs.name.value) || (attrs.property && attrs.property.value);
        if (name && META_KEYS.has(name.toLowerCase())) key = '@meta:' + name.toLowerCase() + '|' + norm(info.value);
      }
      if (!key) continue;
      textAttr = true;
      edits.push({ start: info.at, end: info.at + info.value.length, key, kind: 'attr', tag });
    }
    if (SKIP_TAGS.has(tag)) skip.push(tag);
    // script/style/svg 整棵子树都跳过；只有其中的 <text> 例外（见上面的分支）
    if (!selfClose && !VOID_TAGS.has(tag)) stack.push({ tag, innerStart: start + tok.length, hasCJK: false, blockCJK: false, hasTextAttr: textAttr, skipped: SKIP_TAGS.has(tag) || noTranslate });
  }
  edits.sort((x, y) => x.start - y.start);
  return edits;
}

/** 去掉被外层文本段包住的属性段（外层整段替换时它们会被一并换掉） */
function pruneNested(edits, html, warn) {
  const out = [];
  let lastEnd = -1;
  for (const e of edits) {
    if (e.start < lastEnd) {
      if (warn && e.kind === 'attr') warn('跳过被外层段落包住的属性：' + e.key);
      continue;
    }
    out.push(e);
    lastEnd = e.end;
  }
  return out;
}

function applyEdits(html, edits, valueOf) {
  let out = '';
  let at = 0;
  for (const e of edits) {
    // 属性值里的直引号会提前结束属性（译文常带 "…" 引用菜单名），写成 &quot;
    const value = valueOf(e);
    out += html.slice(at, e.start) + (e.kind === 'attr' ? String(value).replace(/"/g, '&quot;') : value);
    at = e.end;
  }
  return out + html.slice(at);
}

/* -------------------------------------------------------------- 目录读写 */

const catalogPath = (code) => path.join(CATALOG_DIR, code + '.json');
function loadCatalog(code) {
  try { return JSON.parse(read(catalogPath(code))); } catch { return {}; }
}
function saveCatalog(code, map) {
  const ordered = {};
  for (const k of Object.keys(map).sort()) ordered[k] = map[k];
  fs.writeFileSync(catalogPath(code), JSON.stringify(ordered, null, 2) + '\n');
}

/* ---------------------------------------------------------------- 抽取 */

function extract({ quiet } = {}) {
  const catalog = {};
  const index = {};
  const dupes = [];
  for (const page of PAGES) {
    const html = read(pagePath(page));
    const edits = pruneNested(scan(html), html, quiet ? null : (w) => console.warn('  ! ' + page + ' ' + w));
    for (const e of edits) {
      const value = e.kind === 'attr' ? e.key.slice(e.key.indexOf('|') + 1) : e.key;
      if (e.key in catalog) {
        if (!index[e.key].pages.includes(page)) index[e.key].pages.push(page);
        if (e.key === value) dupes.push(e.key);
        continue;
      }
      catalog[e.key] = value;
      index[e.key] = { kind: e.kind, tag: e.tag, pages: [page] };
    }
  }
  saveCatalog(BASE, catalog);
  fs.writeFileSync(path.join(CATALOG_DIR, '_index.json'), JSON.stringify(index, null, 2) + '\n');
  if (!quiet) console.log('中文段：' + Object.keys(catalog).length + ' 条（i18n/' + BASE + '.json）');
  return { catalog, index };
}

/* ------------------------------------------------------------ 生成页面 */

const basePrefix = (loc) => (loc.path ? '/' + loc.path + '/' : '/');
const urlFor = (loc, page) => SITE + basePrefix(loc) + (page === 'index.html' ? '' : page);

/** 站点根目录下与语言无关的共享资源：不能加语言前缀（会 404），一律写成根绝对路径 */
const SHARED_ROOT = /^(?:assets\/|styles\.css|main\.js|lang\.js|sitemap\.xml|robots\.txt|favicon)/;

/** 站内链接 → 绝对路径：页面链接带语言前缀，共享资源留在根目录 */
function rewriteLinks(html, loc) {
  const prefix = basePrefix(loc);
  return html.replace(/\b(href|src|data-video|poster)="([^"]*)"/g, (all, attr, url) => {
    if (!url || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(url)) return all;
    const bare = url.replace(/^\.?\//, '');
    if (SHARED_ROOT.test(bare)) return attr + '="/' + bare + '"';
    let next = url;
    if (url.startsWith('/')) next = prefix + url.slice(1);
    else if (url.startsWith('./')) next = prefix + url.slice(2);
    else if (url === '.') next = prefix;
    else if (!url.startsWith('#')) next = prefix + url;
    return attr + '="' + next + '"';
  });
}

/**
 * 演示视频只有画面，标题与说明是页面上的文字，照常翻译。画面有两份：外文译成中文的 demo-*-zh.mp4，
 * 和译成英文的 demo-*-en.mp4（封面 poster-* 同名）。源页写中文那份；简体、繁体中文页照用，
 * 其他语言换成英文那份，说明的时间点和时长取带 -en 的属性。
 */
function localizeVideo(html, loc) {
  if (loc.code.startsWith('zh')) return html.replace(/ data-(?:cues|video-duration)-en="[^"]*"/g, '');
  return html
    .replace(/(assets\/(?:demo|poster)-[a-z]+)-zh\.(mp4|jpg)/g, '$1-en.$2')
    .replace(/ data-(cues|video-duration)="[^"]*" data-\1-en="([^"]*)"/g, ' data-$1="$2"');
}

/**
 * 演示视频和封面的地址带上按文件内容算的版本号（?v=…）：/assets/ 缓存 7 天，重录后地址跟着变，老访客不会看到旧片。
 * 「观看演示视频」的链接不加，它的原文是译文目录的键，不能随内容变。
 */
const fileVersions = new Map();
function versionVideo(html) {
  return html.replace(/((?:data-video|src)="\/?|content="https:\/\/[^"/]+\/)(assets\/(?:demo|poster)-[a-z-]+\.(?:mp4|jpg))(?:\?v=\w*)?"/g, (all, head, file) => {
    if (!fileVersions.has(file)) {
      const at = path.join(PUBLIC, file);
      fileVersions.set(file, fs.existsSync(at) ? createHash('sha256').update(fs.readFileSync(at)).digest('hex').slice(0, 8) : '');
    }
    const version = fileVersions.get(file);
    return head + file + (version ? '?v=' + version : '') + '"';
  });
}

function alternatesBlock(page) {
  const lines = [ALT_START];
  for (const loc of enabled()) lines.push('<link rel="alternate" hreflang="' + loc.htmlLang + '" href="' + urlFor(loc, page) + '" />');
  // x-default 指向基础语言（中文）：语言不匹配的访客与爬虫都留在这里，再由 lang.js 跳转
  lines.push('<link rel="alternate" hreflang="x-default" href="' + urlFor(byCode(BASE), page) + '" />');
  lines.push(ALT_END);
  return lines.join('\n');
}

/** 替换（或首次插入）hreflang 块：锚点依次找 canonical、robots、</title> */
function withAlternates(html, block) {
  if (html.includes(ALT_START)) return html.replace(new RegExp(ALT_START + '[\\s\\S]*?' + ALT_END), block);
  const m = /(<link rel="canonical"[^>]*>)|(<meta name="robots"[^>]*>)|(<\/title>)/.exec(html);
  if (!m) return html;
  return html.slice(0, m.index) + m[0] + '\n' + block + html.slice(m.index + m[0].length);
}

/**
 * 结构化数据（JSON-LD）：只写进带 i18n:jsonld 占位的页面（首页与功能介绍页）。
 * 名称、简介、图片都取自这一页已经译好的 meta，各语言各自一份，不另外维护文案。
 * 功能介绍页：WebPage + BreadcrumbList（划词 › 功能 › 这一页，末项取 data-crumb 的文字）；
 * 有演示视频（.frame[data-video]）时加 VideoObject，封面是同名的 assets/poster-*.jpg，日期与时长取 data-video-date / data-video-duration（英文版时长见 localizeVideo）；
 * 页面里有常见问题（details.faq-item）时加 FAQPage，问答取自页面上已经译好的文字。
 * 它是不执行的数据块，CSP 的 script-src 不管它（test/csp.mjs 也跳过它）。
 */
function withJsonLd(html, loc, page) {
  if (!html.includes(LD_START)) return html;
  const decode = (text) => text.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const plain = (fragment) => decode(String(fragment || '').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
  const meta = (attr, name) => {
    const m = new RegExp('<meta ' + attr + '="' + name + '" content="([^"]*)"').exec(html);
    return m ? decode(m[1]) : undefined;
  };
  const name = meta('property', 'og:site_name');
  const home = urlFor(loc, 'index.html');
  const url = urlFor(loc, page);
  const faqs = [...html.matchAll(/<details class="faq-item">\s*<summary>([\s\S]*?)<\/summary>\s*<div class="faq-a">([\s\S]*?)<\/div>\s*<\/details>/g)]
    .map((m) => ({ '@type': 'Question', name: plain(m[1]), acceptedAnswer: { '@type': 'Answer', text: plain(m[2]) } }));
  const faqPage = faqs.length ? [{ '@type': 'FAQPage', '@id': url + '#faq', inLanguage: loc.htmlLang, mainEntity: faqs }] : [];
  // 防止 JSON 里出现 </script>：把 < 写成转义
  const block = (data) => LD_START + '\n<script type="application/ld+json">' + JSON.stringify(data).replace(/</g, '\\u003c') + '</script>\n' + LD_END;
  const website = { '@type': 'WebSite', '@id': SITE + '/#website', url: SITE + '/', name, inLanguage: enabled().map((l) => l.htmlLang) };
  if (page !== 'index.html') {
    const title = plain((/<title>([\s\S]*?)<\/title>/.exec(html) || [])[1]);
    const h1 = plain((/<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html) || [])[1]) || title;
    const crumb = plain((/<span data-crumb>([\s\S]*?)<\/span>/.exec(html) || [])[1]) || title;
    const featuresName = plain((/<a href="[^"]*#features">([\s\S]*?)<\/a>\s*<span aria-hidden="true">\/<\/span>\s*<span data-crumb>/.exec(html) || [])[1]);
    const description = meta('name', 'description');
    const graph = [
      website,
      {
        '@type': 'WebPage', '@id': url + '#webpage', url, name: title, headline: h1, description,
        inLanguage: loc.htmlLang, isPartOf: { '@id': SITE + '/#website' }, about: { '@id': home + '#app' },
        breadcrumb: { '@id': url + '#breadcrumb' }, primaryImageOfPage: meta('property', 'og:image'),
      },
      {
        '@type': 'BreadcrumbList', '@id': url + '#breadcrumb',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name, item: home },
          ...(featuresName ? [{ '@type': 'ListItem', position: 2, name: featuresName, item: home + '#features' }] : []),
          { '@type': 'ListItem', position: featuresName ? 3 : 2, name: crumb, item: url },
        ],
      },
    ];
    const video = /<div class="frame" data-video="([^"]+)"(?: data-cues="[^"]*")?(?: data-cues-en="[^"]*")? data-video-date="([^"]+)" data-video-duration="([^"]+)"/.exec(html);
    if (video) {
      const file = video[1].replace(/^\/+/, '').replace(/\?.*$/, '');
      graph[1].video = { '@id': url + '#video' };
      graph.push({
        '@type': 'VideoObject', '@id': url + '#video', name: h1, description,
        thumbnailUrl: SITE + '/' + file.replace(/demo-([\w-]+)\.mp4$/, 'poster-$1.jpg'),
        // 页面上只写日期；Google 要求带时间和时区，统一按北京时间零点
        contentUrl: SITE + '/' + file, uploadDate: video[2] + 'T00:00:00+08:00', duration: video[3], inLanguage: loc.htmlLang,
      });
    }
    return html.replace(new RegExp(LD_START + '[\\s\\S]*?' + LD_END), block({ '@context': 'https://schema.org', '@graph': [...graph, ...faqPage] }));
  }
  const data = {
    '@context': 'https://schema.org',
    '@graph': [
      website,
      {
        '@type': 'SoftwareApplication',
        '@id': home + '#app',
        name,
        url,
        description: meta('name', 'description'),
        image: meta('property', 'og:image'),
        inLanguage: loc.htmlLang,
        applicationCategory: 'BrowserApplication',
        applicationSubCategory: 'Translation',
        operatingSystem: 'Windows, macOS, Linux, ChromeOS',
        softwareVersion: EXTENSION_VERSION,
        browserRequirements: `Google Chrome ${MINIMUM_CHROME}+, Microsoft Edge ${MINIMUM_CHROME}+ or Mozilla Firefox 142+ (desktop)`,
        license: 'https://github.com/csswork/AiTranslation/blob/main/LICENSE',
        isAccessibleForFree: true,
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
        installUrl: 'https://chromewebstore.google.com/detail/ai-translator/hogimafgjmlpdlnepojgigjkhaccbcbj',
        downloadUrl: 'https://chromewebstore.google.com/detail/ai-translator/hogimafgjmlpdlnepojgigjkhaccbcbj',
        sameAs: [
          'https://chromewebstore.google.com/detail/ai-translator/hogimafgjmlpdlnepojgigjkhaccbcbj',
          'https://microsoftedge.microsoft.com/addons/detail/mojcgjimlkkbohomcijkmoefpeekmohe',
          'https://addons.mozilla.org/firefox/addon/huaci-ai-translator/',
          'https://github.com/csswork/AiTranslation',
        ],
      },
      ...faqPage,
    ],
  };
  return html.replace(new RegExp(LD_START + '[\\s\\S]*?' + LD_END), block(data));
}

function htmlTag(loc) {
  return '<html lang="' + loc.htmlLang + '" data-locale="' + loc.code + '"' + (loc.dir === 'rtl' ? ' dir="rtl"' : '') + '>';
}

function rewrite(html, loc, page) {
  let out = html.replace(/<html[^>]*>/, htmlTag(loc));
  const url = urlFor(loc, page);
  out = out.replace(/(<link rel="canonical" href=")[^"]*(")/, '$1' + url + '$2');
  out = out.replace(/(<meta property="og:url" content=")[^"]*(")/, '$1' + url + '$2');
  out = out.replace(/(<meta property="og:locale" content=")[^"]*(")/, '$1' + loc.ogLocale + '$2');
  out = versionVideo(localizeVideo(rewriteLinks(out, loc), loc));
  // 非基础语言：删掉只给中文页看的整块内容（例如隐私页里那份英文原文）
  out = out.replace(new RegExp('<!--\\s*i18n:base-only[^>]*-->[\\s\\S]*?<!--\\s*/i18n:base-only\\s*-->', 'g'), '');
  // 那些页面里已经没有 #english 那一节了，指向它的链接（连同前面的「 · 」分隔符）必须一起去掉，
  // 否则读者点到的是一条死锚点。译文里若已删掉这个链接，这行正则不会命中。
  out = out.replace(/\s*·\s*<a\b[^>]*href="#english"[^>]*>[\s\S]*?<\/a>/g, '');
  return withJsonLd(withAlternates(out, alternatesBlock(page)), loc, page);
}

/** 基础语言（中文源页面）只维护 hreflang 块，其余原样 */
/**
 * 当前最新版本只有一个来源：扩展的 manifest.json。构建时写进中文源页（各语言页面由它生成）：
 *   data-extension-version 的元素  → 内容写成 vX.Y.Z
 *   data-latest-release 的链接      → 指向更新日志里这一版的条目（changelog.html#vX-Y-Z）
 * 更新日志的条目内容仍要手写；--check 会核对该条目存在。
 */
const { version: EXTENSION_VERSION, minimum_chrome_version: MINIMUM_CHROME } = JSON.parse(read(path.resolve(ROOT, '../extension/manifest.json')));
const releaseAnchor = (version) => 'v' + version.replace(/\./g, '-');
function withVersion(html) {
  return html
    .replace(/(<[^>]*\bdata-extension-version\b[^>]*>)[^<]*(?=<)/g, '$1v' + EXTENSION_VERSION)
    .replace(/<a\b[^>]*\bdata-latest-release\b[^>]*>/g, (tag) => tag.replace(/href="[^"]*"/, 'href="changelog.html#' + releaseAnchor(EXTENSION_VERSION) + '"'));
}

function refreshBase(page) {
  const html = read(pagePath(page));
  const out = withJsonLd(withAlternates(versionVideo(withVersion(html)), alternatesBlock(page)), byCode(BASE), page);
  if (out !== html) fs.writeFileSync(pagePath(page), out);
  return out !== html;
}

function buildLocale(loc) {
  const catalog = loadCatalog(loc.code);
  const missing = new Set();
  const outDir = loc.path ? path.join(PUBLIC, loc.path) : PUBLIC;
  fs.mkdirSync(outDir, { recursive: true });
  for (const page of GEN_PAGES) {
    const html = read(pagePath(page));
    const edits = pruneNested(scan(html), html);
    const filled = applyEdits(html, edits, (e) => {
      const v = catalog[e.key];
      if (typeof v === 'string' && v) return v;
      missing.add(e.key);
      return e.kind === 'attr' ? e.key.slice(e.key.indexOf('|') + 1) : e.key;
    });
    fs.writeFileSync(path.join(outDir, page), rewrite(filled, loc, page));
  }
  return missing;
}

/* --------------------------------------------------------- sitemap/lang.js */

const LASTMOD_FILE = path.join(CATALOG_DIR, 'lastmod.json');
const sitemapEntries = () => GEN_PAGES.flatMap((page) => enabled().map((loc) => {
  const file = path.join(PUBLIC, loc.path, page);
  return { page, url: urlFor(loc, page), html: fs.existsSync(file) ? read(file) : '' }; // 还没生成的页由 --check 另外点名
}));
const loadLastmod = () => (fs.existsSync(LASTMOD_FILE) ? JSON.parse(read(LASTMOD_FILE)) : {});

/** 内容指纹没变的地址沿用原来的日期，变了或新增的记为当天；已不存在的地址不再保留（规则见 lastmod.mjs） */
function nextLastmod(entries) {
  const before = loadLastmod();
  const today = new Date().toISOString().slice(0, 10);
  return Object.fromEntries(entries.map(({ url, html }) => {
    const key = url.slice(SITE.length);
    const hash = fingerprint(html);
    return [key, before[key]?.hash === hash ? before[key] : { date: today, hash }];
  }));
}

/** 功能页的演示视频：直接取这一页结构化数据里的 VideoObject，站点地图与页面不会各说各的 */
function videoEntry(html) {
  const data = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html);
  const video = data && JSON.parse(data[1])['@graph'].find((node) => node['@type'] === 'VideoObject');
  if (!video) return [];
  const xml = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return [
    '    <video:video>',
    '      <video:thumbnail_loc>' + xml(video.thumbnailUrl) + '</video:thumbnail_loc>',
    '      <video:title>' + xml(video.name) + '</video:title>',
    '      <video:description>' + xml(video.description) + '</video:description>',
    '      <video:content_loc>' + xml(video.contentUrl) + '</video:content_loc>',
    '      <video:duration>' + /^PT(\d+)S$/.exec(video.duration)[1] + '</video:duration>',
    '      <video:publication_date>' + video.uploadDate + '</video:publication_date>',
    '    </video:video>',
  ];
}

function sitemapXml(entries, lastmod) {
  const urls = entries.map(({ page, url, html }) => {
    const alternate = (hreflang, loc) => '    <xhtml:link rel="alternate" hreflang="' + hreflang + '" href="' + urlFor(loc, page) + '" />';
    return [
      '  <url>',
      '    <loc>' + url + '</loc>',
      '    <lastmod>' + lastmod[url.slice(SITE.length)].date + '</lastmod>',
      ...enabled().map((l) => alternate(l.htmlLang, l)),
      alternate('x-default', byCode(BASE)), // 与页面 head 里的 hreflang 一致
      ...videoEntry(html),
      '  </url>',
    ].join('\n');
  });
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml" xmlns:video="http://www.google.com/schemas/sitemap-video/1.1">\n' + urls.join('\n') + '\n</urlset>\n';
}

const robotsTxt = () => 'User-agent: *\nAllow: /\n\nSitemap: ' + SITE + '/sitemap.xml\n';
/** 一行一个地址，改动时差异好读 */
const lastmodJson = (lastmod) => '{\n' + Object.entries(lastmod).map(([key, value]) => '  ' + JSON.stringify(key) + ': ' + JSON.stringify(value)).join(',\n') + '\n}\n';

/** 要在各语言页面都生成之后调用：指纹与视频信息取自生成好的页面 */
function writeSitemap() {
  const entries = sitemapEntries();
  const lastmod = nextLastmod(entries);
  fs.writeFileSync(LASTMOD_FILE, lastmodJson(lastmod));
  fs.writeFileSync(path.join(PUBLIC, 'sitemap.xml'), sitemapXml(entries, lastmod));
  fs.writeFileSync(path.join(PUBLIC, 'robots.txt'), robotsTxt());
}

function langJs() {
  const data = {
    defaultLocale: BASE,
    fallback: CONFIG.fallback,
    locales: enabled().map((l) => ({ code: l.code, path: l.path, label: l.label, htmlLang: l.htmlLang, match: l.match, auto: l.auto, switchLabel: l.switchLabel })),
  };
  const tpl = read(path.join(HERE, 'lang.template.js'));
  return tpl.replace('__DATA__', JSON.stringify(data));
}
const writeLangJs = () => fs.writeFileSync(path.join(PUBLIC, 'lang.js'), langJs());

/* ----------------------------------------------------------------- 检查 */

function check() {
  const problems = [];
  // 版本更新时必须同时写首页状态和更新日志，避免再次漏记发行版本。
  const manifest = JSON.parse(read(path.resolve(ROOT, '../extension/manifest.json')));
  const latest = /data-release-version="([^"]+)"/.exec(read(pagePath('changelog.html')))?.[1];
  const advertised = /data-extension-version>v([^<]+)</.exec(read(pagePath('index.html')))?.[1];
  if (latest !== manifest.version || advertised !== manifest.version) {
    problems.push('首页与最新更新日志必须对应扩展版本 ' + manifest.version + '（版本号由构建写入首页，更新日志条目要手写；先跑 build:web）');
  }
  const anchor = releaseAnchor(manifest.version);
  if (!read(pagePath('changelog.html')).includes('id="' + anchor + '"')) problems.push('更新日志缺少 ' + anchor + ' 条目');
  for (const page of PAGES) {
    for (const [tag] of read(pagePath(page)).matchAll(/<a\b[^>]*\bdata-latest-release\b[^>]*>/g)) {
      if (!tag.includes('changelog.html#' + anchor)) problems.push(page + '：最新版本链接没有指向 ' + anchor + '（先跑 build:web）');
    }
  }
  const { catalog, index } = extract({ quiet: true });
  const sourceKeys = new Set(Object.keys(catalog));
  const pending = [];
  for (const loc of CONFIG.locales) {
    if (loc.code === BASE) continue;
    const file = catalogPath(loc.code);
    if (!fs.existsSync(file)) {
      // 没启用的语言还没开始翻译很正常，不当成错误
      if (loc.enabled) problems.push(loc.code + '：已启用但还没有 ' + path.relative(ROOT, file));
      else pending.push(loc.code);
      continue;
    }
    const cat = loadCatalog(loc.code);
    const keys = new Set(Object.keys(cat));
    const missing = [...sourceKeys].filter((k) => !keys.has(k));
    const orphan = [...keys].filter((k) => !sourceKeys.has(k));
    if (loc.enabled && missing.length) problems.push(loc.code + '：' + missing.length + ' 条中文段还没译（例：' + missing.slice(0, 3).map((k) => JSON.stringify(k).slice(0, 40)).join(' / ') + '）');
    if (orphan.length) problems.push(loc.code + '：' + orphan.length + ' 条译文已经没有对应中文（例：' + orphan.slice(0, 3).map((k) => JSON.stringify(k).slice(0, 40)).join(' / ') + '）');
    if (!loc.enabled) {
      const left = missing.length;
      if (left) console.log('未启用：' + loc.code + ' 还差 ' + left + ' 段（--translate ' + loc.code + ' 可补齐）');
      else console.log('未启用：' + loc.code + ' 已译完，把 i18n/locales.json 里的 enabled 改成 true 即可上线');
    }
  }
  if (pending.length) console.log('未启用：' + pending.join('、') + ' 还没开始翻译');
  const stale = [];
  for (const loc of enabled()) {
    if (loc.code === BASE) continue;
    const dir = path.join(PUBLIC, loc.path);
    for (const page of GEN_PAGES) {
      const file = path.join(dir, page);
      const html = read(pagePath(page));
      const edits = pruneNested(scan(html), html);
      const filled = applyEdits(html, edits, (e) => { const v = loadCatalog(loc.code)[e.key]; return typeof v === 'string' && v ? v : (e.kind === 'attr' ? e.key.slice(e.key.indexOf('|') + 1) : e.key); });
      const want = rewrite(filled, loc, page);
      if (!fs.existsSync(file) || read(file) !== want) stale.push(path.relative(ROOT, file));
    }
  }
  // 只比对、不写文件：--check 不能顺手把 lastmod 改成当天
  const entries = sitemapEntries();
  const lastmod = nextLastmod(entries);
  const generated = { 'public/sitemap.xml': sitemapXml(entries, lastmod), 'public/robots.txt': robotsTxt(), 'public/lang.js': langJs(), 'i18n/lastmod.json': lastmodJson(lastmod) };
  for (const [file, want] of Object.entries(generated)) {
    const at = path.join(ROOT, file);
    if (!fs.existsSync(at) || read(at) !== want) stale.push(file);
  }
  if (stale.length) problems.push('这些产物和中文源不一致，跑一次 npm run build:web：' + stale.join(', '));
  for (const p of PAGES) {
    const html = read(pagePath(p));
    if (!html.includes('data-locale=')) problems.push('public/' + p + '：<html> 上缺 data-locale');
    if (!html.includes('src="/lang.js"')) problems.push('public/' + p + '：缺 <script src="/lang.js">');
    if (!html.includes(ALT_START)) problems.push('public/' + p + '：缺 hreflang 块');
    if (!html.includes('data-lang-switcher')) problems.push('public/' + p + '：导航里缺语言切换器占位');
    // 切换器必须显式声明不翻译：否则浏览器翻译/翻译插件会把「日本語」这类语言名也译掉
    if (!/class="lang notranslate" translate="no"/.test(html)) problems.push('public/' + p + '：语言切换器缺 translate="no" / notranslate 标记');
  }
  if (problems.length) { console.error(problems.map((p) => '✗ ' + p).join('\n')); process.exitCode = 1; return; }
  console.log('✓ 多语言产物与中文源一致（' + sourceKeys.size + ' 段，' + enabled().length + ' 种语言）');
}

/* ------------------------------------------------------------- 覆盖率 */

/** 把所有段挖空之后，页面里不该再剩下中文（注释、脚本、SVG 除外）。漏掉的那几段会在这里露出来。 */
function coverage() {
  let bad = 0;
  for (const page of PAGES) {
    const html = read(pagePath(page));
    const edits = pruneNested(scan(html), html);
    const stripped = applyEdits(html, edits, () => '')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<svg[\s\S]*?<\/svg>/gi, ' ');
    const holes = [];
    for (const m of stripped.matchAll(/[^<>]*[\u3400-\u9FFF][^<>]*/g)) holes.push(norm(m[0]));
    if (holes.length) {
      bad += 1;
      console.log('✗ ' + page + '：还有 ' + holes.length + ' 处中文没被任何段覆盖');
      for (const h of holes.slice(0, 10)) console.log('    ' + h.slice(0, 90));
    } else {
      console.log('✓ ' + page + '：' + edits.length + ' 段，中文全部覆盖');
    }
  }
  if (bad) process.exitCode = 1;
}

/* --------------------------------------------------------------- 翻译 */

async function translate(code) {
  const loc = byCode(code);
  if (!loc) throw new Error('未知语言：' + code);
  const { catalog: source, index } = extract({ quiet: true });
  const cat = loadCatalog(code);
  const todo = Object.keys(source).filter((k) => !cat[k]);
  if (!todo.length) { console.log('✓ ' + code + ' 没有待翻译的段'); return; }
  const key = process.env.HUACI_TRANSLATE_KEY || process.env.OPENAI_API_KEY || process.env.DEEPSEEK_API_KEY;
  const useDeepSeek = !process.env.OPENAI_API_KEY && Boolean(process.env.DEEPSEEK_API_KEY);
  const baseUrl = process.env.HUACI_TRANSLATE_BASE || (useDeepSeek ? 'https://api.deepseek.com' : 'https://api.openai.com/v1');
  const model = process.env.HUACI_TRANSLATE_MODEL || (useDeepSeek ? 'deepseek-flash' : 'gpt-4o-mini');
  if (!key) {
    console.error('缺少 API Key：请设置 HUACI_TRANSLATE_KEY（或 OPENAI_API_KEY / DEEPSEEK_API_KEY）后重跑');
    console.error('待翻译 ' + todo.length + ' 段，可用 --extract 先看清单：' + path.relative(ROOT, catalogPath(BASE)));
    process.exitCode = 1;
    return;
  }
  console.log('用 ' + model + ' 翻译 ' + todo.length + ' 段 → ' + loc.label);

  // 键是整段中文 HTML，让模型原样回传键不可靠（长键容易被改写），所以按数组进出、用 id 对齐。
  const system = [
    '你在本地化一个 Chrome 扩展的产品官网，把中文页面文案翻译成 ' + loc.label + '。',
    '输入是 JSON 数组，每项 {"id": 数字, "kind": "标签名", "html": "中文原文"}。',
    '输出必须是 JSON 数组，长度与输入完全一致、顺序一致，每项 {"id": 同输入, "text": "译文"}；除这个数组外不要输出任何内容。',
    '规则：',
    '1. HTML 标签与属性原样保留（如 <span class="mono">chrome.storage.local</span>、<a class="link" href="...">）；标签不能增删，href/src 一个字符都不要改。kind 只表示上下文，不要按 kind 在译文外添加标签；',
    '2. 不翻译 OpenAI、ChatGPT、DeepSeek、DeepL、GitHub、Chrome、API Key、chrome.storage.local、URL 与代码；',
    '3. 产品名「划词」统一写作 Huaci，不要意译；完整名称「划词 – AI 翻译与双语阅读」写作「Huaci – 」加后半句的译文（英文为 Huaci – AI Translator & Bilingual Reader）；',
    '   「划词翻译」是功能名（在网页上选中文字后翻译），按意思译（英文为 Selection translation），不要写成 Huaci 翻译；只有单独的「划词」指产品时才写作 Huaci。',
    '4. 技术说明文语气，克制准确，不用感叹号；表格单元格保持简短；',
    '5. 只输出译文，不要解释。',
    '6. 严格保留版本号、金额、点数及数值；“即将上线”“计划”“尚未开放”必须保留其未发布含义，不能译成已经可用。',
    'HTML 标签里面的可见文字也必须翻译。text 必须是 html 的完整译文，不能返回 kind（例如 p、li）或摘要；除日语、繁体中文外，译文不得残留汉字。',
    ...(code === 'zh-Hant' ? ['7. 使用繁體中文字，不得混入簡體字。產品名稱寫作「劃詞」，完整名稱寫作「劃詞 – AI 翻譯與雙語閱讀」。'] : []),
  ].join('\n');

  const kindOf = (k) => (index[k] && index[k].kind === 'attr' ? k.slice(0, k.indexOf('|')) : index[k] && index[k].tag) || 'text';
  const markup = (s) => (s.match(/<\/?[a-zA-Z][^>]*>/g) || []).sort().join('\n');

  /** 一次请求：返回 id → 译文。模型漏 id 时按位置兜底。 */
  async function ask(items) {
    const res = await fetch(baseUrl + '/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
      body: JSON.stringify({
        model,
        ...(useDeepSeek ? { thinking: { type: 'disabled' } } : {}),
        temperature: 0,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: JSON.stringify(items) },
        ],
      }),
    });
    if (!res.ok) throw new Error('翻译接口返回 ' + res.status + '：' + (await res.text()).slice(0, 200));
    const data = await res.json();
    const text = String((data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '')
      .replace(/^```(?:json)?\s*/, '').replace(/\s*```$/, '').trim();
    let parsed;
    try { parsed = JSON.parse(text); } catch (err) { throw new Error('模型返回的不是 JSON：' + text.slice(0, 160)); }
    const list = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.items) ? parsed.items : null);
    if (!list) throw new Error('返回结构不对：' + text.slice(0, 160));
    const out = new Map();
    list.forEach((item, i) => {
      const value = typeof (item && item.text) === 'string' ? item.text : '';
      if (!value.trim()) return;
      const id = Number(item && item.id);
      const resolvedId = Number.isFinite(id) ? id : items[i]?.id;
      const original = items.find((entry) => entry.id === resolvedId);
      // 模型不能新增标签或改掉链接；不合格的段落留给下方逐条重试。
      if (!original || markup(original.html) !== markup(value)) return;
      if (value.trim() === original.kind) return;
      const sourceText = original.html.replace(/<[^>]*>/g, '').trim();
      const translatedText = value.replace(/<[^>]*>/g, '').trim();
      if (sourceText.length > 15 && translatedText.length < sourceText.length * 0.15) return;
      if (!loc.usesHan && CJK.test(value)) return;
      out.set(resolvedId, value);
    });
    return out;
  }

  const before = Object.keys(cat).length;
  const failed = [];
  for (let i = 0; i < todo.length; i += 20) {
    const batch = todo.slice(i, i + 20);
    const items = batch.map((k, id) => ({ id, kind: kindOf(k), html: source[k] }));
    let got = new Map();
    try { got = await ask(items); } catch (err) { console.warn('  ! 整批失败，改为逐条重试：' + err.message); }
    for (let j = 0; j < batch.length; j += 1) {
      const value = got.get(j);
      if (!value) continue;
      cat[batch[j]] = value;
    }
    // 整批没给的，逐条再要一次；还拿不到就记下来，最后一起报
    for (const k of batch.filter((x) => !cat[x])) {
      try {
        const one = await ask([{ id: 0, kind: kindOf(k), html: source[k] }]);
        if (one.get(0)) { cat[k] = one.get(0); continue; }
      } catch (err) { console.warn('  ! 单条重试失败：' + err.message); }
      failed.push(k);
    }
    saveCatalog(code, cat);
    console.log('  已写 ' + (Object.keys(cat).length - before) + '/' + todo.length + (failed.length ? '，仍缺 ' + failed.length : ''));
  }
  if (failed.length) {
    console.error('✗ 还有 ' + failed.length + ' 段没译上：' + failed.slice(0, 5).map((k) => JSON.stringify(k).slice(0, 40)).join(' / '));
    process.exitCode = 1;
    return;
  }
  console.log('✓ 已写入 i18n/' + code + '.json；把 locales.json 里的 enabled 改成 true 并跑一次 i18n/build.mjs 即可上线');
}

/* ---------------------------------------------------------------- 入口 */

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i === -1 ? null : (args[i + 1] || true); };

if (args.includes('--coverage')) {
  coverage();
} else if (args.includes('--check')) {
  check();
} else if (args.includes('--extract')) {
  extract();
  for (const p of PAGES) refreshBase(p);
} else if (flag('--translate')) {
  await translate(String(flag('--translate')));
} else if (flag('--locale')) {
  const loc = byCode(String(flag('--locale')));
  if (!loc) throw new Error('未知语言：' + flag('--locale'));
  extract();
  const missing = loc.code === BASE ? new Set() : buildLocale(loc);
  writeSitemap(); writeLangJs();
  console.log('✓ 生成 ' + loc.code + '（缺 ' + missing.size + ' 段）');
} else {
  extract();
  for (const p of PAGES) refreshBase(p);
  let missingTotal = 0;
  for (const loc of enabled()) {
    if (loc.code === BASE) continue;
    const missing = buildLocale(loc);
    missingTotal += missing.size;
    console.log('  生成 ' + loc.code + '：缺 ' + missing.size + ' 段');
  }
  writeSitemap(); writeLangJs();
  console.log('✓ 完成' + (missingTotal ? '（有 ' + missingTotal + ' 段未译，页面上会退回中文）' : ''));
}
