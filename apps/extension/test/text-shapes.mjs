import fs from 'node:fs';
import assert from 'node:assert/strict';
const load = (path) => new Function(fs.readFileSync(new URL(path, import.meta.url).pathname, 'utf8'))();
load('../src/lib/image-render.js');
load('../src/lib/text-shapes.js');
const S = globalThis.AITrTextShapes;

/** 白底画布：rects 是黑色笔画（像素坐标），返回只实现 getImageData 的假 ctx。 */
function canvas(width, height, rects) {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (const [x, y, w, h] of rects) {
    for (let yy = y; yy < y + h; yy += 1) {
      for (let xx = x; xx < x + w; xx += 1) data.set([0, 0, 0, 255], (yy * width + xx) * 4);
    }
  }
  return {
    getImageData(x, y, w, h) {
      const out = new Uint8ClampedArray(w * h * 4);
      for (let row = 0; row < h; row += 1) out.set(data.subarray(((y + row) * width + x) * 4, ((y + row) * width + x + w) * 4), row * w * 4);
      return { data: out };
    },
  };
}

/** 一行「字」：每个字 size×size，字间距 gap。 */
const line = (x, y, count, size = 20, gap = 6) => Array.from({ length: count }, (_, i) => [x + i * (size + gap), y, size, size]);

function inside(poly, x, y) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}
const inShape = (shape, x, y) => shape.polygons.some((poly) => inside(poly, x, y));

const W = 600;
const H = 400;
// 第一块：三行，长短不一（左对齐的段落），右下角空着——矩形会把空角也盖进去
const first = [...line(40, 40, 8), ...line(40, 70, 5), ...line(40, 100, 2)];
// 第二块紧挨着第一块的空角，模型给的框和第一块的框互相压住
const second = [...line(160, 105, 6), ...line(160, 135, 6)];
const ctx = canvas(W, H, [...first, ...second]);
const rel = (x, y, w, h) => ({ x: x / W, y: y / H, w: w / W, h: h / H });
const blocks = [
  // 原文的字数与图上的字数一致：字号的估计值按它算
  { text: '第'.repeat(15), box: rel(35, 35, 215, 95) },
  { text: '二'.repeat(12), box: rel(150, 95, 170, 70) },
];
const { shapes, small } = S.findShapes(ctx, W, H, blocks);
assert.equal(small, 0);
assert.equal(shapes.length, 2);
assert.deepEqual(shapes.map((s) => s.text[0]), ['第', '二']);
for (const shape of shapes) {
  assert.equal(shape.fallback, false, '读得到像素时按笔画勾形状');
  assert.equal(shape.polygons.length, 1, '同一块的几行连成一片');
  assert.ok(shape.polygons[0].length > 4, '不是矩形');
}
// 每个字的中心都在自己那块的形状里
for (const [x, y, w, h] of first) assert.ok(inShape(shapes[0], (x + w / 2) / W, (y + h / 2) / H));
for (const [x, y, w, h] of second) assert.ok(inShape(shapes[1], (x + w / 2) / W, (y + h / 2) / H));
// 两块没有重叠
for (let y = 0; y < H; y += 2) {
  for (let x = 0; x < W; x += 2) {
    assert.ok(!(inShape(shapes[0], x / W, y / H) && inShape(shapes[1], x / W, y / H)), `(${x},${y}) 同时落在两块里`);
  }
}
// 第一块右下角的空白不在形状里（矩形就会盖住）
assert.ok(!inShape(shapes[0], 140 / W, 115 / H));
console.log('✓ 按笔画勾出不规则多边形，相互压住的两块分开、不重叠');

/* ---- 小字丢掉 ---- */
const tiny = canvas(W, H, [...first, ...line(400, 300, 6, 4, 2)]);
const withTiny = S.findShapes(tiny, W, H, [blocks[0], { text: 'tiny©', box: rel(398, 298, 40, 8) }]);
assert.equal(withTiny.small, 1);
assert.deepEqual(withTiny.shapes.map((s) => s.text[0]), ['第']);
console.log('✓ 字不到图片短边 1% 的小字丢掉');

/* ---- 周围满是细碎纹理（树林、星空）时，字号不被拉小，正常大小的字不当小字丢掉 ---- */
{
  const specks = [];
  for (let y = 0; y < H - 2; y += 7) for (let x = 0; x < W - 2; x += 7) {
    if (x > 30 && x < 260 && y > 30 && y < 130) continue; // 对话框里是白的
    specks.push([x, y, 2, 2]);
  }
  const noisy = canvas(W, H, [...first, ...specks]);
  const found = S.findShapes(noisy, W, H, [blocks[0]]);
  assert.equal(found.small, 0, '正常大小的字不能因为周围的纹理被当成小字');
  assert.equal(found.shapes.length, 1);
  assert.equal(found.shapes[0].fallback, false, '按笔画勾形状，不退回模型的矩形');
  assert.ok(found.shapes[0].glyph * H >= 15, `字号按框里的字量：${found.shapes[0].glyph * H}`);
  for (const [x, y, w, h] of first) assert.ok(inShape(found.shapes[0], (x + w / 2) / W, (y + h / 2) / H));
  console.log('✓ 周围有细碎纹理时字号仍按框里的字量，不误判成小字');
}

