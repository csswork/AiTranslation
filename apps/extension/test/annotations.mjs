import fs from 'node:fs';
import assert from 'node:assert/strict';
new Function(fs.readFileSync(new URL('../src/lib/annotations.js', import.meta.url).pathname, 'utf8'))();
const A = globalThis.AITrAnnotations;
const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;

/* ---- 1. 新建与拖动：返回新对象，不改原来的 ---- */
{
  const rect = A.create('rect', [10, 20], { color: '#ff0000', width: 4 });
  assert.equal(rect.type, 'rect');
  assert.deepEqual([rect.x1, rect.y1, rect.x2, rect.y2], [10, 20, 10, 20]);
  const grown = A.extend(rect, [110, 70]);
  assert.notEqual(grown, rect);
  assert.deepEqual([rect.x2, rect.y2], [10, 20], '原形状不变');
  assert.deepEqual(A.bounds(grown), { x: 10, y: 20, w: 100, h: 50 });
  // 往左上拖：外接框照样规整
  assert.deepEqual(A.bounds(A.extend(rect, [0, 0])), { x: 0, y: 0, w: 10, h: 20 });
  assert.throws(() => A.create('star', [0, 0]));
  assert.notEqual(A.create('line', [0, 0]).id, A.create('line', [0, 0]).id, '每个形状 id 不同');
  console.log('✓ 新建、拖动返回新对象，外接框规整');
}

/* ---- 2. Shift：正方形、正圆，直线吸附 45° ---- */
{
  const box = A.extend(A.create('ellipse', [0, 0]), [80, -30], { shift: true });
  const b = A.bounds(box);
  assert.equal(b.w, b.h, '拉成正圆');
  assert.equal(box.y2, -80, '方向跟着拖动方向');
  const line = A.extend(A.create('arrow', [0, 0]), [100, 10], { shift: true });
  assert.ok(near(line.y2, 0) && near(line.x2, Math.hypot(100, 10)), '接近水平时吸成水平');
  const diag = A.extend(A.create('line', [0, 0]), [100, 90], { shift: true });
  assert.ok(near(diag.x2, diag.y2), '接近对角时吸成 45°');
  console.log('✓ Shift 约束：正方形 / 正圆，直线与箭头吸附 45°');
}

/* ---- 3. 画笔：追加点，太近的跳过 ---- */
{
  let pen = A.create('pen', [0, 0]);
  pen = A.extend(pen, [1, 0], { minStep: 3 });
  assert.equal(pen.points.length, 1, '离上一个点太近不加');
  pen = A.extend(pen, [5, 0], { minStep: 3 });
  pen = A.extend(pen, [5, 9], { minStep: 3 });
  assert.equal(pen.points.length, 3);
  assert.deepEqual(A.bounds(pen), { x: 0, y: 0, w: 5, h: 9 });
  assert.equal(A.isTiny(A.create('pen', [0, 0])), true, '只有一个点算误点');
  assert.equal(A.isTiny(pen), false);
  console.log('✓ 画笔追加点并跳过过密的点');
}

/* ---- 4. 误点 ---- */
{
  assert.equal(A.isTiny(A.extend(A.create('rect', [0, 0]), [2, 3])), true);
  assert.equal(A.isTiny(A.extend(A.create('rect', [0, 0]), [40, 2])), false, '扁长的框不算误点');
  assert.equal(A.isTiny(A.extend(A.create('arrow', [0, 0]), [2, 2])), true);
  assert.equal(A.isTiny(A.extend(A.create('arrow', [0, 0]), [20, 0])), false);
  console.log('✓ 拖得太短的形状算误点');
}

/* ---- 5. 点中：矩形、椭圆只认边线，线越粗越好点 ---- */
{
  const rect = A.extend(A.create('rect', [0, 0], { width: 2 }), [100, 100]);
  assert.equal(A.hit(rect, [100, 50], 4), true, '右边线上');
  assert.equal(A.hit(rect, [104, 50], 4), true, '容差内');
  assert.equal(A.hit(rect, [50, 50], 4), false, '框里面点不中，下面的形状还能选');
  const thick = { ...rect, width: 20 };
  assert.equal(A.hit(thick, [112, 50], 4), true, '粗线的感应范围更大');

  const ellipse = A.extend(A.create('ellipse', [0, 0], { width: 2 }), [200, 100]);
  assert.equal(A.hit(ellipse, [200, 50], 4), true, '右端点');
  assert.equal(A.hit(ellipse, [100, 0], 4), true, '上端点');
  assert.equal(A.hit(ellipse, [100, 50], 4), false, '中心');
  assert.equal(A.hit(ellipse, [0, 0], 4), false, '外接框角上不在边线上');

  const arrow = A.extend(A.create('arrow', [0, 0], { width: 2 }), [100, 0]);
  assert.equal(A.hit(arrow, [50, 3], 4), true);
  assert.equal(A.hit(arrow, [50, 10], 4), false);
  assert.equal(A.hit(arrow, [110, 0], 4), false, '线段端点之外');

  // 后画的在上面
  const top = A.extend(A.create('rect', [0, 0], { width: 2 }), [100, 100]);
  assert.equal(A.hitTop([rect, top], [0, 50], 4), top);
  assert.equal(A.hitTop([rect, top], [50, 50], 4), null);
  console.log('✓ 点中判断：矩形与椭圆只认边线，线段算到端点为止，后画的优先');
}

