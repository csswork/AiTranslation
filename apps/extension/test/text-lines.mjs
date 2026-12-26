import fs from 'node:fs';
import assert from 'node:assert/strict';
const load = (path) => new Function(fs.readFileSync(new URL(path, import.meta.url).pathname, 'utf8'))();
load('../src/lib/image-render.js');
load('../src/lib/text-lines.js');
load('../src/lib/text-shapes.js');
const L = globalThis.AITrTextLines;
const S = globalThis.AITrTextShapes;

const W = 1000;
const H = 1000;
const quad = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([a, b]) => [a / W, b / H]);
const row = (x, y, w, h) => ({ quad: quad(x, y, w, h) });
const box = (x, y, w, h) => ({ x: x / W, y: y / H, w: w / W, h: h / H });
const own = (blocks, lines, read) => L.assign(blocks, lines, read, W, H);

/* ---- 配对 ---- */
{
  // 模型的框整体偏下一行（表格里最常见的失败）：文字对得上，位置错了也不影响
  const words = ['Northern Europe', 'Southeast Asia', 'Latin America', 'Middle East'];
  const lines = words.map((_, i) => row(50, 100 + i * 90, 200, 36));
  const blocks = words.map((text, i) => ({ text, box: box(50, 190 + i * 90, 200, 36) }));
  assert.deepEqual(own(blocks, lines, words), [0, 1, 2, 3], '框错开一整行时按文字配对');
}
{
  // 同样的词出现几次：按位置分
  const lines = [row(50, 100, 100, 36), row(50, 400, 100, 36), row(50, 700, 100, 36)];
  const blocks = [700, 100, 400].map((y) => ({ text: 'Strong', box: box(60, y + 15, 100, 36) }));
  assert.deepEqual(own(blocks, lines, ['Strong', 'Strong', 'Strong']), [1, 2, 0], '相同的字取离得近的那段');
}
{
  // 一段几行、换行处对不上空格；时间不属于消息
  const blocks = [{ text: 'Coastal towns rethink sea walls as storms grow stronger', box: box(50, 100, 600, 100) }, { text: 'Oh', box: box(50, 400, 60, 36) }];
  const lines = [row(50, 100, 600, 45), row(50, 150, 400, 45), row(50, 400, 60, 40), row(120, 410, 60, 24)];
  assert.deepEqual(own(blocks, lines, ['Coastal towns rethink sea walls as', 'storms grow stronger', 'Oh', '21:09']), [0, 0, 1, -1]);
}
{
  // 读错的行：归入旁边还缺一大截字的段落；已经齐了的段落不收
  const blocks = [{ text: '誰も帰ってこなかったと聞いたけど', vertical: true, box: box(300, 100, 160, 260) }, { text: '古い塔がある', vertical: true, box: box(600, 100, 50, 260) }];
  const lines = [row(410, 100, 46, 200), row(355, 100, 46, 240), row(300, 100, 46, 210), row(600, 100, 46, 250), row(655, 100, 46, 200)];
  assert.deepEqual(own(blocks, lines, ['離む揚乙', 'こなかったと', '聞いたけど', '古い塔がある', '無関係の列']), [0, 0, 0, 1, -1]);
}
{
  // 注音跟着旁边的正文；旁边的画（没读出字、又不挨着）不算
  const blocks = [{ text: '森の奥には', vertical: true, box: box(300, 100, 60, 300) }];
  const lines = [row(300, 100, 54, 290), row(352, 110, 22, 60), row(700, 600, 22, 60)];
  assert.deepEqual(own(blocks, lines, ['森の奥には', '', '']), [0, 0, -1]);
}
{
  // 英文列表：上一条的灰色小字紧贴在下一条标题上方，不是注音，收进来会被抹掉又没有译文
  const blocks = [{ text: 'Why our database migration took', box: box(60, 100, 500, 36) }, { text: 'A visual guide to lock free queues', box: box(60, 170, 500, 36) }];
  const lines = [row(60, 100, 500, 40), row(90, 143, 260, 26), row(60, 170, 500, 40)];
  assert.deepEqual(own(blocks, lines, ['Why our database migration took', '97 points by tinker | past', 'A visual guide to lock free queues']), [0, -1, 1]);
  // 框整体偏下、把灰字框了进来，也不收
  const shifted = [{ ...blocks[0], box: box(60, 125, 500, 50) }, blocks[1]];
  assert.deepEqual(own(shifted, [lines[0], row(60, 143, 260, 34), lines[2]], ['Why our database migration took', '97 points by tinker | past', 'A visual guide to lock free queues']), [0, -1, 1]);
  // 没读出字的也不收
  assert.deepEqual(own(blocks, lines, ['Why our database migration took', '', 'A visual guide to lock free queues']), [0, -1, 1]);
}
{
  // 碰巧有两个字母相同的「past」、毫不相干的一行，都不归旁边的标题
  const blocks = [{ text: 'Building a keyboard from scrap aluminium', box: box(60, 100, 500, 50) }];
  assert.deepEqual(own(blocks, [row(60, 100, 460, 40), row(200, 142, 50, 26), row(60, 142, 130, 30)], ['Building a keyboard from scrap aluminium', '| past', '188 points by oakleaf']), [0, -1, -1]);
}
{
  // 一行里不只有要翻译的字：编号、时间单独成一截，导航的几项各归各的
  const cut = (blocks, lines, read) => {
    const out = L.split(blocks, lines, read, W, H);
    return out.read.map((text, i) => [text, ...[0, 2].map((k) => Math.round(out.lines[i].quad[k][0] * W))]);
  };
  const near = (value, want) => assert.ok(Math.abs(value - want) <= 14, `${value} 应在 ${want} 附近`);
  const title = { text: 'Reverse engineering a thermostat', box: box(80, 100, 400, 36) };
  const [index, rest] = cut([title], [row(50, 100, 430, 40)], ['7. Reverse engineering a thermostat']);
  assert.deepEqual([index[0], rest[0]], ['7.', 'Reverse engineering a thermostat']);
  near(rest[1], 74);
  assert.equal(rest[2], 480);
  const stamped = cut([{ text: 'Nadia', box: box(50, 100, 80, 36) }], [row(50, 100, 160, 40)], ['Nadia 10:12']);
  assert.deepEqual(stamped.map((s) => s[0]), ['Nadia', '10:12']);
  const nav = cut(['new', 'threads', 'submit'].map((text, i) => ({ text, box: box(50 + i * 90, 100, 80, 30) })), [row(50, 100, 270, 40)], ['new | threads | submit']);
  assert.deepEqual(nav.map((s) => s[0]).filter((s) => s !== '|'), ['new', 'threads', 'submit']);
  assert.deepEqual(cut([{ text: 'art', box: box(50, 100, 60, 30) }], [row(50, 100, 100, 40)], ['start']).map((s) => s[0]), ['start'], '不从词中间切');
  assert.deepEqual(cut([title], [row(50, 100, 430, 40)], ['Reverse engineering a thermostat']).map((s) => s[0]), ['Reverse engineering a thermostat'], '整行都要翻译的不切');
  const { rows, others } = L.match([title], { lines: [row(50, 100, 430, 40)], read: ['7. Reverse engineering a thermostat'] }, W, H);
  assert.deepEqual([rows[0].map((r) => r.text), others.length], [['Reverse engineering a thermostat'], 1], '编号记为不翻译的文字，遮盖让开');
}
{
  // 只有数字的行：段落里真有这个数字、又缺着字才收
  const blocks = [{ text: 'TOP 10', box: box(50, 100, 220, 44) }, { text: '86 ratings', box: box(120, 300, 120, 40) }];
  const lines = [row(50, 100, 110, 44), row(190, 100, 70, 44), row(120, 300, 120, 40), row(100, 300, 18, 40)];
  assert.deepEqual(own(blocks, lines, ['TOP', '10', '86 ratings', '8']), [0, 0, 1, -1]);
}

