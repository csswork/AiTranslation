/**
 * 文字检测的预处理与后处理（PP-OCRv5 mobile det，DBNet）。纯计算，不碰 DOM 与 wasm，便于单独测试。
 * 参数取自模型仓库的 inference.yml。
 */

/** 送进模型的长边。960 是模型的默认值：评测里 15 像素的小字也认得出，1280 慢近一倍、没有更准。 */
export const LONG_SIDE = 960;
/** 概率大于它的像素算文字。 */
const THRESH = 0.3;
/** 一片像素的平均概率低于它的丢掉。 */
const BOX_THRESH = 0.6;
/** 模型认的是收缩过的文字芯，外扩回原来的大小。 */
const UNCLIP = 1.5;
/** 小于这么多格的碎点不算。 */
const MIN_CELLS = 6;

/** 模型输入的尺寸：长边不超过 LONG_SIDE（小图不放大），两边都是 32 的倍数。 */
export function inputSize(width, height, longSide = LONG_SIDE) {
  const scale = Math.min(1, longSide / Math.max(width, height));
  const round = (v) => Math.max(32, Math.round((v * scale) / 32) * 32);
  return { w: round(width), h: round(height) };
}

/** RGBA 像素 → 模型输入。模型按 BGR 训练，均值与方差也按这个顺序。 */
export function toTensor(data, w, h) {
  const n = w * h;
  const out = new Float32Array(3 * n);
  for (let i = 0; i < n; i += 1) {
    const p = i * 4;
    out[i] = (data[p + 2] / 255 - 0.485) / 0.229;
    out[n + i] = (data[p + 1] / 255 - 0.456) / 0.224;
    out[2 * n + i] = (data[p] / 255 - 0.406) / 0.225;
  }
  return out;
}

/** 凸包（单调链）。 */
function hull(points) {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list) => {
    const r = [];
    for (const v of list) {
      while (r.length > 1 && cross(r[r.length - 2], r[r.length - 1], v) <= 0) r.pop();
      r.push(v);
    }
    r.pop();
    return r;
  };
  return [...half(p), ...half([...p].reverse())];
}

/** 面积最小的外接矩形（可以倾斜）：u 是一条边的方向，x0..x1、y0..y1 是沿这个方向和垂直方向的范围。 */
function minRect(points) {
  const h = hull(points);
  let best = null;
  for (let i = 0; i < h.length; i += 1) {
    const a = h[i];
    const b = h[(i + 1) % h.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const u = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (const [px, py] of h) {
      const s = px * u[0] + py * u[1];
      const t = py * u[0] - px * u[1];
      x0 = Math.min(x0, s);
      x1 = Math.max(x1, s);
      y0 = Math.min(y0, t);
      y1 = Math.max(y1, t);
    }
    const area = (x1 - x0) * (y1 - y0);
    if (!best || area < best.area) best = { area, u, x0, x1, y0, y1 };
  }
  return best;
}

/**
 * 概率图 → 一行行文字。
 * @returns {Array<{quad: number[][], score: number}>} quad 是四个角（顺着一条边绕一圈），0-1 相对坐标
 */
export function decode(prob, w, h) {
  const seen = new Uint8Array(w * h);
  const stack = [];
  const lines = [];
  for (let start = 0; start < w * h; start += 1) {
    if (seen[start] || !(prob[start] > THRESH)) continue;
    seen[start] = 1;
    stack.push(start);
    let sum = 0;
    let count = 0;
    const edge = [];
    while (stack.length) {
      const i = stack.pop();
      const x = i % w;
      const y = (i / w) | 0;
      sum += prob[i];
      count += 1;
      let border = false;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) { border = true; continue; }
          const j = ny * w + nx;
          if (!(prob[j] > THRESH)) border = true;
          else if (!seen[j]) { seen[j] = 1; stack.push(j); }
        }
      }
      if (border) edge.push([x, y], [x + 1, y], [x, y + 1], [x + 1, y + 1]);
    }
    const score = sum / count;
    if (count < MIN_CELLS || score < BOX_THRESH) continue;
    const r = minRect(edge);
    const rw = r.x1 - r.x0;
    const rh = r.y1 - r.y0;
    if (Math.min(rw, rh) < 3) continue;
    const grow = (rw * rh * UNCLIP) / (2 * (rw + rh));
    const corner = (s, t) => [(s * r.u[0] - t * r.u[1]) / w, (s * r.u[1] + t * r.u[0]) / h];
    lines.push({
      score,
      quad: [
        corner(r.x0 - grow, r.y0 - grow), corner(r.x1 + grow, r.y0 - grow),
        corner(r.x1 + grow, r.y1 + grow), corner(r.x0 - grow, r.y1 + grow),
      ],
    });
  }
  return lines;
}