/* ---- 6. 调整点与移动 ---- */
{
  const rect = A.extend(A.create('rect', [10, 10]), [110, 60]);
  assert.equal(A.handles(rect).length, 8);
  assert.equal(A.handleAt(rect, [109, 61], 4), 'se');
  assert.equal(A.handleAt(rect, [60, 10], 4), 'n');
  assert.equal(A.handleAt(rect, [60, 35], 4), null);
  const wider = A.resize(rect, 'e', [150, 999]);
  assert.deepEqual(A.bounds(wider), { x: 10, y: 10, w: 140, h: 50 }, '拖右边只改宽度');
  const flipped = A.resize(rect, 'w', [130, 0]);
  assert.deepEqual(A.bounds(flipped), { x: 110, y: 10, w: 20, h: 50 }, '拖过对边会翻过去');
  const square = A.resize(rect, 'se', [200, 70], { shift: true });
  const sb = A.bounds(square);
  assert.equal(sb.w, sb.h, '按住 Shift 拖角保持正方形');
  assert.deepEqual([sb.x, sb.y], [10, 10], '以对角为锚点');

  const line = A.extend(A.create('line', [0, 0]), [50, 50]);
  assert.deepEqual(A.handles(line).map((h) => h.key), ['a', 'b']);
  const moved = A.resize(line, 'a', [-10, 5]);
  assert.deepEqual([moved.x1, moved.y1, moved.x2, moved.y2], [-10, 5, 50, 50], '只动拖着的那一端');
  assert.deepEqual(A.handles(A.create('pen', [0, 0])), [], '画笔只能移动');

  const shifted = A.move(rect, 5, -5);
  assert.deepEqual(A.bounds(shifted), { x: 15, y: 5, w: 100, h: 50 });
  const pen = A.move(A.extend(A.create('pen', [0, 0]), [10, 10]), 1, 2);
  assert.deepEqual(pen.points, [[1, 2], [11, 12]]);
  console.log('✓ 调整点：矩形八个、线段两端；拖边、翻转、Shift 正方形、平移');
}

/* ---- 7. 箭头头部不超过箭头长度的六成，绘制调用不出错 ---- */
{
  const short = A.extend(A.create('arrow', [0, 0], { width: 10 }), [20, 0]);
  assert.ok(A.arrowHead(short).size <= 12 + 1e-9);
  const long = A.extend(A.create('arrow', [0, 0], { width: 4 }), [300, 0]);
  const head = A.arrowHead(long);
  assert.ok(near(head.size, 4 * 3.2 + 6));
  assert.ok(head.base[0] < 300 && head.left[1] * head.right[1] < 0, '两翼分在箭杆两侧');

  const calls = [];
  const ctx = new Proxy({}, {
    get: (target, key) => (key in target ? target[key] : (...args) => calls.push([key, ...args])),
    set: (target, key, value) => { target[key] = value; return true; },
  });
  for (const type of A.TOOLS) {
    const shape = type === 'pen' ? A.extend(A.create('pen', [0, 0]), [5, 5]) : A.extend(A.create(type, [0, 0]), [40, 30]);
    A.draw(ctx, shape);
  }
  A.draw(ctx, A.create('pen', [3, 3])); // 只有一个点也画得出一个圆点
  assert.ok(calls.filter(([k]) => k === 'stroke').length >= 6);
  assert.ok(calls.some(([k]) => k === 'ellipse') && calls.some(([k]) => k === 'fill'), '椭圆用 ellipse，箭头头部填色');
  assert.equal(calls.filter(([k]) => k === 'save').length, calls.filter(([k]) => k === 'restore').length, 'save / restore 成对');
  console.log('✓ 箭头头部按线宽、受长度限制；各形状绘制正常');
}

console.log('全部通过');