/* ---- 文字框的边框不算字：铺底色不能把边框盖掉 ---- */
{
  const frame = [[30, 30, 260, 2], [30, 128, 260, 2], [30, 30, 2, 100], [288, 30, 2, 100]];
  const framed = canvas(W, H, [...first.filter(([, y]) => y < 100), ...frame]);
  const found = S.findShapes(framed, W, H, [{ text: '框'.repeat(13), box: rel(38, 38, 200, 60) }]);
  assert.equal(found.shapes.length, 1);
  const bounds = found.shapes[0].bounds;
  assert.ok(bounds.x * W > 31 && (bounds.x + bounds.w) * W < 289, `形状不含边框：${bounds.x * W}-${(bounds.x + bounds.w) * W}`);
  console.log('✓ 文字框的边框不勾进形状');
}

/* ---- 字号按行高量，对齐方式按各行的起止位置判断 ---- */
{
  // 三行左对齐、长短不一的「字」（20 像素见方），外加一列很细的注音
  const ruby = Array.from({ length: 4 }, (_, i) => [262, 40 + i * 8, 5, 5]);
  const page = canvas(W, H, [...first, ...ruby]);
  const text = '第'.repeat(15);
  const [shape] = S.findShapes(page, W, H, [{ text, box: rel(35, 35, 215, 95) }]).shapes;
  const em = shape.glyph * H;
  assert.ok(em > 18 && em < 26, `字号接近 20/0.92：${em}`);
  assert.equal(shape.lines, 3);
  assert.equal(shape.align, 'left', '各行起点对齐、终点参差：左对齐');
  assert.ok(shape.background && shape.background.r > 240, '底色取文字自己的底色');
  // 估计值：15 个字、215×95 的框
  const prior = S.priorEm(text, { x: 0, y: 0, w: 215, h: 95 });
  assert.ok(prior.em > 25 && prior.em < 40 && prior.chars === 15);
  assert.equal(S.isCjk('明日の試験'), true);
  assert.equal(S.isCjk('NOT SINCE THE STORM'), false);
  console.log('✓ 字号按行高量、对齐方式按行的起止判断、底色取文字自己的');
}

/* ---- 文字的气泡跨在两种底色上：气泡外面的色块不勾进形状 ---- */
{
  const data = (() => {
    const c = canvas(W, H, []);
    return c;
  })();
  // 下半张图是深色的「草地」，白色气泡（矩形）压在分界线上，字在气泡里
  const raw = new Uint8ClampedArray(W * H * 4).fill(255);
  const paint = (x0, y0, w, h, v) => { for (let y = y0; y < y0 + h; y += 1) for (let x = x0; x < x0 + w; x += 1) raw.set([v[0], v[1], v[2], 255], (y * W + x) * 4); };
  paint(0, 200, W, 200, [90, 140, 80]);
  paint(100, 150, 300, 110, [255, 255, 255]);
  for (const [x, y, w, h] of line(130, 180, 9)) paint(x, y, w, h, [0, 0, 0]);
  for (const [x, y, w, h] of line(130, 212, 6)) paint(x, y, w, h, [0, 0, 0]);
  const ctx2 = { getImageData(x, y, w, h) { const out = new Uint8ClampedArray(w * h * 4); for (let r = 0; r < h; r += 1) out.set(raw.subarray(((y + r) * W + x) * 4, ((y + r) * W + x + w) * 4), r * w * 4); return { data: out }; } };
  const [shape] = S.findShapes(ctx2, W, H, [{ text: '字'.repeat(15), box: rel(120, 170, 250, 70) }]).shapes;
  assert.equal(shape.fallback, false);
  const b = shape.bounds;
  assert.ok(b.x * W >= 100 && (b.x + b.w) * W <= 400 && b.y * H >= 150 && (b.y + b.h) * H <= 260, `形状留在气泡里：${[b.x * W, b.y * H, b.w * W, b.h * H].map(Math.round)}`);
  assert.ok(shape.background.r > 240 && shape.background.g > 240, '底色是气泡的白色，不是草地的颜色');
  console.log('✓ 气泡跨在两种底色上时形状不漏到气泡外，底色取气泡里的');
}

