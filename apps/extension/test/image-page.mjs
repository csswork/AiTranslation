/** 图片翻译页：用假页面跑一遍，检测到位置时按文字形状盖，检测不了时按原来的矩形盖；导出、换坐标制式两条路都能走。 */
import fs from 'node:fs';
import assert from 'node:assert/strict';
const read = (path) => fs.readFileSync(new URL(`../src/${path}`, import.meta.url).pathname, 'utf8');
const load = (path) => new Function(read(path))();

// 页面要按顺序引入用到的脚本
{
  const html = read('image/image.html');
  const at = (name) => html.indexOf(`src="../lib/${name}"`);
  for (const name of ['requests.js', 'tiles.js', 'regions.js', 'image-render.js', 'text-lines.js', 'text-shapes.js']) {
    assert.ok(at(name) > 0 && at(name) < html.indexOf('src="image.js"'), `image.html 引入 ${name}`);
  }
}

const W = 600;
const H = 400;
/** 白底，三段字：两段挨着、一段远；字是空心方块。 */
const glyphs = [[60, 60, 6], [60, 100, 4], [60, 260, 5]].flatMap(([x, y, n]) => Array.from({ length: n }, (_, i) => [x + i * 33, y]));
const pixels = new Uint8ClampedArray(W * H * 4).fill(255);
for (const [gx, gy] of glyphs) {
  for (let y = 0; y < 28; y += 1) for (let x = 0; x < 28; x += 1) {
    if (x > 7 && x < 20 && y > 7 && y < 20) continue;
    pixels.set([0, 0, 0, 255], ((gy + y) * W + gx + x) * 4);
  }
}
class Node {
  constructor(tag = 'div') {
    Object.assign(this, { tag, children: [], dataset: {}, style: {}, handlers: {}, hidden: false, disabled: false, value: '', textContent: '', className: '', clientWidth: 100, clientHeight: 40, scrollWidth: 50, scrollHeight: 20 });
    this.classList = { toggle() {}, add() {}, remove() {} };
  }
  addEventListener(type, fn) { (this.handlers[type] ??= []).push(fn); }
  async fire(type, event = {}) { for (const fn of this.handlers[type] || []) await fn({ preventDefault() {}, target: this, ...event }); }
  appendChild(node) { this.children.push(node); return node; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  removeAttribute() {}
  querySelectorAll(selector) {
    const name = selector.replace('.', '');
    return this.children.flatMap((c) => (c instanceof Node ? [...(c.className.split(' ').includes(name) ? [c] : []), ...c.querySelectorAll(selector)] : []));
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}
class Canvas extends Node {
  constructor() { super('canvas'); this.ops = []; }
  getContext() {
    const canvas = this;
    return this.ctx ??= new Proxy({ canvas, measureText: (text) => ({ width: [...text].length * 10 }), createLinearGradient: () => ({ addColorStop() {} }),
      getImageData(x, y, w, h) {
        const out = new Uint8ClampedArray(w * h * 4);
        for (let r = 0; r < h; r += 1) out.set(pixels.subarray(((y + r) * W + x) * 4, ((y + r) * W + x + w) * 4), r * w * 4);
        return { data: out, width: w, height: h };
      } }, { get: (target, key) => (key in target ? target[key] : (...args) => { canvas.ops.push([key, ...args]); }) });
  }
  toDataURL() { return 'data:image/jpeg;base64,AA'; }
}
const nodes = {};
globalThis.document = {
  getElementById: (id) => (nodes[id] ??= new Node()),
  createElement: (tag) => (tag === 'canvas' ? new Canvas() : new Node(tag)),
  createComment: () => ({ comment: true }),
  head: new Node(),
  activeElement: null,
};
globalThis.window = { addEventListener() {} };
globalThis.requestAnimationFrame = (fn) => fn();
globalThis.Image = class { constructor() { Object.assign(this, { naturalWidth: W, naturalHeight: H }); } set src(_) { queueMicrotask(() => this.onload()); } };
globalThis.AITrI18n = { ready: Promise.resolve(), t: (text, args = []) => args.reduce((s, a, i) => s.replace(`$${i + 1}`, a), text) };
const settings = { provider: 'deepseek', target: 'zh', imageFill: 'auto', imageShape: 'rect', imageFillColor: '#ffffff' };
globalThis.AITrSettings = { normalize: (s) => ({ ...settings, ...s }), loadSettings: async () => settings, patchSettings: async () => settings, isHosted: () => false,
  supportsVision: () => true, targetList: () => [{ id: 'zh', label: '中文' }], providerList: () => [{ id: 'deepseek', label: 'DeepSeek' }], VISION_MODELS: { deepseek: ['vision-model'] } };
globalThis.AITrLang = { shouldOffer: (text) => /\p{L}/u.test(text) };
globalThis.AITrLook = { bindButton() {}, observeBar() {} };
globalThis.AITrRegionPicker = { STYLE: '', create: () => ({ regions: [], set() {}, clear() {} }) };
for (const name of ['tiles', 'regions', 'image-render', 'text-lines', 'text-shapes']) load(`lib/${name}.js`);

// 模型给的框整体偏下一行；读字回复按编号
const texts = ['標題是六個字換行四字', '遠處五個字'];
const boxes = [[100, 170, 440, 300], [100, 500, 380, 560]];
const quad = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([a, b]) => [a / W, b / H]);
const lines = [quad(52, 52, 212, 44), quad(52, 92, 146, 44), quad(52, 252, 178, 44)].map((q) => ({ quad: q }));
const asked = [];
globalThis.AITrProviders = {
  readImageText: async (options) => {
    asked.push(options);
    if (options.purpose === 'lines') return { blocks: ['標題是六個字', '換行四字', '遠處五個字'].map((text, i) => ({ id: i + 1, text })) };
    return { raw: '[]', scale: { x: 1000, y: 1000 }, blocks: texts.map((text, i) => {
      const [x0, y0, x1, y1] = boxes[i];
      return { text, rawBox: boxes[i], box: { x: x0 / 1000, y: y0 / 1000, w: (x1 - x0) / 1000, h: (y1 - y0) / 1000 } };
    }) };
  },
  normalizeBox: ([x0, y0, x1, y1], scale) => ({ x: x0 / scale.x, y: y0 / scale.y, w: (x1 - x0) / scale.x, h: (y1 - y0) / scale.y }),
  translateBatch: async ({ texts: list }) => list.map((text) => `译${text.length}`),
};
let detect = async () => ({ ok: true, lines });
const detected = [];
globalThis.AITrRequests = { request: async (message) => { detected.push(message); return detect(message); } };
const saved = [];
globalThis.AITrImageRender.toBlob = async (canvas) => { saved.push(canvas); return {}; };
globalThis.AITrImageRender.download = () => {};
globalThis.AITrImageRender.fileName = () => 'x.png';

load('image/image.js');
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
await tick();
nodes.scale.value = 'auto';
nodes.order.value = 'xyxy';
nodes.mode.value = 'both';
nodes.target.value = 'zh';
nodes.model.value = 'vision-model';
const open = async () => { nodes.url.value = 'https://example.test/a.png'; await nodes.url.fire('keydown', { key: 'Enter' }); await tick(); };
const go = async () => { await nodes.run.fire('click'); await tick(); await tick(); };
const words = (canvas) => canvas.ops.filter(([op]) => op === 'fillText').map(([, text]) => text).join('');

/* 检测到位置：译文画在一层画布上，框是文字实际所在的地方 */
await open();
await go();
assert.equal(nodes.error.hidden, true, nodes.errorText.textContent);
assert.deepEqual(detected.map((m) => m.type), ['detect-text'], '只有检测经 service worker');
assert.deepEqual(asked.map((o) => o.purpose), [undefined, 'lines'], '读字由本页直接请求');
assert.equal(asked[1].model, 'vision-model', '用页面上选的模型');
const layer = nodes.overlay.querySelector('.layer');
assert.ok(layer, '按文字形状盖');
assert.equal(words(layer), '译10译5');
assert.equal(nodes.overlay.querySelectorAll('.fill').length, 0, '不再盖矩形');
const [first] = nodes.overlay.querySelectorAll('.box');
assert.ok(parseFloat(first.style.top) < 15, `框在字上，不是模型给的偏下的位置：${first.style.top}`);
assert.equal(first.title, '译10');
assert.equal(nodes.blocks.children.length, 2, '右边的列表照旧');

/* 换背景：重画这一层；导出：和预览同一份 */
nodes.fill.value = 'black';
const before = layer.ops.length;
await nodes.fill.fire('change');
assert.ok(layer.ops.length > before);
await nodes.save.fire('click');
await tick();
assert.equal(words(saved[0]), '译10译5', '导出的图带译文');
/* 换坐标制式：本地重算，仍按形状盖 */
await nodes.scale.fire('change');
assert.ok(nodes.overlay.querySelector('.layer'));
assert.equal(asked.length, 2, '不重新请求');

/* 检测不了（Firefox、出错）：和以前一样按模型的框盖矩形 */
for (const fail of [async () => ({ ok: false, error: 'detect_unsupported' }), async () => { throw new Error('port closed'); }]) {
  detect = fail;
  await open();
  await go();
  assert.equal(nodes.error.hidden, true);
  assert.equal(nodes.overlay.querySelector('.layer'), null);
  assert.deepEqual(nodes.overlay.querySelectorAll('.fill').map((n) => n.textContent), ['译10', '译5']);
  assert.equal(parseFloat(nodes.overlay.querySelectorAll('.box')[0].style.top).toFixed(1), '25.5', '框还是模型给的');
  saved.length = 0;
  await nodes.save.fire('click');
  await tick();
  assert.equal(words(saved[0]), '译10译5');
}
console.log('✓ 图片翻译页：检测到位置时按文字形状盖，检测不了时按原来的矩形盖，导出与预览一致');
process.exit(0);
