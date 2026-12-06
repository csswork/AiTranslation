/**
 * 截图标注的矢量形状：矩形边框、圆圈（椭圆）、箭头、直线和画笔。
 * 只管几何与绘制，不碰 DOM：截图编辑器（content/screenshot.js）负责交互。
 * 坐标一律是截图原图的像素，预览与导出各自按比例缩放画布。
 */
(() => {
  if (globalThis.AITrAnnotations) return;

  const TOOLS = ['rect', 'ellipse', 'arrow', 'line', 'pen'];
  /** 矩形、椭圆的八个调整点，按外接框的相对位置。 */
  const BOX_HANDLES = [
    ['nw', 0, 0], ['n', 0.5, 0], ['ne', 1, 0], ['e', 1, 0.5],
    ['se', 1, 1], ['s', 0.5, 1], ['sw', 0, 1], ['w', 0, 0.5],
  ];

  let serial = 0;
  const nextId = () => `a${Date.now().toString(36)}${(serial += 1).toString(36)}`;
  const isBox = (shape) => shape.type === 'rect' || shape.type === 'ellipse';
  const isSegment = (shape) => shape.type === 'arrow' || shape.type === 'line';

  /** 按下鼠标时新建一个形状（起点与终点重合，拖动时再 extend）。 */
  function create(type, [x, y], { color = '#ef4444', width = 4 } = {}) {
    if (!TOOLS.includes(type)) throw new Error(`Unknown annotation: ${type}`);
    const base = { id: nextId(), type, color, width };
    return type === 'pen' ? { ...base, points: [[x, y]] } : { ...base, x1: x, y1: y, x2: x, y2: y };
  }

  /** Shift：矩形、椭圆拉成正方形、正圆；直线、箭头吸附到 45° 的整数倍。 */
  function constrain(shape, x, y) {
    const dx = x - shape.x1;
    const dy = y - shape.y1;
    if (isBox(shape)) {
      const side = Math.max(Math.abs(dx), Math.abs(dy));
      return [shape.x1 + Math.sign(dx || 1) * side, shape.y1 + Math.sign(dy || 1) * side];
    }
    const len = Math.hypot(dx, dy);
    const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
    return [shape.x1 + Math.cos(angle) * len, shape.y1 + Math.sin(angle) * len];
  }

  /**
   * 拖动中更新终点；画笔追加一个点（离上一个点不到 minStep 时跳过，免得点太密）。
   * 返回新对象，不改原来的形状。
   */
  function extend(shape, [x, y], { shift = false, minStep = 0 } = {}) {
    if (shape.type === 'pen') {
      const last = shape.points[shape.points.length - 1];
      if (last && Math.hypot(x - last[0], y - last[1]) < minStep) return shape;
      return { ...shape, points: [...shape.points, [x, y]] };
    }
    const [x2, y2] = shift ? constrain(shape, x, y) : [x, y];
    return { ...shape, x2, y2 };
  }

  /** 外接框（不含线宽）。 */
  function bounds(shape) {
    if (shape.type === 'pen') {
      const xs = shape.points.map((p) => p[0]);
      const ys = shape.points.map((p) => p[1]);
      const x = Math.min(...xs);
      const y = Math.min(...ys);
      return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
    }
    const x = Math.min(shape.x1, shape.x2);
    const y = Math.min(shape.y1, shape.y2);
    return { x, y, w: Math.abs(shape.x2 - shape.x1), h: Math.abs(shape.y2 - shape.y1) };
  }

  /** 拖得太短（误点）的形状不留。min 是原图像素。 */
  function isTiny(shape, min = 4) {
    if (shape.type === 'pen') return shape.points.length < 2;
    const { w, h } = bounds(shape);
    if (isSegment(shape)) return Math.hypot(w, h) < min;
    return w < min && h < min;
  }

  function segmentDistance([px, py], [ax, ay], [bx, by]) {
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }

  /** 点到形状线条的距离（矩形、椭圆只算边线：框里面是截图内容，点了应能选中下面的形状）。 */
  function distance(shape, point) {
    const [px, py] = point;
    if (shape.type === 'pen') {
      const pts = shape.points;
      if (pts.length === 1) return Math.hypot(px - pts[0][0], py - pts[0][1]);
      let best = Infinity;
      for (let i = 1; i < pts.length; i += 1) best = Math.min(best, segmentDistance(point, pts[i - 1], pts[i]));
      return best;
    }
    if (isSegment(shape)) return segmentDistance(point, [shape.x1, shape.y1], [shape.x2, shape.y2]);
    const { x, y, w, h } = bounds(shape);
    if (shape.type === 'rect') {
      return Math.min(
        segmentDistance(point, [x, y], [x + w, y]),
        segmentDistance(point, [x + w, y], [x + w, y + h]),
        segmentDistance(point, [x, y + h], [x + w, y + h]),
        segmentDistance(point, [x, y], [x, y + h]),
      );
    }
    // 椭圆：按归一化半径与 1 的差估算到边线的距离，对细长椭圆也够用
    const rx = Math.max(w / 2, 0.5);
    const ry = Math.max(h / 2, 0.5);
    const nx = (px - (x + rx)) / rx;
    const ny = (py - (y + ry)) / ry;
    const r = Math.hypot(nx, ny);
    if (r === 0) return Math.min(rx, ry);
    // 沿射线回到边线上的点
    const ex = x + rx + (nx / r) * rx;
    const ey = y + ry + (ny / r) * ry;
    return Math.hypot(px - ex, py - ey);
  }

  /** tolerance：原图像素，编辑器按屏幕上的几个像素换算。线越粗越好点中。 */
  function hit(shape, point, tolerance = 6) {
    return distance(shape, point) <= tolerance + shape.width / 2;
  }

  /** 从上往下（后画的在上面）找点中的形状。 */
  function hitTop(shapes, point, tolerance) {
    for (let i = shapes.length - 1; i >= 0; i -= 1) {
      if (hit(shapes[i], point, tolerance)) return shapes[i];
    }
    return null;
  }

  /** 选中时显示的调整点：矩形、椭圆八个，直线、箭头两端，画笔没有（只能移动）。 */
  function handles(shape) {
    if (isSegment(shape)) return [{ key: 'a', x: shape.x1, y: shape.y1 }, { key: 'b', x: shape.x2, y: shape.y2 }];
    if (!isBox(shape)) return [];
    const { x, y, w, h } = bounds(shape);
    return BOX_HANDLES.map(([key, fx, fy]) => ({ key, x: x + fx * w, y: y + fy * h }));
  }

  function handleAt(shape, [px, py], tolerance = 6) {
    let best = null;
    let bestDist = Infinity;
    for (const handle of handles(shape)) {
      const d = Math.hypot(px - handle.x, py - handle.y);
      if (d <= tolerance && d < bestDist) { best = handle.key; bestDist = d; }
    }
    return best;
  }

  /** 平移，返回新对象。 */
  function move(shape, dx, dy) {
    if (shape.type === 'pen') return { ...shape, points: shape.points.map(([x, y]) => [x + dx, y + dy]) };
    return { ...shape, x1: shape.x1 + dx, y1: shape.y1 + dy, x2: shape.x2 + dx, y2: shape.y2 + dy };
  }

  /**
   * 拖动调整点。直线、箭头直接改那一端；矩形、椭圆先规整成左上 → 右下，
   * 再改对应的边（拖过对边会翻转，规整后照常可用）。shift 同新建时的约束。
   */
  function resize(shape, key, [px, py], { shift = false } = {}) {
    if (isSegment(shape)) {
      if (key === 'a') {
        const flipped = { ...shape, x1: shape.x2, y1: shape.y2 };
        const [x, y] = shift ? constrain(flipped, px, py) : [px, py];
        return { ...shape, x1: x, y1: y };
      }
      const [x, y] = shift ? constrain(shape, px, py) : [px, py];
      return { ...shape, x2: x, y2: y };
    }
    if (!isBox(shape)) return shape;
    const { x, y, w, h } = bounds(shape);
    let left = x;
    let top = y;
    let right = x + w;
    let bottom = y + h;
    if (key.includes('w')) left = px;
    if (key.includes('e')) right = px;
    if (key.includes('n')) top = py;
    if (key.includes('s')) bottom = py;
    if (shift && key.length === 2) {
      // 拖角时保持正方形：以对角为锚点
      const side = Math.max(Math.abs(right - left), Math.abs(bottom - top));
      if (key.includes('w')) left = right - side; else right = left + side;
      if (key.includes('n')) top = bottom - side; else bottom = top + side;
    }
    return { ...shape, x1: left, y1: top, x2: right, y2: bottom };
  }

  /** 箭头头部：长度随线宽变，但不超过整支箭头的六成。 */
  function arrowHead(shape) {
    const len = Math.hypot(shape.x2 - shape.x1, shape.y2 - shape.y1);
    const size = Math.min(len * 0.6, shape.width * 3.2 + 6);
    const angle = Math.atan2(shape.y2 - shape.y1, shape.x2 - shape.x1);
    const spread = Math.PI / 7;
    return {
      size,
      tip: [shape.x2, shape.y2],
      left: [shape.x2 - size * Math.cos(angle - spread), shape.y2 - size * Math.sin(angle - spread)],
      right: [shape.x2 - size * Math.cos(angle + spread), shape.y2 - size * Math.sin(angle + spread)],
      // 箭杆停在头部中间，粗线的平头不会从尖角两侧露出来
      base: [shape.x2 - size * 0.7 * Math.cos(angle), shape.y2 - size * 0.7 * Math.sin(angle)],
    };
  }

  /** 画一个形状。ctx 已经按原图坐标缩放好。 */
  function draw(ctx, shape) {
    ctx.save();
    ctx.strokeStyle = shape.color;
    ctx.fillStyle = shape.color;
    ctx.lineWidth = shape.width;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    if (shape.type === 'rect') {
      const { x, y, w, h } = bounds(shape);
      ctx.rect(x, y, w, h);
      ctx.stroke();
    } else if (shape.type === 'ellipse') {
      const { x, y, w, h } = bounds(shape);
      ctx.ellipse(x + w / 2, y + h / 2, Math.max(w / 2, 0.5), Math.max(h / 2, 0.5), 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (shape.type === 'line') {
      ctx.moveTo(shape.x1, shape.y1);
      ctx.lineTo(shape.x2, shape.y2);
      ctx.stroke();
    } else if (shape.type === 'arrow') {
      const head = arrowHead(shape);
      ctx.moveTo(shape.x1, shape.y1);
      ctx.lineTo(...head.base);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(...head.tip);
      ctx.lineTo(...head.left);
      ctx.lineTo(...head.right);
      ctx.closePath();
      ctx.lineWidth = Math.max(1, shape.width / 2);
      ctx.fill();
      ctx.stroke();
    } else if (shape.type === 'pen') {
      const [first, ...rest] = shape.points;
      ctx.moveTo(first[0], first[1]);
      if (!rest.length) ctx.lineTo(first[0] + 0.01, first[1]);
      for (const [x, y] of rest) ctx.lineTo(x, y);
      ctx.stroke();
    }
    ctx.restore();
  }

  globalThis.AITrAnnotations = {
    TOOLS, create, extend, bounds, isTiny, distance, hit, hitTop, handles, handleAt, move, resize, arrowHead, draw,
  };
})();