/* ---- 模型的框太松（框住整个气泡）：仍按笔画勾形状，字号按字量，不按框估 ---- */
{
  // 竖排一列 4 个字（40 像素见方），模型的框却有 220×300，字只占框的一成多
  const column = Array.from({ length: 4 }, (_, i) => [200, 100 + i * 46, 40, 40]);
  const page = canvas(W, H, column);
  const loose = { text: 'あ\nは〜い', box: rel(100, 50, 220, 300), vertical: true };
  const [shape] = S.findShapes(page, W, H, [loose]).shapes;
  assert.equal(shape.fallback, false, '框太松不等于笔画分析失败');
  const em = shape.glyph * H;
  assert.ok(em > 38 && em < 50, `字号按字量（约 40/0.92），不按大框估：${em}`);
  const b = shape.bounds;
  assert.ok(b.x * W > 180 && (b.x + b.w) * W < 260, `形状贴着这一列字，不是模型的大框：${[b.x * W, b.w * W].map(Math.round)}`);
  for (const [x, y, w, h] of column) assert.ok(inShape(shape, (x + w / 2) / W, (y + h / 2) / H));

  // 同样大的框里只抓到一条细笔画（美术字的一角）：对不上字数，退回模型的框
  const sliver = canvas(W, H, [[120, 60, 6, 60]]);
  const [weak] = S.findShapes(sliver, W, H, [{ text: 'ドドド', box: rel(100, 50, 220, 300), vertical: true }]).shapes;
  assert.equal(weak.fallback, true);
  console.log('✓ 模型的框太松时仍按笔画勾形状、按字量定字号；只抓到细笔画时退回模型的框');
}

/* ---- 照片上的字幕：中间几个字和画面连成一片被当成画面丢掉时，用紧贴文字的模型框补上 ---- */
{
  const words = line(100, 200, 12);
  // 从窗口上沿伸下来的一大块画面，压住第 5–8 个字
  const photo = canvas(W, H, [...words, [204, 0, 98, 205]]);
  const [shape] = S.findShapes(photo, W, H, [{ text: '字'.repeat(12), box: rel(98, 198, 310, 24) }]).shapes;
  assert.equal(shape.fallback, false);
  for (const [x, y, w, h] of words) assert.ok(inShape(shape, (x + w / 2) / W, (y + h / 2) / H), `第 ${(x - 100) / 26 + 1} 个字没盖住`);
  assert.ok(!inShape(shape, 250 / W, 120 / H), '画面不盖');

  // 模型的框比文字宽出一大截、中间又空了几个字：只补空出的字，框两头的空白不铺
  const holed = canvas(W, H, [...words.slice(0, 4), ...words.slice(8)]);
  const [wide] = S.findShapes(holed, W, H, [{ text: '字'.repeat(8), box: rel(98, 198, 400, 24) }]).shapes;
  assert.ok(!inShape(wide, 470 / W, 210 / H), '框右边的空白不铺底色');
  assert.ok(!inShape(wide, 250 / W, 210 / H), '中间没有笔画的空白也不铺');

  // 字幕贴着图片底边：窗口被图片截短，碰到图片边的字不算「从窗口外伸进来的画面」
  const bottom = line(100, H - 20, 12);
  const [low] = S.findShapes(canvas(W, H, bottom), W, H, [{ text: '字'.repeat(12), box: rel(98, H - 22, 310, 22) }]).shapes;
  assert.equal(low.fallback, false, '按笔画勾形状，不退回模型的框');
  for (const [x, y, w, h] of bottom) assert.ok(inShape(low, (x + w / 2) / W, (y + h / 2) / H));
  console.log('✓ 照片上的字幕：没找全的字用紧贴的模型框补上；贴着图片底边的字照样按笔画找');
}

