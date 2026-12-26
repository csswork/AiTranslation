/**
 * 文字检测的 Worker：在本机跑 PP-OCRv5 mobile det，图片不离开浏览器。
 * 单独放在 Worker 里：推理要零点几秒，不能卡住同一个 offscreen 文档里的实时字幕；闲下来整个关掉才能还回内存。
 */
import * as ort from '../vendor/onnxruntime/ort.wasm.mjs';
import { inputSize, toTensor, decode } from './text-detect-core.mjs';

// 单线程：不需要跨源隔离，实测一张图 0.1–0.35 秒
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = new URL('../vendor/onnxruntime/', import.meta.url).href;

let session = null;
const model = () => (session ??= ort.InferenceSession.create(
  new URL('../vendor/pp-ocr/inference.onnx', import.meta.url).href, { executionProviders: ['wasm'] }));

/** @param frame 原图内容在送检的正方形里所占的比例：补白不用检测 */
async function detect({ image, frame }) {
  const bitmap = await createImageBitmap(await (await fetch(image)).blob());
  try {
    const cw = Math.max(1, Math.round(bitmap.width * frame.w));
    const ch = Math.max(1, Math.round(bitmap.height * frame.h));
    const { w, h } = inputSize(cw, ch);
    const ctx = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, cw, ch, 0, 0, w, h);
    const input = new ort.Tensor('float32', toTensor(ctx.getImageData(0, 0, w, h).data, w, h), [1, 3, h, w]);
    const ses = await model();
    const output = await ses.run({ [ses.inputNames[0]]: input });
    return decode(output[ses.outputNames[0]].data, w, h);
  } finally {
    bitmap.close();
  }
}

self.onmessage = async ({ data }) => {
  try {
    self.postMessage({ id: data.id, ok: true, lines: await detect(data) });
  } catch (err) {
    self.postMessage({ id: data.id, ok: false, error: String(err?.message || err) });
  }
};