{
  // 相邻的两个气泡：读错一个字的行和隔壁更像，但它挨着的是自己这一段；沙发上的 zzz、单个的「し」离得远，不收；
  // 大模型漏读了「しない」，它夹在段落里，照样归这一段；左边的汗滴不是注音
  const blocks = [
    { text: 'フォージャーさん？', vertical: true, box: box(507, 56, 37, 150) },
    { text: 'アーニャ ホッジャー です', vertical: true, box: box(403, 66, 57, 112) },
    { text: 'これ お母さんか お母さんに 渡してね', vertical: true, box: box(281, 66, 85, 122) },
    { text: 'はは そんな', vertical: true, box: box(286, 206, 52, 104) },
    { text: 'そう… ごめん…', vertical: true, box: box(272, 328, 47, 75) },
  ];
  const at = (x0, y0, x1, y1) => row(x0, y0, x1 - x0, y1 - y0);
  const lines = [at(511, 57, 546, 192), at(415, 75, 436, 114), at(427, 73, 455, 149), at(445, 73, 471, 145),
    at(286, 82, 319, 154), at(304, 81, 338, 163), at(326, 84, 350, 161), at(344, 86, 368, 123), at(234, 102, 246, 123),
    at(307, 219, 329, 289), at(288, 220, 313, 278), at(325, 221, 349, 262), at(298, 336, 328, 404), at(280, 343, 307, 414), at(272, 358, 280, 367)];
  const read = ['フォージャーさん？', 'です', 'フージャー', 'アーニャ・', 'お母さんに渡してね', 'お父さんかお母さんに', 'お父さんか', 'これ', 'エ',
    'そんざい', 'しない', 'はは', 'そう…', 'ごめん…', 'し'];
  assert.deepEqual(own(blocks, lines, read), [0, 1, 1, 1, 2, 2, 2, 2, -1, 3, 3, 3, 4, 4, -1]);
}