/* ---- 白字黑边的梗图：一行字压到画面上、伸出模型框，也按字的颜色找全 ---- */
{
  const data = new Uint8ClampedArray(W * H * 4);
  const fill = (x, y, w, h, rgb) => {
    for (let yy = y; yy < y + h; yy += 1) for (let xx = x; xx < x + w; xx += 1) data.set([...rgb, 255], (yy * W + xx) * 4);
  };
  fill(0, 0, W, H, [180, 228, 228]); // 浅蓝的板子
  fill(0, 150, 186, 60, [60, 50, 40]); // 从左边伸进来的深色画面（人物的衣服）
  const chars = [];
  [[200, 120, 6], [174, 152, 8], [200, 184, 6]].forEach(([x0, y, n]) => {
    for (let i = 0; i < n; i += 1) chars.push([x0 + i * 26, y]);
  });
  // 每个字：24 见方的黑色描边，里面 18 见方的白字；相邻字的描边连在一起
  for (const [x, y] of chars) fill(x, y, 26, 24, [10, 10, 10]);
  for (const [x, y] of chars) fill(x + 3, y + 3, 18, 18, [255, 255, 255]);
  const ctx = { getImageData(x, y, w, h) {
    const out = new Uint8ClampedArray(w * h * 4);
    for (let row = 0; row < h; row += 1) out.set(data.subarray(((y + row) * W + x) * 4, ((y + row) * W + x + w) * 4), row * w * 4);
    return { data: out };
  } };
  // 模型的框比第二行窄：第二行第一个字在框外，压在深色画面上
  const [shape] = S.findShapes(ctx, W, H, [{ text: 'AAAAAA\nBBBBBBBB\nCCCCCC', box: rel(192, 112, 170, 104) }]).shapes;
  assert.equal(shape.fallback, false);
  for (const [x, y] of chars) assert.ok(inShape(shape, (x + 12) / W, (y + 12) / H), `(${x},${y}) 的字没盖住`);
  assert.ok(!inShape(shape, 40 / W, 180 / H), '画面不盖');
  console.log('✓ 白字黑边的字压到画面上、伸出模型框时，按字的颜色找全');
}

/* ---- 白字黑边压在照片上、模型的框偏了：框边压在字上，底色会取成字的白色 ---- */
{
  const data = new Uint8ClampedArray(W * H * 4);
  const fill = (x, y, w, h, rgb) => {
    for (let yy = y; yy < y + h; yy += 1) for (let xx = x; xx < x + w; xx += 1) data.set([...rgb, 255], (yy * W + xx) * 4);
  };
  // 照片：深浅相间的竖条（衣服的褶皱），每条都伸到窗口外
  for (let x = 0; x < W; x += 30) fill(x, 0, 15, H, [70, 55, 40]), fill(x + 15, 0, 15, H, [120, 95, 70]);
  const chars = [];
  [[150, 150, 9], [150, 182, 9], [150, 214, 9]].forEach(([x0, y, n]) => {
    for (let i = 0; i < n; i += 1) chars.push([x0 + i * 26, y]);
  });
  for (const [x, y] of chars) fill(x, y, 26, 24, [10, 10, 10]);
  for (const [x, y] of chars) fill(x + 3, y + 3, 18, 18, [250, 250, 250]);
  const ctx = { getImageData(x, y, w, h) {
    const out = new Uint8ClampedArray(w * h * 4);
    for (let row = 0; row < h; row += 1) out.set(data.subarray(((y + row) * W + x) * 4, ((y + row) * W + x + w) * 4), row * w * 4);
    return { data: out };
  } };
  // 模型的框偏了、比字小一圈：四条边都压在字上，框边上最多的是字的白色
  const [shape] = S.findShapes(ctx, W, H, [{ text: 'AAAAAAAAA\nBBBBBBBBB\nCCCCCCCCC', box: rel(156, 156, 222, 72) }]).shapes;
  // 每个字连描边的四个角都要盖住（退回模型的框会漏掉框外的那一圈）
  for (const [x, y] of chars) {
    for (const [dx, dy] of [[2, 2], [24, 2], [2, 22], [24, 22]]) assert.ok(inShape(shape, (x + dx) / W, (y + dy) / H), `(${x + dx},${y + dy}) 没盖住`);
  }
  assert.ok(!inShape(shape, 100 / W, 120 / H) && !inShape(shape, 450 / W, 190 / H), '旁边的照片不盖');
  console.log('✓ 白字黑边压在照片上、框边压在字上时，几种颜色轮流当作字的颜色，找全整段');
}

