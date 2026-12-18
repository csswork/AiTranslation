import fs from 'node:fs';
import assert from 'node:assert/strict';

const ROOT = new URL('..', import.meta.url).pathname;
new Function(fs.readFileSync(`${ROOT}/src/lib/hover.js`, 'utf8'))();
const { KEYS, DEFAULT_KEY, createTap, blockOf, paragraphAt, tidy } = globalThis.AITrHover;

/* ---------------------------------------------------------------- 轻点判断 */

const key = (name, extra = {}) => ({
  key: name, repeat: false,
  altKey: name === 'Alt', ctrlKey: name === 'Control', shiftKey: name === 'Shift', metaKey: name === 'Meta',
  ...extra,
});

{
  const tap = createTap();
  tap.down(key('Alt'), 'Alt');
  assert.equal(tap.up(key('Alt', { altKey: false }), 'Alt'), true, '单独轻点 Alt 算一次');

  tap.down(key('Alt'), 'Alt');
  tap.down(key('c', { altKey: true }), 'Alt');
  assert.equal(tap.up(key('Alt', { altKey: false }), 'Alt'), false, 'Alt + C 不算');

  tap.down(key('Control'), 'Control');
  tap.down(key('Control', { repeat: true }), 'Control');
  tap.down(key('Control', { repeat: true }), 'Control');
  assert.equal(tap.up(key('Control', { ctrlKey: false }), 'Control'), true, '按住时的重复 keydown 不打断');

  tap.down(key('Control'), 'Control');
  tap.cancel(); // 中间点了鼠标（Ctrl + 点击在新标签页打开链接）
  assert.equal(tap.up(key('Control', { ctrlKey: false }), 'Control'), false, '按住时点了鼠标不算');

  tap.down(key('Shift', { altKey: true }), 'Shift');
  assert.equal(tap.up(key('Shift'), 'Shift'), false, '已经按着别的修饰键时不算');

  tap.down(key('Alt'), 'Control');
  assert.equal(tap.up(key('Alt'), 'Control'), false, '不是设定的键不算');

  tap.down(key('Alt'), 'off');
  assert.equal(tap.up(key('Alt'), 'off'), false, '关闭时什么都不算');

  assert.equal(tap.up(key('Alt'), 'Alt'), false, '没有按下过的松开不算');
}

/* ---------------------------------------------------------------- 找段落 */

/** 最小的假 DOM：没有 getComputedStyle，按标签名判断行内元素。 */
function wire(node, children) {
  node.childNodes = children;
  for (const child of children) child.parentNode = node;
  return node;
}
const text = (value) => ({ nodeType: 3, nodeValue: value, parentNode: null, get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; } });
const el = (localName, ...children) => wire({
  nodeType: 1, localName, parentNode: null, ownerDocument: null,
  get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; },
}, children);

{
  // 普通段落：行内标签不断开，整段都是
  const read = text('Read the ');
  const docs = text('docs');
  const p = el('p', read, el('a', docs), text(' first.'));
  el('article', p, el('p', text('Next.')));
  assert.equal(blockOf(docs), p, '从链接里的文字走到段落');
  const found = paragraphAt(docs);
  assert.equal(found.block, p);
  assert.equal(found.whole, true);
  assert.equal(found.nodes.length, 3);
}

{
  // 列表项里有嵌套列表：只取列表项自己的文字
  const own = text('Parent item ');
  const bold = el('b', text('bold'));
  const nested = el('ul', el('li', text('Child')));
  const li = el('li', own, bold, nested);
  el('ul', li);
  const found = paragraphAt(own);
  assert.equal(found.block, li);
  assert.equal(found.whole, false, '嵌套列表不算进来');
  assert.deepEqual(found.nodes, [own, bold]);
}

{
  // 帖子里文字和块级元素混排：按块级子元素断开，<br> 不断开
  const first = text('Line one');
  const second = text('Line two');
  const quote = el('blockquote', text('Quoted'));
  const after = text('Reply text');
  const post = el('div', first, el('br'), second, quote, after);
  el('body', post);
  assert.deepEqual(paragraphAt(second).nodes.length, 3, '<br> 两边是同一段');
  assert.equal(paragraphAt(first).nodes.at(-1), second);
  assert.deepEqual(paragraphAt(after).nodes, [after], '引用块后面的文字自成一段');
}

{
  // 扩展插进去的译文不算进来，也不会把一段断开
  const ours = el('huaci-hover');
  const a = text('Alpha');
  const b = text('Beta');
  const p = el('p', a, ours, b);
  el('div', p);
  const found = paragraphAt(a, (node) => node === ours);
  assert.deepEqual(found.nodes, [a, b]);
  assert.equal(found.whole, true);
}

{
  // 直接给块级元素（网页组件里拿不到文字节点时）：就是这个元素的全部内容
  const p = el('p', text('Inside a shadow root'));
  el('div', p);
  const found = paragraphAt(p);
  assert.equal(found.block, p);
  assert.equal(found.whole, true);
}

assert.equal(tidy('  Hello   world \n\n\n  next\tline  \n'), 'Hello world\n\nnext line', '收拢空白，最多留一个空行');
assert.equal(tidy(''), '');

/* ---------------------------------------------------------------- 设置与接线 */

globalThis.AITrLanguages = { browserTarget: () => 'en', match: () => '', LANGUAGES: {} };
globalThis.AITrI18n = { t: (s) => s, k: (s) => s };
new Function(fs.readFileSync(`${ROOT}/src/lib/settings.js`, 'utf8'))();
const S = globalThis.AITrSettings;
assert.equal(S.normalize({}).hoverKey, DEFAULT_KEY, '默认开启，用 Alt');
for (const value of KEYS) assert.equal(S.normalize({ hoverKey: value }).hoverKey, value);
assert.equal(S.normalize({ hoverKey: 'Meta' }).hoverKey, DEFAULT_KEY, '不认识的键回到默认');

const manifest = JSON.parse(fs.readFileSync(`${ROOT}/manifest.json`, 'utf8'));
const main = manifest.content_scripts.find((entry) => entry.js.includes('src/content/hover.js'));
assert.ok(main, '悬停翻译随常驻内容脚本加载');
assert.ok(main.js.indexOf('src/lib/hover.js') < main.js.indexOf('src/content/hover.js'), 'lib 在内容脚本之前');
for (const dep of ['src/lib/settings.js', 'src/lib/requests.js', 'src/lib/lang.js']) {
  assert.ok(main.js.indexOf(dep) < main.js.indexOf('src/content/hover.js'), `${dep} 先加载`);
}

const options = fs.readFileSync(`${ROOT}/src/options/options.html`, 'utf8');
for (const value of KEYS) assert.ok(options.includes(`<option value="${value}">`), `设置页能选 ${value}`);
assert.ok(options.includes('href="#hoverSection"') && options.includes('id="hoverSection"'), '设置页目录有悬停翻译');

const source = fs.readFileSync(`${ROOT}/src/content/hover.js`, 'utf8');
assert.ok(source.includes("surface: 'page'"), '用量与区域翻译同归 page，不新增后台 surface');
assert.ok(!/innerHTML|insertAdjacentHTML/.test(source), '译文只用 textContent 写入');

console.log('悬停翻译 ok');