/* ---- 编号拼图 ---- */
{
  const lines = Array.from({ length: 30 }, (_, i) => (i % 3 ? row(20 + (i % 5) * 190, 20 + i * 30, 170, 24) : row(20 + i * 30, 500, 24, 300)));
  const { cells, side } = L.sheetLayout(lines, { w: 2000, h: 2000 });
  assert.deepEqual(cells.map((c) => c.id), lines.map((_, i) => i + 1), '编号从 1 起，与行一一对应');
  for (const c of cells) assert.ok(c.x >= 0 && c.y >= 0 && c.x + c.w <= side && c.y + c.h <= side, '都在图内');
  for (const a of cells) for (const b of cells) {
    if (a.id < b.id) assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, '互不重叠');
  }
}
assert.equal(L.dedupe([{ part: 0, ...row(50, 480, 300, 40) }, { part: 1, ...row(50, 482, 300, 38) }, { part: 1, ...row(50, 560, 300, 40) }], W, H).length, 2, '长图分块重叠处的同一行只留一份');

/* ---- 任何一步失败都返回 null，由页面退回老办法 ---- */
const grabbed = { parts: [{ image: 'data:image/jpeg;base64,AA', frame: { w: 1, h: 1 } }], plan: [{ top: 0, height: H }], fullHeight: H, width: W, height: H, natural: { w: W, h: H }, source: {} };
const detected = [row(50, 100, 120, 36), row(50, 200, 120, 36), row(50, 300, 120, 36)];
const sheet = () => ({ image: 'data:image/jpeg;base64,BB', size: { width: 10, height: 10 } });
const sent = [];
const run = (replies, extra = {}) => L.find({ grabbed, providerId: 'deepseek', sheet, ...extra,
  request: async (message) => { sent.push(message); const reply = replies[message.type]; if (reply instanceof Error) throw reply; return reply; } });