/* ---- 模糊的白字黑边：框里有没描边的白色反光、行尾的字一侧贴着画面 ---- */
{
  const data = new Uint8ClampedArray(W * H * 4);
  const fill = (x, y, w, h, rgb) => {
    for (let yy = y; yy < y + h; yy += 1) for (let xx = x; xx < x + w; xx += 1) data.set([...rgb, 255], (yy * W + xx) * 4);
  };
  fill(0, 0, W, H, [180, 228, 228]); // 浅蓝的板子
  fill(392, 140, 90, 90, [205, 170, 150]); // 右边伸进来的手（肤色），压住第一行最后一个字的右侧
  const chars = [];
  [[200, 150, 7], [200, 186, 6]].forEach(([x0, y, n]) => {
    for (let i = 0; i < n; i += 1) chars.push([x0 + i * 28, y]);
  });
  // 每个字：黑描边、一圈灰色过渡（模糊）、里面白字
  for (const [x, y] of chars) fill(x, y, 26, 26, [10, 10, 10]);
  for (const [x, y] of chars) fill(x + 3, y + 3, 20, 20, [130, 130, 130]);
  for (const [x, y] of chars) fill(x + 4, y + 4, 18, 18, [250, 250, 250]);
  fill(382, 195, 12, 8, [250, 248, 245]); // 板子上的反光：和字一样白、离第二行行尾不到一个字，但没有描边
  const ctx = { getImageData(x, y, w, h) {
    const out = new Uint8ClampedArray(w * h * 4);
    for (let row = 0; row < h; row += 1) out.set(data.subarray(((y + row) * W + x) * 4, ((y + row) * W + x + w) * 4), row * w * 4);
    return { data: out };
  } };
  // 模型的框把反光也框了进去
  const [shape] = S.findShapes(ctx, W, H, [{ text: 'AAAAAAA\nBBBBBB', box: rel(196, 146, 240, 70) }]).shapes;
  for (const [x, y] of chars) {
    for (const [dx, dy] of [[1, 1], [25, 1], [1, 25], [25, 25]]) assert.ok(inShape(shape, (x + dx) / W, (y + dy) / H), `(${x + dx},${y + dy}) 没盖住`);
  }
  assert.ok(!inShape(shape, 388 / W, 199 / H), '没描边的反光不算字');
  assert.ok(!inShape(shape, 450 / W, 210 / H), '手不盖');
  console.log('✓ 模糊的白字黑边：每个字都盖住，框里没描边的反光、旁边的手不盖');
}

/* ---- 竖排气泡里黑字夹着红字、蓝字；气泡外挨着同色的头发线条和红色发饰 ---- */
{
  const data = new Uint8ClampedArray(W * H * 4).fill(255);
  const fill = (x, y, w, h, rgb) => {
    for (let yy = y; yy < y + h; yy += 1) for (let xx = x; xx < x + w; xx += 1) data.set([...rgb, 255], (yy * W + xx) * 4);
  };
  // 气泡：深棕色的细椭圆描边
  for (let a = 0; a < Math.PI * 2; a += 0.002) fill(Math.round(300 + 80 * Math.cos(a)), Math.round(200 + 160 * Math.sin(a)), 2, 2, [90, 60, 50]);
  // 一个「字」：24×24 的方框加一横，笔画 4 像素（不是实心一片）
  const glyph = (x, y, rgb) => {
    fill(x, y, 24, 4, rgb); fill(x, y + 20, 24, 4, rgb); fill(x, y, 4, 24, rgb); fill(x + 20, y, 4, 24, rgb); fill(x, y + 10, 24, 4, rgb);
  };
  const black = [30, 28, 28];
  const red = [215, 10, 28];
  const blue = [12, 76, 180];
  const chars = [];
  // 右边一列（先读）：黑黑红红黑黑；左边一列：蓝蓝黑黑黑
  [black, black, red, red, black, black].forEach((rgb, i) => chars.push([310, 90 + i * 32, rgb]));
  [blue, blue, black, black, black].forEach((rgb, i) => chars.push([270, 90 + i * 32, rgb]));
  for (const [x, y, rgb] of chars) glyph(x, y, rgb);
  // 气泡左边外面：黑色的头发线条、红色的发饰
  for (let y = 60; y < 340; y += 1) fill(Math.round(200 + 6 * Math.sin(y / 10)), y, 3, 1, black);
  fill(196, 160, 18, 18, red);
  const ctx = { getImageData(x, y, w, h) {
    const out = new Uint8ClampedArray(w * h * 4);
    for (let row = 0; row < h; row += 1) out.set(data.subarray(((y + row) * W + x) * 4, ((y + row) * W + x + w) * 4), row * w * 4);
    return { data: out };
  } };
  const [shape] = S.findShapes(ctx, W, H, [{ text: '日本が持つのは侵略用ですっ', vertical: true, box: rel(262, 84, 80, 200) }]).shapes;
  for (const [x, y] of chars) {
    for (const [dx, dy] of [[1, 1], [23, 1], [1, 23], [23, 23]]) assert.ok(inShape(shape, (x + dx) / W, (y + dy) / H), `(${x + dx},${y + dy}) 没盖住`);
  }
  assert.ok(!inShape(shape, 201 / W, 120 / H) && !inShape(shape, 205 / W, 169 / H), '气泡外的头发、发饰不盖');
  assert.ok(Math.max(Math.abs(shape.ink.r - 30), Math.abs(shape.ink.g - 28), Math.abs(shape.ink.b - 28)) < 40, `译文用笔画最多的黑色：${JSON.stringify(shape.ink)}`);
  console.log('✓ 一个气泡里几种颜色的字都盖住，气泡外同色的头发、发饰不盖，译文用笔画最多的颜色');
}

