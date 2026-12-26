/** 文字检测：第三方文件未被改动、后处理、模型能在自带的运行库上跑、消息只收本机图片。 */
import fs from 'node:fs';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const src = new URL('../src/', import.meta.url);
const read = (path) => fs.readFileSync(new URL(path, src));

const HASHES = {
  'vendor/onnxruntime/ort.wasm.mjs': 'fymTGHQg/hBdk7hYf5pnJRTDrP6rk0SFN39xrx43Zu8=',
  'vendor/onnxruntime/ort-wasm-simd-threaded.mjs': 'MO0LXNEYLt6TH+pEivtWfU3HBeyVevCfEIor5fdw2sM=',
  'vendor/onnxruntime/ort-wasm-simd-threaded.wasm': 'S4hMIDsPpI0Fe+MzLGVRP/hao8W93WlGrMD6t+zaAB0=',
  'vendor/pp-ocr/inference.onnx': Buffer.from('a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d', 'hex').toString('base64'),
};
for (const [path, hash] of Object.entries(HASHES)) assert.equal(createHash('sha256').update(read(path)).digest('base64'), hash, `${path} 与上游一致`);

const { inputSize, toTensor, decode } = await import(new URL('offscreen/text-detect-core.mjs', src));
assert.deepEqual(inputSize(1170, 2532), { w: 448, h: 960 });
assert.deepEqual(inputSize(300, 200), { w: 288, h: 192 }, '小图不放大');
assert.deepEqual(inputSize(10, 2000), { w: 32, h: 960 }, '极窄的图至少 32');
{
  const t = toTensor(Uint8ClampedArray.of(255, 0, 0, 255), 1, 1);
  assert.ok(t[0] < 0 && t[1] < 0 && t[2] > 2, '通道按 BGR 排');
}
{
  // 一条横的、一条斜的、一个碎点、一片不够确定的
  const w = 200;
  const h = 100;
  const prob = new Float32Array(w * h);
  for (let y = 20; y < 30; y += 1) for (let x = 20; x < 120; x += 1) prob[y * w + x] = 0.9;
  for (let i = 0; i < 60; i += 1) for (let k = 0; k < 9; k += 1) prob[(45 + Math.round(i * 0.5) + k) * w + 130 + i] = 0.9;
  prob[90 * w + 5] = 0.9;
  for (let y = 60; y < 70; y += 1) for (let x = 20; x < 60; x += 1) prob[y * w + x] = 0.4;
  const lines = decode(prob, w, h);
  assert.equal(lines.length, 2, '碎点和不够确定的不算');
  const flat = lines[0].quad.map(([x, y]) => [x * w, y * h]);
  const xs = flat.map((p) => p[0]);
  const ys = flat.map((p) => p[1]);
  assert.ok(Math.min(...xs) < 20 && Math.max(...xs) > 120 && Math.min(...ys) < 20 && Math.max(...ys) > 30, '外扩回文字的大小');
  assert.ok(Math.max(...ys) - Math.min(...ys) < 30);
  const [a, b, c] = lines[1].quad.map(([x, y]) => [x * w, y * h]);
  const angles = [[a, b], [b, c]].map(([p, q]) => Math.abs(Math.atan((q[1] - p[1]) / (q[0] - p[0] || 1e-9))));
  assert.ok(angles.some((v) => Math.abs(v - Math.atan(0.5)) < 0.08), '斜的字给斜的框');
}
{
  // 模型 + 运行库真的跑一次：空白图没有字，一行方块字有
  const ort = await import(new URL('vendor/onnxruntime/ort.wasm.mjs', src));
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmBinary = new Uint8Array(read('vendor/onnxruntime/ort-wasm-simd-threaded.wasm')).buffer;
  const session = await ort.InferenceSession.create(new Uint8Array(read('vendor/pp-ocr/inference.onnx')), { executionProviders: ['wasm'] });
  const run = async (data, w, h) => {
    const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', toTensor(data, w, h), [1, 3, h, w]) });
    return decode(out[session.outputNames[0]].data, w, h);
  };
  const w = 320;
  const h = 160;
  const data = new Uint8ClampedArray(w * h * 4).fill(255);
  assert.deepEqual(await run(data, w, h), []);
  const fill = (x, y, ww, hh) => { for (let yy = y; yy < y + hh; yy += 1) for (let xx = x; xx < x + ww; xx += 1) data.set([0, 0, 0, 255], (yy * w + xx) * 4); };
  for (let i = 0; i < 8; i += 1) { // 一排「E」「H」
    const x = 40 + i * 28;
    fill(x, 60, 4, 28);
    if (i % 2) { fill(x + 14, 60, 4, 28); fill(x, 72, 18, 4); } else for (const y of [60, 72, 84]) fill(x, y, 18, 4);
  }
  const lines = await run(data, w, h);
  assert.ok(lines.length >= 1, '认得出一行字');
  const all = lines.flatMap((l) => l.quad);
  assert.ok(Math.min(...all.map((p) => p[0])) * w <= 44 && Math.max(...all.map((p) => p[0])) * w >= 250, '框住整行');
}
{
  // offscreen 入口：只收 service worker 发来的；Worker 出错时每个等着的请求都有回复；闲置后关掉
  let listener;
  const workers = [];
  const timers = [];
  class Worker { constructor(url) { this.url = url; this.sent = []; workers.push(this); } postMessage(m) { this.sent.push(m); } terminate() { this.dead = true; } }
  vm.runInNewContext(read('offscreen/text-detect.js').toString(), { Worker, Map, String,
    setTimeout: (fn) => timers.push(fn), clearTimeout: () => {},
    chrome: { runtime: { id: 'me', getURL: (p) => p, onMessage: { addListener: (fn) => { listener = fn; } } } } });
  const message = { target: 'offscreen', type: 'text-detect', image: 'data:', frame: { w: 1, h: 1 } };
  assert.equal(listener(message, { id: 'me', tab: { id: 1 } }, () => {}), false, '网页里的脚本不能直接叫它');
  assert.equal(listener({ ...message, type: 'video-stop' }, { id: 'me' }, () => {}), false);
  assert.equal(workers.length, 0);
  const replies = [];
  assert.equal(listener(message, { id: 'me' }, (r) => replies.push(r)), true);
  listener(message, { id: 'me' }, (r) => replies.push(r));
  assert.equal(workers.length, 1, '共用一个 Worker');
  workers[0].onmessage({ data: { id: workers[0].sent[1].id, ok: true, lines: [1] } });
  assert.deepEqual(JSON.parse(JSON.stringify(replies)), [{ ok: true, lines: [1] }]);
  workers[0].onerror({ message: 'boom' });
  assert.equal(replies[1].ok, false);
  assert.equal(workers[0].dead, true);
  listener(message, { id: 'me' }, (r) => replies.push(r));
  assert.equal(workers.length, 2, '出错后重新开');
  workers[1].onmessage({ data: { id: workers[1].sent[0].id, ok: true, lines: [] } });
  timers.at(-1)();
  assert.equal(workers[1].dead, true, '闲置后关掉');
}
const manifest = JSON.parse(fs.readFileSync(new URL('../manifest.json', src)));
assert.match(manifest.content_security_policy.extension_pages, /^script-src 'self' 'wasm-unsafe-eval'; object-src 'self'$/, '只多放开 wasm，不放开远程脚本与 eval');
console.log('✓ 第三方文件未改动，模型在自带的运行库上能跑，消息与闲置关闭');