const good = { 'detect-text': { ok: true, lines: detected }, 'read-image': { ok: true, blocks: [{ id: 2, text: 'b' }, { id: 1, text: 'a' }, { id: 3, text: '' }, { id: 9, text: 'x' }] } };
{
  const found = await run(good, { fresh: true });
  assert.deepEqual(found.read, ['a', 'b', ''], '按编号放回，多出来的编号不要');
  assert.deepEqual(sent.map((m) => m.type), ['detect-text', 'read-image']);
  assert.equal(sent[1].purpose, 'lines');
  assert.equal(sent[1].fresh, true, '重新识别时读字也不用缓存');
  assert.equal(sent[1].surface, undefined, '右键翻译图片不带 surface，按图片翻译统计');
  sent.length = 0;
  await run(good, { surface: 'screenshot' });
  assert.equal(sent[1].surface, 'screenshot', '截图翻译的读字请求记在截图翻译名下');
  assert.equal(await run({ ...good, 'detect-text': { ok: false, error: 'detect_unsupported' } }), null, 'Firefox 或检测出错');
  assert.equal(await run({ ...good, 'detect-text': new Error('port closed') }), null, '连接断开');
  assert.equal(await run({ ...good, 'detect-text': { ok: true, lines: [] } }), null, '没检测到文字');
  assert.equal(await run({ ...good, 'detect-text': { ok: true, lines: Array.from({ length: L.MAX_LINES + 1 }, (_, i) => row(0, i, 9, 1)) } }), null, '行太多');
  assert.equal(await run({ ...good, 'read-image': { ok: false, error: 'rate_limited' } }), null, '读字失败');
  assert.equal(await run({ ...good, 'read-image': { ok: true, blocks: [{ text: 'a' }, { text: 'b' }] } }), null, '回复没有编号（还没更新的后台）');
  assert.equal(await run({ ...good, 'read-image': { ok: true, blocks: [{ id: 1, text: 'a' }] } }), null, '漏了一大半');
  assert.equal(await run(good, { sheet: () => { throw new Error('tainted'); } }), null, '拼图失败');
}
{
  const long = { ...grabbed, parts: [grabbed.parts[0], grabbed.parts[0]], plan: [{ top: 0, height: 540 }, { top: 500, height: 500 }] };
  const { lines } = await run({ 'detect-text': { ok: true, lines: [row(50, 0, 200, 100)] }, 'read-image': { ok: true, blocks: [{ id: 1, text: 'a' }, { id: 2, text: 'b' }] } }, { grabbed: long });
  assert.deepEqual(lines.map((l) => +l.quad[0][1].toFixed(3)), [0, 0.5], '分块检测的坐标换回整张图');
}
assert.equal(await L.late(new Promise(() => {}), 5), null, '位置迟迟不来就不等了');
assert.equal(await L.late(Promise.resolve(7), 1000), 7);
{
  const blocks = ['甲乙丙', '丁戊己', '庚辛壬'].map((text, i) => ({ text, box: box(50, 100 + i * 100, 200, 36) }));
  assert.equal(L.match(blocks, null, W, H), null);
  assert.equal(L.match(blocks, { lines: detected, read: ['甲乙丙', '離む揚', '囗乂乙'] }, W, H).rows.filter((r) => r.length).length, 3, '读错的两行按位置归入');
  assert.equal(L.match(blocks, { lines: detected.slice(0, 1), read: ['甲乙丙'] }, W, H), null, '大半段落没有行：不可信');
}