/* ---- 文字框描边断了一处、框外紧挨着深色的东西；模型的框偏左，右边一列只有一半在框里 ---- */
{
  const data = new Uint8ClampedArray(W * H * 4).fill(255);
  const fill = (x, y, w, h, rgb) => {
    for (let yy = y; yy < y + h; yy += 1) for (let xx = x; xx < x + w; xx += 1) data.set([...rgb, 255], (yy * W + xx) * 4);
  };
  // 方形的文字框：细描边，左边断开三个像素（图片缩小、抗锯齿后常这样）
  fill(240, 90, 132, 2, [90, 60, 50]);
  fill(240, 320, 132, 2, [90, 60, 50]);
  fill(370, 90, 2, 232, [90, 60, 50]);
  fill(240, 90, 2, 110, [90, 60, 50]);
  fill(240, 203, 2, 119, [90, 60, 50]);
  // 一个「字」：34×34 的方框加一横，笔画 5 像素
  const glyph = (x, y, rgb) => {
    fill(x, y, 34, 5, rgb); fill(x, y + 29, 34, 5, rgb); fill(x, y, 5, 34, rgb); fill(x + 29, y, 5, 34, rgb); fill(x, y + 15, 34, 5, rgb);
  };
  const chars = [];
  for (let i = 0; i < 5; i += 1) chars.push([312, 110 + i * 40]);
  for (let i = 0; i < 4; i += 1) chars.push([262, 110 + i * 40]);
  chars.forEach(([x, y], i) => glyph(x, y, i === 2 || i === 3 ? [215, 10, 28] : [30, 28, 28]));
  // 文字框下面紧挨着的深色潜艇头（离最后一个字不到一个字）
  fill(310, 326, 34, 30, [62, 66, 88]);
  const ctx = { getImageData(x, y, w, h) {
    const out = new Uint8ClampedArray(w * h * 4);
    for (let row = 0; row < h; row += 1) out.set(data.subarray(((y + row) * W + x) * 4, ((y + row) * W + x + w) * 4), row * w * 4);
    return { data: out };
  } };
  // 框偏左：右边那列只有不到一半在框里
  const [shape] = S.findShapes(ctx, W, H, [{ text: '日本が持つのは侵略', vertical: true, box: rel(250, 106, 76, 202) }]).shapes;
  for (const [x, y] of chars) {
    for (const [dx, dy] of [[1, 1], [33, 1], [1, 33], [33, 33]]) assert.ok(inShape(shape, (x + dx) / W, (y + dy) / H), `(${x + dx},${y + dy}) 没盖住`);
  }
  assert.ok(!inShape(shape, 327 / W, 345 / H), '框外的潜艇不盖');
  console.log('✓ 文字框描边有缺口、框偏了半列时，字都盖住，框外紧挨着的深色东西不盖');
}

/* ---- 排行榜截图（原图大小）：名字左边是实心的国旗、下面是进度条和小一号的「N ratings」；模型给「N ratings」的框压在进度条上 ---- */
{
  const RW = 1080;
  const RH = 1350;
  const data = new Uint8ClampedArray(RW * RH * 4);
  const fill = (x, y, w, h, rgb) => {
    for (let yy = y; yy < y + h; yy += 1) for (let xx = x; xx < x + w; xx += 1) data.set([...rgb, 255], (yy * RW + xx) * 4);
  };
  fill(0, 0, RW, RH, [30, 31, 38]); // 深色底
  // 一个拉丁字母：方框加一横（不是实心一片）；down 是下伸笔画（g、p）
  const letter = (x, y, w, h, t, rgb, down = 0) => {
    fill(x, y, w, t, rgb); fill(x, y + h - t, w, t, rgb); fill(x, y, t, h, rgb); fill(x + w - t, y, t, h + down, rgb); fill(x, y + (h >> 1) - (t >> 1), w, t, rgb);
  };
  const word = (x, y, n, w, h, t, rgb, downAt = -1) => Array.from({ length: n }, (_, i) => {
    letter(x + i * (w + 4), y, w, h, t, rgb, i === downAt ? 10 : 0);
    return [x + i * (w + 4), y, w, h];
  });
  // 名字：有的带下伸笔画（Japan、Mongolia），单独量字号时会量大
  const rows = [[6, -1], [9, 3], [5, 1], [8, 6], [5, -1], [7, 2]].map(([n, down], i) => {
    const y = 40 + i * 210;
    fill(116, y, 52, 34, [245, 245, 245]); // 国旗：白底
    fill(132, y + 8, 20, 18, [200, 20, 40]); // 红色的圆（方块代替）
    const name = word(178, y + 8, n, 14, 18, 3, [236, 236, 236], down);
    word(970, y + 8, 3, 14, 18, 3, [225, 100, 80]); // 右边的分数
    fill(72, y + 46, 100 + i * 10, 9, [225, 100, 80]); // 进度条（短的整条落在窗口里）
    const count = word(72, y + 70, 9, 7, 11, 2, [150, 150, 155]); // 小一号的「N ratings」，比图片短边的 1.5% 还小
    return { y, name, count };
  });
  const ctx = { getImageData(x, y, w, h) {
    const out = new Uint8ClampedArray(w * h * 4);
    for (let row = 0; row < h; row += 1) out.set(data.subarray(((y + row) * RW + x) * 4, ((y + row) * RW + x + w) * 4), row * w * 4);
    return { data: out };
  } };
  const box = (x, y, w, h) => ({ x: x / RW, y: y / RH, w: w / RW, h: h / RH });
  const blocks = rows.flatMap(({ y, name }, i) => [
    { text: 'ABCDEFGHI'.slice(0, name.length), box: box(176, y + 4, name.length * 18 + 4, 28) },
    // 模型的框偏上：压在进度条上，一半的行下沿刚好碰不到字，另一半压住字的上沿
    { text: `${i + 2}0 ratings`, box: box(70, y + 44 + (i % 2) * 10, 110, 22) },
  ]);
  const { shapes, small } = S.findShapes(ctx, RW, RH, blocks);
  assert.equal(small, 0, '「N ratings」不当小字丢掉：同一列表里不能有的翻有的不翻');
  assert.equal(shapes.length, rows.length * 2);
  const inAny = (x, y) => shapes.some((shape) => inShape(shape, x / RW, y / RH));
  rows.forEach(({ y, name, count }, i) => {
    for (const [x, yy, w, h] of [...name, ...count]) assert.ok(inAny(x + w / 2, yy + h / 2), `第 ${i + 1} 行 (${x},${yy}) 没盖住`);
    assert.ok(!inAny(124, y + 17), `第 ${i + 1} 行的国旗不盖`);
    assert.ok(!inAny(150, y + 50), `第 ${i + 1} 行的进度条不盖`);
  });
  const names = shapes.filter((shape) => /^A/.test(shape.text)).map((shape) => shape.glyph);
  assert.ok(names.every((g) => g === names[0]), `同一列表的名字用同一个字号：${names.map((g) => (g * RH).toFixed(1))}`);
  console.log('✓ 排行榜截图：国旗、进度条不盖，压偏的小一号「N ratings」照样盖住，同一列的名字字号一致');
}

/* ---- 同一列表里起点对齐、大小相近的几项用同一个字号；没对齐或大得多的（标题）各用各的 ---- */
{
  const sizes = [16, 18, 21];
  const items = sizes.map((size, i) => line(40, 40 + i * 50, 6, size, 5));
  const title = line(300, 40, 4, 30, 6); // 右边另起一处、大得多的标题
  const page = canvas(W, H, [...items.flat(), ...title]);
  const { shapes } = S.findShapes(page, W, H, [
    ...items.map((row, i) => ({ text: 'Abcdef', box: rel(36, 36 + i * 50, 6 * (sizes[i] + 5) + 4, sizes[i] + 8) })),
    { text: 'Head', box: rel(296, 36, 150, 38) },
  ]);
  const listed = shapes.filter((shape) => shape.text === 'Abcdef').map((shape) => shape.glyph);
  assert.equal(listed.length, 3);
  assert.ok(listed.every((g) => g === listed[0]), `列表三项字号一致：${listed.map((g) => (g * H).toFixed(1))}`);
  const head = shapes.find((shape) => shape.text === 'Head').glyph;
  assert.ok(head > listed[0] * 1.3, `标题保留自己的字号：${(head * H).toFixed(1)}`);
  console.log('✓ 同一列表里起点对齐、大小相近的几项用同一个字号，标题各用各的');
}

/* ---- 模型的框短了一行：最后一行被窗口边截住时，往那一边放宽窗口再找一遍 ---- */
{
  const rows = [0, 1, 2, 3].map((i) => line(200, 100 + i * 30, 6, 20, 6));
  // 字是空心的（方框加一横）：实心方块会被当成色块
  const hollow = rows.flat().flatMap(([x, y, w, h]) => [[x, y, w, 4], [x, y + h - 4, w, 4], [x, y, 4, h], [x + w - 4, y, 4, h], [x, y + 8, w, 4]]);
  const page = canvas(W, H, hollow);
  // 框只框住前三行
  const [shape] = S.findShapes(page, W, H, [{ text: 'aaaaaa\nbbbbbb\ncccccc\ndddddd', box: rel(196, 96, 160, 78) }]).shapes;
  for (const [x, y, w, h] of rows.flat()) assert.ok(inShape(shape, (x + w / 2) / W, (y + h / 2) / H), `(${x},${y}) 没盖住`);
  console.log('✓ 模型的框短了一行时，放宽窗口找回最后一行');
}