/* ---- 按行勾形状 ---- */
const inside = (poly, x, y) => {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const [a, b] = poly[i];
    const [c, d] = poly[j];
    if ((b > y) !== (d > y) && x < ((c - a) * (y - b)) / (d - b) + a) hit = !hit;
  }
  return hit;
};
const covered = (shape, x, y) => shape.polygons.some((poly) => inside(poly, x / W, y / H));
/** 图：back(x, y) 给底色，字是实心方块（中间挖空，像「口」）。 */
function picture(back, glyphs) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) data.set([...back(x, y), 255], (y * W + x) * 4);
  for (const { x, y, size, color } of glyphs) {
    for (let yy = 0; yy < size; yy += 1) for (let xx = 0; xx < size; xx += 1) {
      const hollow = xx > size * 0.25 && xx < size * 0.75 && yy > size * 0.25 && yy < size * 0.75;
      if (!hollow) data.set([...color, 255], ((y + yy) * W + x + xx) * 4);
    }
  }
  return { getImageData(x, y, w, h) {
    const out = new Uint8ClampedArray(w * h * 4);
    for (let r = 0; r < h; r += 1) out.set(data.subarray(((y + r) * W + x) * 4, ((y + r) * W + x + w) * 4), r * w * 4);
    return { data: out };
  } };
}
const word = (x, y, n, size, color, vertical = false) => Array.from({ length: n }, (_, i) => ({ x: vertical ? x : x + i * size * 1.1, y: vertical ? y + i * size * 1.1 : y, size: Math.round(size * 0.92), color })).map((g) => ({ ...g, x: Math.round(g.x), y: Math.round(g.y) }));
const corners = (g) => [[g.x + 1, g.y + 1], [g.x + g.size - 1, g.y + 1], [g.x + 1, g.y + g.size - 1], [g.x + g.size - 1, g.y + g.size - 1]];
const around = (glyphs, pad) => {
  const x0 = Math.min(...glyphs.map((g) => g.x)) - pad;
  const y0 = Math.min(...glyphs.map((g) => g.y)) - pad;
  return row(x0, y0, Math.max(...glyphs.map((g) => g.x + g.size)) + pad - x0, Math.max(...glyphs.map((g) => g.y + g.size)) + pad - y0);
};
const hold = (shape, glyphs, note) => { for (const g of glyphs) for (const [x, y] of corners(g)) assert.ok(covered(shape, x, y), `${note}：${x},${y}`); };
{
  // 渐变底上的三行大字（海报）：按颜色找笔画会漏掉一行，按检测出的行不会
  const lines = [word(100, 100, 6, 60, [255, 255, 255]), word(100, 190, 4, 60, [255, 255, 255]), word(100, 280, 5, 60, [255, 255, 255])];
  const ctx = picture((x, y) => [250 - y / 5, 140 - y / 12, 90 + y / 10], lines.flat());
  const text = '夏夜市集开张\n欢迎光临\n今晚八点见';
  const blocks = [{ text, box: box(90, 60, 420, 200) }]; // 模型的框偏上，第三行在框外
  const rows = [lines.map((glyphs, i) => ({ ...around(glyphs, 14), text: text.split('\n')[i] }))];
  const { shapes } = S.shapesFromLines(ctx, W, H, blocks, rows);
  assert.equal(shapes.length, 1);
  hold(shapes[0], lines.flat(), '三行都盖住');
  assert.ok(!covered(shapes[0], 480, 220), '短行后面的空处不盖');
  assert.equal(shapes[0].align, 'left');
  assert.equal(shapes[0].lines, 3);
  assert.equal(shapes[0].fallback, false);
  assert.ok(Math.abs(shapes[0].glyph * H - 60) < 7, `字号约 60：${shapes[0].glyph * H}`);
  assert.ok(shapes[0].ink.r > 240 && shapes[0].ink.b > 240, '字色是白的');
}
{
  // 竖排带注音：注音跟着盖住，不影响字号；检测框偏松压到气泡描边时按字的边收紧
  const main = word(500, 200, 6, 40, [10, 10, 10], true);
  const ruby = word(541, 210, 3, 13, [10, 10, 10], true);
  const ctx = picture((x) => (x >= 462 && x <= 465 ? [0, 0, 0] : [255, 255, 255]), [...main, ...ruby]);
  const loose = row(455, 190, 128, 280);
  const blocks = [{ text: '森の奥にある塔', vertical: true, box: box(490, 195, 60, 260) }];
  const { shapes: [shape] } = S.shapesFromLines(ctx, W, H, blocks, [[{ ...loose, text: '森の奥にある' }, { ...around(ruby, 4), text: 'もりの' }]]);
  hold(shape, [...main, ...ruby], '正文与注音都盖住');
  assert.ok(!covered(shape, 463, 300), '气泡描边不盖');
  assert.ok(Math.abs(shape.glyph * H - 40) < 6, `字号按正文算：${shape.glyph * H}`);
  assert.equal(shape.vertical, true);
}
{
  // 窄气泡：两侧和上下的描边都在检测框里，遮盖让开描边，字照样盖全；粘着描边的字也不露
  const text = word(500, 200, 6, 40, [10, 10, 10], true);
  const ring = (x, y) => { const d = ((x - 518) / 46) ** 2 + ((y - 330) / 172) ** 2; return d > 0.93 && d < 1.07; };
  const ctx = picture((x, y) => (ring(x, y) ? [0, 0, 0] : [255, 255, 255]), text);
  const blocks = [{ text: '福杰先生你好', vertical: true, box: box(490, 190, 60, 280) }];
  const { shapes: [shape] } = S.shapesFromLines(ctx, W, H, blocks, [[{ ...row(466, 150, 104, 362), text: '福杰先生你好' }]]);
  hold(shape, text, '窄气泡里的字');
  let hit = 0;
  for (let y = 160; y < 500; y += 4) for (const x of [474, 475, 561, 562]) if (ring(x, y) && covered(shape, x, y)) hit += 1;
  assert.equal(hit, 0, '描边不盖');
  assert.ok(!covered(shape, 518, 160) && !covered(shape, 518, 500), '上下两头的描边也让开');
}
{
  // 照片上的白字黑边：描边和画面连成一片，不能让开，否则露出旧字的边
  const white = word(200, 300, 6, 40, [255, 255, 255]);
  const outline = white.map((g) => ({ ...g, x: g.x - 3, y: g.y - 3, size: g.size + 6 }));
  const edged = (x, y) => outline.some((g) => x >= g.x && x < g.x + g.size && y >= g.y && y < g.y + g.size);
  const ctx = picture((x, y) => (edged(x, y) ? [0, 0, 0] : [(x * 7 + y * 3) % 200, (x * 5) % 160, (y * 9) % 180]), white);
  const { shapes: [shape] } = S.shapesFromLines(ctx, W, H, [{ text: '白字压在照片', box: box(195, 295, 280, 50) }], [[{ ...around(outline, 6), text: '白字压在照片' }]]);
  hold(shape, outline, '连描边一起盖住');
}
{
  // 切点落在字和字之间的空白；紧贴在标题下面、不翻译的小字不被盖住
  const index = word(60, 300, 1, 40, [90, 90, 90]);
  const title = word(130, 300, 6, 40, [0, 0, 0]);
  const note = word(130, 346, 8, 20, [120, 120, 120]);
  const ctx = picture(() => [255, 255, 255], [...index, ...title, ...note]);
  const blocks = [{ text: '标题里的六字', box: box(130, 300, 270, 40) }];
  const located = { lines: [row(52, 290, 350, 60), row(122, 340, 190, 34)], read: ['1 标题里的六字', '灰色的小字不用翻译'] };
  const matched = L.match(blocks, located, W, H, ctx);
  const { shapes: [shape] } = S.shapesFromLines(ctx, W, H, blocks, matched.rows, undefined, matched.others);
  hold(shape, title, '标题');
  assert.ok(!covered(shape, 78, 318), '编号不盖');
  for (const c of note) assert.ok(!covered(shape, c.x + 2, c.y + 12), `下面的小字不盖：${c.x}`);
}
{
  // 有的段落没配上行：这一段仍按老办法勾，其余按行；结果按原来的顺序
  const a = word(100, 100, 5, 30, [0, 0, 0]);
  const b = word(100, 400, 5, 30, [0, 0, 0]);
  const ctx = picture(() => [255, 255, 255], [...a, ...b]);
  const blocks = [{ text: '一二三四五', box: box(95, 395, 170, 40) }, { text: '六七八九十', box: box(95, 95, 170, 40) }];
  const { shapes, small } = S.shapesFromLines(ctx, W, H, blocks, [[], [{ ...around(a, 6), text: '六七八九十' }]]);
  assert.deepEqual(shapes.map((s) => s.index), [0, 1]);
  assert.equal(small, 0);
  hold(shapes[0], b, '没有行的段落');
  hold(shapes[1], a, '有行的段落');
  const tiny = S.shapesFromLines(ctx, W, H, blocks, [[{ ...row(95, 395, 100, 5), text: '一二三四五' }], [{ ...around(a, 6), text: '六七八九十' }]]);
  assert.equal(tiny.small, 1, '小字照旧忽略');
}
{
  // 入口：没有位置、配不上、中途抛错，结果都和老办法完全一样
  const a = word(100, 100, 5, 30, [0, 0, 0]);
  const ctx = picture(() => [255, 255, 255], a);
  const blocks = [{ text: '六七八九十', box: box(95, 95, 170, 40) }];
  const old = S.findShapes(ctx, W, H, blocks);
  const located = { lines: [around(a, 6)], read: ['六七八九十'] };
  assert.notDeepEqual(S.placeShapes(ctx, W, H, blocks, located), old, '有位置时按行勾');
  assert.deepEqual(S.placeShapes(ctx, W, H, blocks, null), old);
  assert.deepEqual(S.placeShapes(ctx, W, H, blocks, { lines: [], read: [] }), old);
  const warn = console.warn;
  console.warn = () => {};
  assert.deepEqual(S.placeShapes(ctx, W, H, blocks, { lines: [{ quad: null }], read: ['六七八九十'] }), old, '坏数据抛错也退回');
  console.warn = warn;
  assert.equal(S.placeShapes(null, W, H, blocks, located).shapes[0].fallback, true, '读不到像素时退回模型的矩形');
}
{
  // 字号统一：高 1000 的图，数字都是像素
  const shape = (glyph, lines, x, h, extra = {}) => ({ glyph: glyph / H, lines, vertical: false, align: 'left', bounds: { x: x / W, y: 0, w: 0.2, h: h / H }, ...extra });
  const sizes = (list) => { S.evenSizes(list, W, H); return list.map((s) => Math.round(s.glyph * H * 10) / 10); };
  // 上下对齐的卡片：标题 21-23、正文 15-16，起点相同。正文不能被拉到标题的字号，各卡片的正文、标题各自一致
  const cards = sizes([shape(20.8, 1, 64, 30), shape(15.6, 6, 62, 114), shape(23.3, 2, 66, 52), shape(15.6, 6, 62, 112), shape(22.2, 2, 416, 50), shape(15.3, 6, 414, 112)]);
  assert.equal(new Set([cards[0], cards[2], cards[4]]).size, 1, `标题一致：${cards}`);
  assert.equal(new Set([cards[1], cards[3], cards[5]]).size, 1, `正文一致，不管在哪一列：${cards}`);
  assert.ok(cards[1] < 16 && cards[0] > 20, `标题仍比正文大：${cards}`);
  // 大小连续变化时按档切开，不会一段拉一段串成同一个字号
  const steps = sizes([10, 11, 12, 13.2, 14.5, 16, 17.6, 19.4].map((v) => shape(v, 2, 50, 40)));
  assert.ok(steps[0] < 12 && steps.at(-1) > 17, `不串成一档：${steps}`);
  // 单行量偏了（13.9，框只矮两成）：跟着同一列里一致的几段；本来就小一号的（框也细同样多）不动
  assert.equal(sizes([shape(13.9, 1, 1014, 27), shape(19.4, 1, 1011, 33), shape(19.4, 1, 1011, 30), shape(20, 1, 1011, 33)])[0], 19.4);
  assert.equal(sizes([shape(15.8, 1, 1014, 27), shape(19.4, 1, 1011, 33), shape(19.4, 1, 1011, 33), shape(19.4, 1, 1011, 33)])[0], 15.8);
  // 横排、竖排不互相影响；没找到位置的矩形不参与
  assert.deepEqual(sizes([shape(20, 2, 50, 40), shape(21, 2, 50, 40, { vertical: true }), shape(21, 2, 50, 40, { fallback: true })]), [20, 21, 21]);

  // 标题和正文并成一段：字号按正文；竖排混着注音的不按字数算，仍取中位数
  const line = (em, thick, chars) => ({ em, thick, chars });
  const merged = [line(23.6, 19.1, 16), line(23.6, 18.1, 8), line(16.7, 14.9, 34), line(11.1, 13.6, 35), line(15.6, 15.4, 27)];
  assert.equal(S.bodySize(merged, false), 15.6);
  assert.equal(S.bodySize([line(7.7, 25, 9), line(7.9, 25.4, 10), line(12, 18.1, 5), line(15.8, 17.5, 2)], true), 12);
  assert.equal(S.bodySize([line(29.2, 19.5, 11), line(25, 17.9, 11), line(30.6, 19.5, 10), line(33.3, 18.8, 8)], false), 30.6, '一样粗的几行照旧取中位数');
}
console.log('✓ 按文字配对、失败时返回 null、按检测出的行勾形状、字号统一');