/* ---- 聊天截图里消息后面的时间：是另一段更小的字，不并进这一块、不把字号量大 ---- */
{
  // 一行 8 个字（高 20，基线 y=220），第 3 个字带下伸笔画（像 g），把这一行拉长到 y=228
  const text = [...line(60, 200, 8), [118, 215, 6, 13]];
  // 紧跟在后面、整个落在基线下面的时间（模型的框也盖住了它的前半截）
  const after = Array.from({ length: 4 }, (_, i) => [272 + i * 10, 220, 7, 12]);
  // 下一行右边、矮一截的时间（在模型的框外）
  const below = Array.from({ length: 4 }, (_, i) => [200 + i * 10, 240, 7, 12]);
  const chat = canvas(W, H, [...text, ...after, ...below]);
  const [shape] = S.findShapes(chat, W, H, [{ text: 'Hey gang', box: rel(56, 196, 236, 28) }]).shapes;
  for (const [x, y, w, h] of line(60, 200, 8)) assert.ok(inShape(shape, (x + w / 2) / W, (y + h / 2) / H));
  for (const [x, y, w, h] of [...after, ...below]) assert.ok(!inShape(shape, (x + w / 2) / W, (y + h / 2) / H), `时间 (${x},${y}) 被盖进去了`);
  const em = shape.glyph * H;
  assert.ok(em < 30, `字号不被时间拉大：${em}`);
  console.log('✓ 聊天截图里消息后面、下面的时间不并进这一块，字号不被拉大');
}

/* ---- 边缘平滑：填平凹口、拐角倒圆，但每个字连四个角都盖住 ---- */
{
  // 倒圆只往里收一点：正方形倒圆后仍包住离角 1 格以外的地方
  const round = S.roundCorners([[0, 0], [10, 0], [10, 10], [0, 10]], 2);
  assert.ok(round.every(([x, y]) => x >= 0 && x <= 10 && y >= 0 && y <= 10), '倒圆不往外跑');
  const poly = { polygons: [round] };
  for (const [x, y] of [[1, 1], [9, 1], [9, 9], [1, 9], [5, 0.2]]) assert.ok(inShape(poly, x, y), `(${x},${y}) 被倒圆切掉了`);
  assert.ok(!inShape(poly, 0.2, 0.2), '角上确实圆了');

  // 长短不一、居中的三行字：形状边缘不再跟着每个字起伏，但所有字（连四个角）都盖住
  const rows = [...line(200, 120, 5), ...line(150, 150, 9), ...line(226, 180, 3)];
  const [shape] = S.findShapes(canvas(W, H, rows), W, H, [{ text: '字'.repeat(17), box: rel(145, 115, 240, 90) }]).shapes;
  for (const [x, y, w, h] of rows) {
    for (const [px, py] of [[x, y], [x + w, y], [x, y + h], [x + w, y + h]]) assert.ok(inShape(shape, px / W, py / H), `(${px},${py}) 没盖住`);
  }
  const ring = shape.polygons[0].map(([x, y]) => [x * W, y * H]);
  const perimeter = ring.reduce((sum, [x, y], i) => { const [nx, ny] = ring[(i + 1) % ring.length]; return sum + Math.hypot(nx - x, ny - y); }, 0);
  const xs = ring.map((p) => p[0]);
  const ys = ring.map((p) => p[1]);
  const box = 2 * (Math.max(...xs) - Math.min(...xs) + Math.max(...ys) - Math.min(...ys));
  // 行尾的直角台阶倒圆后周长比外接框短（直角台阶的周长正好等于外接框）
  assert.ok(perimeter < box * 0.97, `拐角没有倒圆：周长 ${perimeter.toFixed(0)}，外接框周长 ${box.toFixed(0)}`);
  console.log('✓ 形状边缘平滑（填平凹口、拐角倒圆），每个字连四个角都盖住');
}

/* ---- 读不到像素：退回模型的矩形，重叠部分仍然分清归属 ---- */
const blind = S.findShapes(null, W, H, blocks);
assert.equal(blind.shapes.length, 2);
assert.ok(blind.shapes.every((s) => s.fallback));
for (let y = 0; y < H; y += 2) {
  for (let x = 0; x < W; x += 2) {
    assert.ok(!(inShape(blind.shapes[0], x / W, y / H) && inShape(blind.shapes[1], x / W, y / H)));
  }
}
console.log('✓ 跨域读不到像素时退回矩形，重叠部分按就近归属');

/* ---- 轮廓：L 形的格子勾出六个角 ---- */
const loop = S.outline([0, 0, 1, 0, 0, 1]);
assert.equal(S.simplify(loop, 0).length, 6);
console.log('✓ 格子轮廓与简化');

console.log('\n全部通过');
