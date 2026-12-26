/**
 * 自动识别图片时，把文字块勾成贴着笔画的不规则多边形，而且各块互不重叠。
 *
 * 视觉模型只给每个文字块一个大致的矩形，文字密集时这些矩形常常互相压住，
 * 矩形也盖不准形状不规则的文字（对话框里长短不一的几列、斜排的标题）。这里：
 *   1. 在模型框四周放宽的窗口里按笔画找出这一块的字（image-render.js 的 inkBox），
 *      落在网格上作为种子；同一格被两块认领时归框更合适的那块；
 *   2. 各块从自己的笔画同时向外扩约 0.6 个字，把同一块里的行、列连成一片——
 *      两块相遇时各占到中间为止，所以每一格最多属于一块，多边形不会重叠；
 *   3. 再往回收，只在笔画外留约 0.3 个字，相邻两块之间因此留出空隙；补上中间的洞；
 *   4. 沿格子边缘勾出轮廓，简化成多边形。
 * 读不到像素（跨域图）或找不到笔画时退回模型的矩形，同样按格子分清归属。
 *
 * 纯计算，不依赖 DOM；只用到 ctx.getImageData。与 tiles.js 一样不能出现 import / export。
 */
(() => {
  /** 网格长边的格数：几百万像素的图也只要几十毫秒。 */
  const GRID = 600;
  /** 小字门槛：单个字不到图片短边的 1%（至少 8 个原图像素）。截图里的次要文字（列表的「86 ratings」）
   *  常在 1%–1.5% 之间，门槛再高时它们被丢不被丢全看模型的框画得大不大，同一列表里有的翻有的不翻。 */
  const SMALL_TEXT = 0.01;
  const SMALL_TEXT_PX = 8;
  /** 模型框的短边不到门槛的这么多倍才可能是小字：多行的块再小也不丢。 */
  const SMALL_BOX = 1.5;
  /** 向外扩多少个字，把同一块里的行、列连起来。 */
  const REACH = 0.6;
  /** 最后在笔画外留多少个字的边。 */
  const PAD = 0.3;
  /** 模型框四周放宽多少再找笔画（与 refineCover 一致）。 */
  const GROW = 0.35;
  /** 窄框的窗口在框外至少放宽这么多个字（按估计的字号）。 */
  const WIDEN = 1.2;
  /** 框的宽（高）不到这么多个字时才按 WIDEN 放宽。 */
  const NARROW = 2.5;
  /** 笔画相距不到多少个字就算同一行（或同一块）。 */
  const LINK = 0.35;
  /** 一行被几块的框同时盖住时，框住最多的比第二多出这么多才整行归它。 */
  const CLEAR = 0.2;
  /** 找到的笔画范围不到模型框的这么多，就当笔画分析失败，退回模型的框。 */
  const WEAK = 0.2;
  /** 一片至少要有这么多落在模型框里才算这一块的字。 */
  const INSIDE = 0.4;
  /** 同一块里比最大一片小这么多的碎片丢掉。 */
  const KEEP_PART = 0.1;
  /** 模型框紧贴文字时，沿阅读方向笔画（前后放宽 PAD 个字）至少要盖住框的这么多，否则把没盖住的那几列上偏离底色的格子补进来。 */
  const COVER = 0.85;
  /** 模型框里一段比这么多个字还长的空白（词间空格只有半个字左右）：中间的字没找到。 */
  const GAP = 1;
  /** 轮廓简化的容差（格）。 */
  const SIMPLIFY = 0.8;
  /** 按字的颜色找到的块，被同一种衬底（描边、气泡）围住的程度（中位数）至少这么多，才当作确实是字。 */
  const SOLID = 0.6;
  /** 按笔画勾的形状，简化容差还不小于这么多个字（与倒圆合起来往里收不到 PAD）。 */
  const SIMPLIFY_EM = 0.1;
  /**
   * 收边：先向外扩这么多个字再收回来（闭运算），只填平字与字之间的细缝，边缘不再跟着每个字起伏。
   * 只会变大；取得小，行尾长短不一的台阶照样留着，形状贴着原文。
   */
  const SMOOTH = 0.25;
  /**
   * 拐角倒圆的半径（字号的倍数）：只磨掉尖角，不做成大圆角。倒圆最多往里收约 0.35 倍半径，
   * 形状在笔画外留了 PAD（0.3 个字）的边，倒圆后旧字照样盖住。
   */
  const ROUND = 0.12;

  /** 按检测行勾形状时，同一段的行与行之间不超过两倍这么宽的空隙填平。 */
  const JOIN = 0.45;

  const DIAG = Math.SQRT2;

  /**
   * 带归属的倒角距离变换（两遍，近似欧氏距离）。
   * dist 里 0 是种子，其余为 Infinity；label 里是种子的归属，跟着最近的种子一起传开。
   */
  function propagate(dist, label, gw, gh) {
    const step = (i, j, w) => {
      const d = dist[j] + w;
      if (d < dist[i]) { dist[i] = d; label[i] = label[j]; }
    };
    for (let y = 0; y < gh; y += 1) {
      for (let x = 0; x < gw; x += 1) {
        const i = y * gw + x;
        if (x > 0) step(i, i - 1, 1);
        if (y > 0) {
          step(i, i - gw, 1);
          if (x > 0) step(i, i - gw - 1, DIAG);
          if (x < gw - 1) step(i, i - gw + 1, DIAG);
        }
      }
    }
    for (let y = gh - 1; y >= 0; y -= 1) {
      for (let x = gw - 1; x >= 0; x -= 1) {
        const i = y * gw + x;
        if (x < gw - 1) step(i, i + 1, 1);
        if (y < gh - 1) {
          step(i, i + gw, 1);
          if (x < gw - 1) step(i, i + gw + 1, DIAG);
          if (x > 0) step(i, i + gw - 1, DIAG);
        }
      }
    }
  }

  /** 每个归属格到「不属于同一块」的格子的距离；图片边缘不算边界。 */
  function inner(own, gw, gh) {
    const dist = new Float32Array(gw * gh);
    for (let i = 0; i < dist.length; i += 1) dist[i] = own[i] < 0 ? 0 : Infinity;
    const step = (i, j, w) => {
      const d = own[j] === own[i] ? dist[j] + w : w;
      if (d < dist[i]) dist[i] = d;
    };
    for (let y = 0; y < gh; y += 1) {
      for (let x = 0; x < gw; x += 1) {
        const i = y * gw + x;
        if (own[i] < 0) continue;
        if (x > 0) step(i, i - 1, 1);
        if (y > 0) {
          step(i, i - gw, 1);
          if (x > 0) step(i, i - gw - 1, DIAG);
          if (x < gw - 1) step(i, i - gw + 1, DIAG);
        }
      }
    }
    for (let y = gh - 1; y >= 0; y -= 1) {
      for (let x = gw - 1; x >= 0; x -= 1) {
        const i = y * gw + x;
        if (own[i] < 0) continue;
        if (x < gw - 1) step(i, i + 1, 1);
        if (y < gh - 1) {
          step(i, i + gw, 1);
          if (x < gw - 1) step(i, i + gw + 1, DIAG);
          if (x > 0) step(i, i + gw - 1, DIAG);
        }
      }
    }
    return dist;
  }

  /** 一块的格子：补上被它围住的空格（别的块的格子不动），再分成四连通的几片，返回保留的片。 */
  function pieces(final, id, gw, gh, bounds, keep = KEEP_PART) {
    const x0 = Math.max(0, bounds.x0 - 1);
    const y0 = Math.max(0, bounds.y0 - 1);
    const x1 = Math.min(gw - 1, bounds.x1 + 1);
    const y1 = Math.min(gh - 1, bounds.y1 + 1);
    const bw = x1 - x0 + 1;
    const bh = y1 - y0 + 1;
    const local = (x, y) => (y - y0) * bw + (x - x0);
    // 从外框往里灌，灌不到的空格就是洞
    const outside = new Uint8Array(bw * bh);
    const stack = [];
    const push = (x, y) => {
      if (x < x0 || y < y0 || x > x1 || y > y1) return;
      const k = local(x, y);
      if (outside[k] || final[y * gw + x] === id) return;
      outside[k] = 1;
      stack.push(x, y);
    };
    for (let x = x0; x <= x1; x += 1) { push(x, y0); push(x, y1); }
    for (let y = y0; y <= y1; y += 1) { push(x0, y); push(x1, y); }
    while (stack.length) {
      const y = stack.pop();
      const x = stack.pop();
      push(x + 1, y); push(x - 1, y); push(x, y + 1); push(x, y - 1);
    }
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const i = y * gw + x;
        if (!outside[local(x, y)] && final[i] < 0) final[i] = id;
      }
    }

    const seen = new Uint8Array(bw * bh);
    const parts = [];
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        if (final[y * gw + x] !== id || seen[local(x, y)]) continue;
        const cells = [];
        seen[local(x, y)] = 1;
        stack.push(x, y);
        while (stack.length) {
          const cy = stack.pop();
          const cx = stack.pop();
          cells.push(cx, cy);
          for (const [nx, ny] of [[cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]]) {
            if (nx < x0 || ny < y0 || nx > x1 || ny > y1) continue;
            const k = local(nx, ny);
            if (seen[k] || final[ny * gw + nx] !== id) continue;
            seen[k] = 1;
            stack.push(nx, ny);
          }
        }
        parts.push(cells);
      }
    }
    const largest = Math.max(0, ...parts.map((cells) => cells.length));
    return parts.filter((cells) => cells.length >= largest * keep);
  }

  /**
   * 闭运算：一块的格子先向外扩 r 格、再收回 r 格，新得到的格子补进这一块。
   * 只填平凹口（字与字之间、长短不一的行尾），原有的格子一个不少，所以盖住的旧字照样盖住。
   * 只填没有归属的格子，而且离别的块至少两格。图片外面也当作空地：
   * 字和图片边缘之间的窄缝不算凹口，不会一直铺到图片边上。
   * @param bounds 这一块的格子范围，补进来的格子会把它撑大
   */
  function closeGaps(final, id, gw, gh, bounds, r) {
    if (!(r >= 1)) return;
    const m = Math.ceil(r) + 3;
    // 局部网格可以伸出图片：图片外的格子不属于任何块
    const x0 = bounds.x0 - m;
    const y0 = bounds.y0 - m;
    const bw = bounds.x1 + m - x0 + 1;
    const bh = bounds.y1 + m - y0 + 1;
    const label = new Int32Array(bw * bh);
    const grow = new Float32Array(bw * bh);
    for (let ly = 0; ly < bh; ly += 1) {
      for (let lx = 0; lx < bw; lx += 1) {
        const gx = x0 + lx;
        const gy = y0 + ly;
        const own = gx >= 0 && gy >= 0 && gx < gw && gy < gh && final[gy * gw + gx] === id;
        grow[ly * bw + lx] = own ? 0 : Infinity;
      }
    }
    propagate(grow, label, bw, bh);
    // 收回：到「扩出去的范围之外」的距离超过 r 的格子留下
    const back = new Float32Array(bw * bh);
    for (let k = 0; k < back.length; k += 1) back[k] = grow[k] <= r ? Infinity : 0;
    propagate(back, label, bw, bh);
    const crowded = (gx, gy) => {
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          const nx = gx + dx;
          const ny = gy + dy;
          if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
          const other = final[ny * gw + nx];
          if (other >= 0 && other !== id) return true;
        }
      }
      return false;
    };
    for (let ly = 0; ly < bh; ly += 1) {
      for (let lx = 0; lx < bw; lx += 1) {
        if (!(back[ly * bw + lx] > r)) continue;
        const gx = x0 + lx;
        const gy = y0 + ly;
        if (gx < 0 || gy < 0 || gx >= gw || gy >= gh) continue;
        const gi = gy * gw + gx;
        if (final[gi] !== -1 || crowded(gx, gy)) continue;
        final[gi] = id;
        if (gx < bounds.x0) bounds.x0 = gx;
        if (gx > bounds.x1) bounds.x1 = gx;
        if (gy < bounds.y0) bounds.y0 = gy;
        if (gy > bounds.y1) bounds.y1 = gy;
      }
    }
  }

  /**
   * 多边形拐角倒圆：每个顶点换成一段二次贝塞尔曲线（控制点就是顶点，两端各沿边退 radius，
   * 最多退到边长的一半），取几个点连成折线。凸角往里收最多约 0.35 倍半径，凹角往外鼓。
   */
  function roundCorners(points, radius) {
    if (!(radius > 0) || points.length < 3) return points;
    const out = [];
    const n = points.length;
    for (let i = 0; i < n; i += 1) {
      const v = points[i];
      const p = points[(i - 1 + n) % n];
      const q = points[(i + 1) % n];
      const lp = Math.hypot(p[0] - v[0], p[1] - v[1]);
      const lq = Math.hypot(q[0] - v[0], q[1] - v[1]);
      if (!lp || !lq) { out.push(v); continue; }
      const dp = Math.min(radius, lp / 2);
      const dq = Math.min(radius, lq / 2);
      const a = [v[0] + ((p[0] - v[0]) * dp) / lp, v[1] + ((p[1] - v[1]) * dp) / lp];
      const b = [v[0] + ((q[0] - v[0]) * dq) / lq, v[1] + ((q[1] - v[1]) * dq) / lq];
      out.push(a);
      for (const t of [0.25, 0.5, 0.75]) {
        const u = 1 - t;
        out.push([u * u * a[0] + 2 * u * t * v[0] + t * t * b[0], u * u * a[1] + 2 * u * t * v[1] + t * t * b[1]]);
      }
      out.push(b);
    }
    return out;
  }

  /**
   * 沿一片格子的外缘勾出轮廓（格子角点坐标，顺时针）。
   * 每格露在外面的边都记成有向边（里面在右手边），首尾相接成环，取面积最大的那个环。
   */
  function outline(cells) {
    const inside = new Set();
    for (let i = 0; i < cells.length; i += 2) inside.add(`${cells[i]},${cells[i + 1]}`);
    const has = (x, y) => inside.has(`${x},${y}`);
    const edges = new Map();
    const add = (ax, ay, bx, by) => {
      const key = `${ax},${ay}`;
      if (!edges.has(key)) edges.set(key, []);
      edges.get(key).push([bx, by]);
    };
    for (let i = 0; i < cells.length; i += 2) {
      const x = cells[i];
      const y = cells[i + 1];
      if (!has(x, y - 1)) add(x, y, x + 1, y);
      if (!has(x + 1, y)) add(x + 1, y, x + 1, y + 1);
      if (!has(x, y + 1)) add(x + 1, y + 1, x, y + 1);
      if (!has(x - 1, y)) add(x, y + 1, x, y);
    }
    const loops = [];
    for (const [start, list] of edges) {
      while (list.length) {
        const [sx, sy] = start.split(',').map(Number);
        const loop = [[sx, sy]];
        let [px, py] = [sx, sy];
        let [cx, cy] = list.pop();
        for (let guard = 0; guard < 1e6 && !(cx === sx && cy === sy); guard += 1) {
          loop.push([cx, cy]);
          const next = edges.get(`${cx},${cy}`);
          if (!next?.length) break;
          // 两片只在一个角上相碰时这里有两条出路：优先右转，环就不会在角上交叉
          const dx = cx - px;
          const dy = cy - py;
          let pick = 0;
          if (next.length > 1) {
            const right = next.findIndex(([nx, ny]) => nx - cx === -dy && ny - cy === dx);
            pick = right >= 0 ? right : 0;
          }
          [px, py] = [cx, cy];
          [cx, cy] = next.splice(pick, 1)[0];
        }
        loops.push(loop);
      }
    }
    const area = (loop) => Math.abs(loop.reduce((sum, [x, y], i) => {
      const [nx, ny] = loop[(i + 1) % loop.length];
      return sum + x * ny - nx * y;
    }, 0)) / 2;
    return loops.reduce((best, loop) => (!best || area(loop) > area(best) ? loop : best), null);
  }

  /** 去掉共线的点，再用 Douglas-Peucker 把台阶简化成斜边（闭合多边形）。 */
  function simplify(points, tolerance = SIMPLIFY) {
    if (points.length < 4) return points;
    const n = points.length;
    const straight = points.filter((p, i) => {
      const a = points[(i - 1 + n) % n];
      const b = points[(i + 1) % n];
      return (p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0]) !== 0;
    });
    if (straight.length < 4) return straight;
    const far = (a, b, p) => {
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len = Math.hypot(dx, dy);
      if (!len) return Math.hypot(p[0] - a[0], p[1] - a[1]);
      return Math.abs(dy * p[0] - dx * p[1] + b[0] * a[1] - b[1] * a[0]) / len;
    };
    const dp = (list) => {
      let index = -1;
      let max = 0;
      for (let i = 1; i < list.length - 1; i += 1) {
        const d = far(list[0], list[list.length - 1], list[i]);
        if (d > max) { max = d; index = i; }
      }
      if (max <= tolerance) return [list[0], list[list.length - 1]];
      return [...dp(list.slice(0, index + 1)).slice(0, -1), ...dp(list.slice(index))];
    };
    // 从离起点最远的点切成两段，各自简化
    let split = 0;
    let best = -1;
    straight.forEach((p, i) => {
      const d = Math.hypot(p[0] - straight[0][0], p[1] - straight[0][1]);
      if (d > best) { best = d; split = i; }
    });
    const first = dp(straight.slice(0, split + 1));
    const second = dp([...straight.slice(split), straight[0]]);
    const out = [...first.slice(0, -1), ...second.slice(0, -1)];
    return out.length >= 3 ? out : straight;
  }

  /**
   * 把笔画格子按距离连成组：相距不超过 link 格（切比雪夫距离）的算同一组。
   * 只扫笔画格子周围，不必对整张网格做膨胀。
   */
  function strokeGroups(claims, gw, gh, link) {
    const seen = new Set();
    const groups = [];
    for (const start of claims.keys()) {
      if (seen.has(start)) continue;
      seen.add(start);
      const cells = [];
      const stack = [start];
      while (stack.length) {
        const gi = stack.pop();
        cells.push(gi);
        const x = gi % gw;
        const y = (gi / gw) | 0;
        for (let ny = Math.max(0, y - link); ny <= Math.min(gh - 1, y + link); ny += 1) {
          for (let nx = Math.max(0, x - link); nx <= Math.min(gw - 1, x + link); nx += 1) {
            const ni = ny * gw + nx;
            if (!claims.has(ni) || seen.has(ni)) continue;
            seen.add(ni);
            stack.push(ni);
          }
        }
      }
      groups.push(cells);
    }
    return groups;
  }

  /** 两个框都含这一点时，归离中心更近（按框的大小折算）的那个；都不含时同样比。 */
  function closer(a, b, x, y) {
    const inside = (r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
    const ia = inside(a);
    const ib = inside(b);
    if (ia !== ib) return ia ? a : b;
    const d = (r) => Math.hypot((x - r.x - r.w / 2) / Math.max(1, r.w), (y - r.y - r.h / 2) / Math.max(1, r.h));
    return d(a) <= d(b) ? a : b;
  }

  const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uff00-\uffef]/g;
  /** 原文是不是中日韩文字（按字排、字是方的），否则按拉丁文字算。 */
  const isCjk = (text) => {
    const chars = String(text || '').replace(/\s/g, '');
    return chars.length > 0 && (chars.match(CJK) || []).length / chars.length >= 0.3;
  };

  /**
   * 按模型给的原文字数和框的面积估字号（像素）：中日韩文每个字占约 1.25 个字号见方
   * （含行距），拉丁文字平均字宽约半个字号。模型的框有松有紧，只当参考值用。
   */
  function priorEm(text, px) {
    const chars = String(text || '').replace(/\s/g, '').length;
    if (!chars) return { em: 0, chars: 0 };
    const em = Math.sqrt((px.w * px.h) / (chars * (isCjk(text) ? 1.25 : 0.62)));
    return { em: Math.min(em, px.w, px.h), chars };
  }

  /**
   * 笔画范围和原文对得上：按量出的字号，原文的字数大致铺满这片范围
   * （中日韩文每字约一个字号见方，拉丁文字平均字宽约半个字号）。
   * 笔画分析失败时（只抓到美术字的一角、几根线条）面积和字数差得远。
   * 量出的字号也不能比按模型框估的小太多：框再松也很少超过文字面积的十几倍，
   * 一条细细的笔画量出的「字号」只有估计值的零头。
   */
  function consistent(found, em, text, prior) {
    const chars = String(text || '').replace(/\s/g, '').length;
    if (!chars || !(em > 0) || (prior > 0 && em < prior * 0.25)) return false;
    const ratio = (found.w * found.h) / (chars * em * em * (isCjk(text) ? 1 : 0.55));
    return ratio >= 0.4 && ratio <= 2.5;
  }

  /**
   * 沿阅读方向，模型框有多少落在笔画附近。横排看框里每一列（竖排看每一行）
   * 在框的范围内有没有笔画，各向放宽 reach 像素（补上字距、词间的空格）。
   * 字没找全时（挨着画面的字和画面连成一片被丢掉）框里会空出一截；
   * 只看框里的笔画，框外的画面挨得再近也不算。
   * @param hint 窗口内的模型框（像素）
   * @returns {{share:number, gap:number, covered:Uint8Array, cells:{x0,y0,x1,y1}}|null}
   *   share 是放宽后盖住的比例；gap 是两头笔画之间最长的一段空白（像素，不放宽；框两头的空边不算）；
   *   covered 是框里每一列（竖排每一行）放宽后有没有盖住，cells 是框占的格子范围
   */
  function coverage(found, hint, reach, vertical = false) {
    const { mask, cw, ch, cell } = found;
    const x0 = Math.max(0, Math.floor(hint.x / cell));
    const y0 = Math.max(0, Math.floor(hint.y / cell));
    const x1 = Math.min(cw - 1, Math.ceil((hint.x + hint.w) / cell) - 1);
    const y1 = Math.min(ch - 1, Math.ceil((hint.y + hint.h) / cell) - 1);
    const [a0, a1] = vertical ? [y0, y1] : [x0, x1];
    if (a1 < a0 || (vertical ? x1 < x0 : y1 < y0)) return null;
    const inked = new Uint8Array(a1 - a0 + 1);
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) if (mask[y * cw + x]) inked[(vertical ? y : x) - a0] = 1;
    }
    const r = Math.max(1, Math.round(reach / cell));
    const covered = new Uint8Array(inked.length);
    const next = new Int32Array(inked.length);
    for (let k = inked.length - 1, seen = Infinity; k >= 0; k -= 1) {
      if (inked[k]) seen = k;
      next[k] = seen;
    }
    let hit = 0;
    let gap = 0;
    for (let k = 0, last = -Infinity, run = 0; k < inked.length; k += 1) {
      if (inked[k]) {
        // 两头都有笔画的空白才算：框比文字宽出的空边不是没找到的字
        if (last >= 0) gap = Math.max(gap, run);
        last = k;
        run = 0;
      } else run += 1;
      if (k - last <= r || next[k] - k <= r) { covered[k] = 1; hit += 1; }
    }
    return { share: hit / inked.length, gap: gap * cell, covered, cells: { x0, y0, x1, y1 } };
  }

  /**
   * raw（窗口里偏离底色的格子）中不是字的线条：横竖都比两个半字大、格子又很稀的（对话框描边、画格边框连成的一圈），
   * 比两个字长又细的（画格边线、线条）。补漏的字时跳过它们。
   * @returns {Uint8Array} 1 = 这一格属于这样的大块
   */
  function lineCells(found, glyph) {
    const { raw, cw, ch, cell } = found;
    const em = glyph / cell;
    const out = new Uint8Array(raw.length);
    const seen = new Uint8Array(raw.length);
    const stack = [];
    for (let start = 0; start < raw.length; start += 1) {
      if (!raw[start] || seen[start]) continue;
      const cells = [];
      let x0 = cw;
      let y0 = ch;
      let x1 = -1;
      let y1 = -1;
      seen[start] = 1;
      stack.push(start);
      while (stack.length) {
        const i = stack.pop();
        cells.push(i);
        const x = i % cw;
        const y = (i / cw) | 0;
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= cw || ny >= ch) continue;
            const j = ny * cw + nx;
            if (raw[j] && !seen[j]) { seen[j] = 1; stack.push(j); }
          }
        }
      }
      const w = x1 - x0 + 1;
      const h = y1 - y0 + 1;
      // 和字连在一起的实心画面不算：字幕压在画面上时，补的正是和画面连成一片的那几个字
      if ((w > em * 2.5 && h > em * 2.5 && cells.length / (w * h) < 0.12) ||
        (Math.max(w, h) > em * 2 && Math.min(w, h) < em * 0.35)) for (const i of cells) out[i] = 1;
    }
    return out;
  }

  /**
   * 一份笔画结果像不像这段文字，越小越像：
   * 框里沿行、沿列没盖住的比例；量出的字号与原文字数对不上（面积差得远）加 1；
   * 原文有几行（模型的原文带换行）而量出的行数对不上，按差几行加分。
   */
  function judgeFound(found, block, hint, prior) {
    const vertical = block.vertical === true;
    const m = found && lineMetrics(found, block.text, vertical);
    if (!m) return Infinity;
    const across = coverage(found, hint, m.em * PAD, false)?.share ?? 0;
    const down = coverage(found, hint, m.em * PAD, true)?.share ?? 0;
    let score = 1 - Math.min(across, down);
    if (!consistent(found, m.em, block.text, prior.em)) score += 1;
    const lines = String(block.text || '').split('\n').filter((line) => line.trim()).length;
    if (lines > 1) score += (Math.abs(m.lines - lines) / lines) * 0.5;
    return score;
  }

  /**
   * a 比 b 多出来的笔画（离 b 的笔画超过 r 格）里，有多少落在模型框的那几行（竖排是那几列）里：0-1。
   */
  function extraInBand(a, b, r, hint, vertical) {
    const { cw, ch, cell } = a;
    const row = cw + 1;
    const sum = new Int32Array(row * (ch + 1));
    for (let y = 0; y < ch; y += 1) {
      for (let x = 0; x < cw; x += 1) {
        sum[(y + 1) * row + x + 1] = b.mask[y * cw + x] + sum[y * row + x + 1] + sum[(y + 1) * row + x] - sum[y * row + x];
      }
    }
    const [lo, hi] = vertical ? [hint.x / cell, (hint.x + hint.w) / cell] : [hint.y / cell, (hint.y + hint.h) / cell];
    let extra = 0;
    let inBand = 0;
    for (let k = 0; k < a.mask.length; k += 1) {
      if (!a.mask[k]) continue;
      const x = k % cw;
      const y = (k / cw) | 0;
      const xa = Math.max(0, x - r);
      const xb = Math.min(cw, x + r + 1);
      const ya = Math.max(0, y - r);
      const yb = Math.min(ch, y + r + 1);
      if (sum[yb * row + xb] - sum[ya * row + xb] - sum[yb * row + xa] + sum[ya * row + xa] > 0) continue;
      extra += 1;
      const at = (vertical ? x : y) + 0.5;
      if (at >= lo && at <= hi) inBand += 1;
    }
    return extra ? inBand / extra : 1;
  }

  /**
   * b 的笔画格子里，有多少在 a 的笔画附近（r 格以内）：0-1。a、b 是同一个窗口里找出的两份结果。
   */
  function near(a, b, r) {
    const { cw, ch } = a;
    const row = cw + 1;
    const sum = new Int32Array(row * (ch + 1));
    for (let y = 0; y < ch; y += 1) {
      for (let x = 0; x < cw; x += 1) {
        sum[(y + 1) * row + x + 1] = a.mask[y * cw + x] + sum[y * row + x + 1] + sum[(y + 1) * row + x] - sum[y * row + x];
      }
    }
    let hit = 0;
    let total = 0;
    for (let k = 0; k < b.mask.length; k += 1) {
      if (!b.mask[k]) continue;
      total += 1;
      const x = k % cw;
      const y = (k / cw) | 0;
      const xa = Math.max(0, x - r);
      const xb = Math.min(cw, x + r + 1);
      const ya = Math.max(0, y - r);
      const yb = Math.min(ch, y + r + 1);
      if (sum[yb * row + xb] - sum[ya * row + xb] - sum[yb * row + xa] + sum[ya * row + xa] > 0) hit += 1;
    }
    return total ? hit / total : 1;
  }

  /**
   * 从笔画格子里量出行（竖排是列）：字号、行数和对齐方式。
   * 沿行的方向投影，有笔画的连续区间就是一行；比别的行细得多的（注音、噪点）不算。
   * 行高比「单个笔画块的大小」稳得多：字的笔画断开、粘连成词都不影响。
   * @returns {{em:number, lines:number, align:'left'|'right'|'center'}|null} em 是像素
   */
  function lineMetrics(found, text, vertical) {
    const { mask, cw, ch, cell } = found;
    const across = vertical ? cw : ch; // 行与行排开的方向上有多少格
    const along = vertical ? ch : cw;
    const count = new Uint16Array(across);
    const lo = new Int32Array(across).fill(along);
    const hi = new Int32Array(across).fill(-1);
    for (let k = 0; k < mask.length; k += 1) {
      if (!mask[k]) continue;
      const x = k % cw;
      const y = (k / cw) | 0;
      const a = vertical ? x : y;
      const b = vertical ? y : x;
      count[a] += 1;
      if (b < lo[a]) lo[a] = b;
      if (b > hi[a]) hi[a] = b;
    }
    const peak = Math.max(...count);
    if (!peak) return null;
    const floor = Math.max(1, peak * 0.08);
    const runs = [];
    for (let a = 0; a < across; a += 1) {
      if (count[a] < floor) continue;
      const last = runs[runs.length - 1];
      if (last && last.end === a - 1) {
        last.end = a;
        last.lo = Math.min(last.lo, lo[a]);
        last.hi = Math.max(last.hi, hi[a]);
      } else runs.push({ start: a, end: a, lo: lo[a], hi: hi[a] });
    }
    const size = (r) => r.end - r.start + 1;
    const sorted = runs.map(size).sort((a, b) => a - b);
    const typical = sorted[Math.floor(sorted.length * 0.75)];
    const lines = runs.filter((r) => size(r) >= typical * 0.45);
    if (!lines.length) return null;
    const thick = lines.map(size).sort((a, b) => a - b)[lines.length >> 1] * cell;
    // 一行笔画的高度占字号的比例：汉字、假名接近满格；拉丁文字没有下伸的字母（g j p q y）时
    // 只有大写字高，有的话从上伸部量到下伸部
    const factor = isCjk(text) ? 0.92 : /[gjpqy]/.test(String(text || '')) ? 0.9 : 0.72;
    const em = thick / factor;
    let align = 'center';
    if (!vertical && lines.length >= 2) {
      const spread = (key) => (Math.max(...lines.map((r) => r[key])) - Math.min(...lines.map((r) => r[key]))) * cell;
      const tol = em * 0.6;
      const left = spread('lo');
      const right = spread('hi');
      if (left <= tol && right > tol) align = 'left';
      else if (right <= tol && left > tol) align = 'right';
    }
    return { em, lines: lines.length, align };
  }

  /** 不同块的格子挨在一起时两边各退一格：轮廓简化会偏出不到一格，留出两格就不会压到对方。 */
  function separate(final, gw, gh) {
    const touching = [];
    for (let i = 0; i < final.length; i += 1) {
      const id = final[i];
      if (id < 0) continue;
      const x = i % gw;
      const y = (i / gw) | 0;
      outer: for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
          const other = final[ny * gw + nx];
          if (other >= 0 && other !== id) { touching.push(i); break outer; }
        }
      }
    }
    for (const i of touching) final[i] = -1;
  }

  /**
   * 只有一行的横排文字看不出对齐方式：和旁边左对齐（右对齐）的多行文字起点对齐的，跟着它
   * （标题和正文、列表的各项）；找不到就居中（气泡）。
   */
  function alignSingles(shapes, width, height) {
    for (const shape of shapes) {
      if (shape.vertical || shape.lines > 1 || shape.fallback) continue;
      const tol = shape.glyph * height * 0.6;
      const x0 = shape.bounds.x * width;
      const x1 = (shape.bounds.x + shape.bounds.w) * width;
      for (const other of shapes) {
        if (other === shape || other.vertical || other.lines < 2) continue;
        if (other.align === 'left' && Math.abs(other.bounds.x * width - x0) <= tol) { shape.align = 'left'; break; }
        if (other.align === 'right' && Math.abs((other.bounds.x + other.bounds.w) * width - x1) <= tol) { shape.align = 'right'; break; }
      }
    }
  }

  /**
   * 老办法（findShapes）用：单看一段定不下来的，参照旁边的几段。
   * 同一列表里同一种样式的几项（起点对齐、量出的字号或单行形状的高矮相差不到四成）用同一个字号：每项单独量时，
   * 带下伸笔画的词（Japan、Mongolia）、框画得松紧不同的项量出来有大有小，译文跟着忽大忽小。
   */
  function harmonize(shapes, width, height) {
    alignSingles(shapes, width, height);
    const listed = shapes.filter((shape) => !shape.fallback && !shape.sfx);
    const root = listed.map((_, i) => i);
    const find = (i) => (root[i] === i ? i : (root[i] = find(root[i])));
    for (let i = 0; i < listed.length; i += 1) {
      for (let j = i + 1; j < listed.length; j += 1) {
        const a = listed[i];
        const b = listed[j];
        if (a.vertical !== b.vertical) continue;
        const least = Math.min(a.glyph, b.glyph) * height;
        // 字号量偏了的单行项（量成了 x 高度），形状的高矮仍和同列的其他项差不多
        const across = (shape) => (shape.vertical ? shape.bounds.w * width : shape.bounds.h * height);
        const single = a.lines <= 1 && b.lines <= 1;
        if (Math.max(a.glyph, b.glyph) / Math.min(a.glyph, b.glyph) > 1.4 &&
          !(single && Math.max(across(a), across(b)) / Math.min(across(a), across(b)) <= 1.4)) continue;
        // 横排看左边，竖排看上边
        const offset = a.vertical ? Math.abs(a.bounds.y - b.bounds.y) * height : Math.abs(a.bounds.x - b.bounds.x) * width;
        if (offset <= least * 0.6) root[find(i)] = find(j);
      }
    }
    const styles = new Map();
    listed.forEach((shape, i) => {
      const key = find(i);
      if (!styles.has(key)) styles.set(key, []);
      styles.get(key).push(shape);
    });
    for (const group of styles.values()) {
      if (group.length < 3) continue;
      const sizes = group.map((shape) => shape.glyph).sort((a, b) => a - b);
      const median = sizes[sizes.length >> 1];
      for (const shape of group) shape.glyph = median;
    }
  }

  /** 同一档字号里，最大的不超过最小的这么多倍。标题一般比正文大两成以上，量的误差多在一成以内。 */
  const SAME_SIZE = 1.14;

  /**
   * 按检测出的行量字号时用：每段量得已经够准，只消掉小误差，不能像 harmonize 那样按「起点对齐、差不到四成」合并：
   * 卡片上下对齐时，标题 21、正文 15.6 会被并成一组，正文放得和标题一样大。
   * 1. 单行的偶尔量偏很多（描边、底色干扰）：同一列里至少有两段单行和它的框差不多粗、字号又彼此一致，就跟它们一样。
   * 2. 全图字号差不多的归成一档，用同一个字号，不论在哪一列：从差距最大的地方切开，直到每一档都够窄，不会一段拉一段地串起来。
   */
  function evenSizes(shapes, width, height) {
    const sized = shapes.filter((shape) => !shape.fallback && !shape.sfx && shape.glyph > 0);
    const close = (a, b, times) => Math.max(a, b) / Math.min(a, b) <= times;
    const thick = (shape) => (shape.vertical ? shape.bounds.w * width : shape.bounds.h * height);
    const start = (shape) => (shape.vertical ? shape.bounds.y * height : shape.bounds.x * width);
    const measured = sized.map((shape) => shape.glyph);
    const middle = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];
    sized.forEach((shape, i) => {
      if (shape.lines > 1) return;
      const peers = sized.flatMap((other, j) => (j !== i && other.lines <= 1 && other.vertical === shape.vertical &&
        close(thick(other), thick(shape), 1.25) &&
        Math.abs(start(other) - start(shape)) <= Math.min(thick(other), thick(shape)) * 0.5 ? [j] : []));
      if (peers.length < 2) return;
      const sizes = peers.map((j) => measured[j]);
      if (!close(Math.min(...sizes), Math.max(...sizes), SAME_SIZE)) return;
      const usual = middle(sizes);
      // 本来就小一号的字，框也细同样多；只有字号偏得比框还多，才是量偏了
      const frame = middle(peers.map((j) => thick(sized[j])));
      const off = Math.max(usual, measured[i]) / Math.min(usual, measured[i]);
      if (off > SAME_SIZE && off > 1.12 * (Math.max(frame, thick(shape)) / Math.min(frame, thick(shape)))) shape.glyph = usual;
    });

    const even = (group) => {
      if (group.length < 2) return;
      if (!close(group[0].glyph, group.at(-1).glyph, SAME_SIZE)) {
        let cut = 1;
        for (let i = 2; i < group.length; i += 1) if (group[i].glyph / group[i - 1].glyph > group[cut].glyph / group[cut - 1].glyph) cut = i;
        even(group.slice(0, cut));
        even(group.slice(cut));
        return;
      }
      // 行数多的段落量得更准，按行数加权取中位数
      const total = group.reduce((sum, shape) => sum + Math.max(1, shape.lines), 0);
      let seen = 0;
      const { glyph } = group.find((shape) => (seen += Math.max(1, shape.lines)) >= total / 2);
      for (const shape of group) shape.glyph = glyph;
    };
    for (const vertical of [true, false]) even(sized.filter((shape) => Boolean(shape.vertical) === vertical).sort((a, b) => a.glyph - b.glyph));
  }

  /**
   * 把识别出的文字块勾成互不重叠的多边形。
   * @param ctx 送检那份画布（读不到像素时传 null，退回矩形）
   * @param {number} width 画布宽（ctx 为 null 时用原图尺寸）
   * @param {number} height 画布高
   * @param {Array<{text:string, box:{x,y,w,h}}>} blocks 0-1 相对坐标
   * @param {{w:number,h:number}} [natural] 原图尺寸：小字门槛按原图像素算
   * @returns {{shapes: Array<{index, text, box, polygons: number[][][], bounds, glyph, vertical, align, lines, background, fallback}>, small: number}}
   *   polygons 是 0-1 相对坐标的点列；glyph 是单个字的高度（相对图高）
   */
  function findShapes(ctx, width, height, blocks, natural = { w: width, h: height }) {
    const g = Math.max(1, Math.ceil(Math.max(width, height) / GRID));
    const gw = Math.ceil(width / g);
    const gh = Math.ceil(height / g);
    const floor = Math.max(SMALL_TEXT_PX * (width / Math.max(1, natural.w)), SMALL_TEXT * Math.min(width, height));
    const items = [];
    let small = 0;
    const boxes = blocks.map((block) => block?.box && block.box.w > 0 && block.box.h > 0
      ? { x: block.box.x * width, y: block.box.y * height, w: block.box.w * width, h: block.box.h * height }
      : null);

    // 1. 每块在自己的窗口里找笔画（不在这里分归属），记下哪些格子被哪几块认作笔画
    const claims = new Map(); // 格子 -> 认领它的 item id 列表
    const claim = (gi, id) => {
      const list = claims.get(gi);
      if (!list) claims.set(gi, [id]);
      else if (!list.includes(id)) list.push(id);
    };
    const fallbacks = [];
    blocks.forEach((block, index) => {
      const px = boxes[index];
      if (!px) return;
      let found = null;
      let wx0 = 0;
      let wy0 = 0;
      const prior = priorEm(block.text, px);
      // 音效字是画出来的美术字，笔画分析靠不住，也不需要形状（不覆盖）：直接用模型的框
      if (ctx && block.sfx !== true) {
        // 窗口在框外放宽 GROW。框只有一两列（行）宽时至少放宽一个多字：框偏了时，旁边那列字不会被窗口边截住、当成伸进来的画面
        const em = prior.em || 0;
        // 找到的字紧挨着被窗口边截掉的笔画（模型的框短了一行、偏了半行）：那一边放宽两个字再找一遍
        const extra = { left: 0, top: 0, right: 0, bottom: 0 };
        let first = null;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const padX = px.w < em * NARROW ? Math.max(px.w * GROW, em * WIDEN) : px.w * GROW;
          const padY = px.h < em * NARROW ? Math.max(px.h * GROW, em * WIDEN) : px.h * GROW;
          wx0 = Math.max(0, Math.floor(px.x - padX - extra.left - 0.01 * width));
          wy0 = Math.max(0, Math.floor(px.y - padY - extra.top - 0.01 * height));
          const wx1 = Math.min(width, Math.ceil(px.x + px.w + padX + extra.right + 0.01 * width));
          const wy1 = Math.min(height, Math.ceil(px.y + px.h + padY + extra.bottom + 0.01 * height));
          if (wx1 - wx0 >= 6 && wy1 - wy0 >= 6) {
            try {
              const { data } = ctx.getImageData(wx0, wy0, wx1 - wx0, wy1 - wy0);
              // 第二遍时提示框也往截断的那一边延伸：已经确认字延续到了框外
              const hint = { x: px.x - extra.left - wx0, y: px.y - extra.top - wy0, w: px.w + extra.left + extra.right, h: px.h + extra.top + extra.bottom };
              // 模型原来的框：「框外的实心块不是字」按它判断，延伸过的提示框会把旁边的旗子也框进来
              const core = { x: px.x - wx0, y: px.y - wy0, w: px.w, h: px.h };
              // 窗口被图片边缘截住的那几边：贴着图片边的字幕碰到它们不算「从窗口外伸进来的画面」
              const border = { left: wx0 === 0, top: wy0 === 0, right: wx1 === width, bottom: wy1 === height };
              const ink = (bgFrom) => globalThis.AITrImageRender.inkBox(data, wx1 - wx0, wy1 - wy0, hint, [], true, { ...prior, core, bgFrom, border, vertical: block.vertical === true });
              // 底色先按框里最常见的颜色找；再按框边上的颜色找一遍，两种底色不一样时
              // 留下量出的字号更接近估计值的那个（又粗又大的字，框里最常见的是字的颜色）
              found = ink('inside');
              const edge = ink('edge');
              const differs = (a, b) => Math.max(Math.abs(a.r - b.r), Math.abs(a.g - b.g), Math.abs(a.b - b.b)) > 48;
              if (edge && (!found || differs(edge.bg, found.bg))) {
                const off = (f) => {
                  const m = f && lineMetrics(f, block.text, block.vertical === true);
                  return m && prior.em ? Math.abs(Math.log(m.em / prior.em)) : Infinity;
                };
                if (off(edge) < off(found)) found = edge;
              }
              // 再按字的颜色各找一遍：框里最常见的几种颜色轮流当作字的颜色，只认接近它的像素是笔画。
              // 白字黑边的梗图、字幕压到画面上时，按「偏离底色」找会把整行字和画面连成一片丢掉；
              // 按字的颜色找，描边就把每个字和画面隔开了。框偏了、框边压在字上时底色也会取成字的颜色，
              // 所以不先定底色，几种颜色都试，留下最像这段文字的那个（judge 越小越像）。
              // 普通的黑字白底这几次的结果和原来差不多，照旧
              const fills = globalThis.AITrImageRender.hintColors(data, wx1 - wx0, wy1 - wy0, hint, 3)
                .map((inkColor) => globalThis.AITrImageRender.inkBox(data, wx1 - wx0, wy1 - wy0, hint, [], true,
                  { ...prior, core, bgFrom: 'edge', inkColor, border, vertical: block.vertical === true }))
                .filter(Boolean);
              const judge = (f) => judgeFound(f, block, hint, prior);
              // 每个字都被同一种衬底围住的结果优先；都是的话笔画面积大的优先：白字黑边时白字和黑描边都「被围住」
              // （白字被描边围着，描边被白字和底色夹着），但字的笔画粗、描边只是细细一圈，抗锯齿的灰边更少；
              // 实测几张图上字的面积都是描边、灰边的 2–30 倍。其次按分数
              const solid = (f) => f.outline?.enclosed >= SOLID;
              const area = (f) => f.mask.reduce((sum, v) => sum + v, 0);
              const best = fills.reduce((a, f) => {
                if (!a) return f;
                if (solid(f) !== solid(a)) return solid(f) ? f : a;
                if (solid(f)) return area(f) > area(a) ? f : a;
                return judge(f) < judge(a) ? f : a;
              }, null);
              if (best && (!found || (best.cw === found.cw && best.ch === found.ch))) {
                const r = Math.max(1, Math.round((prior.em || 0) * PAD / best.cell));
                const covers = found && near(best, found, r);
                // 原来什么也没找到，或者找到的明显不是这段字（量出的字号和字数对不上）：按字的颜色找到的像字就用。
                // 原来找到的像字：只有按字的颜色找到的几乎包住了原来的笔画、又多找到一截，
                // 而且多出来的大都在模型框的那几行里（漏掉的一行、压在画面上的字），才换。
                // 字边缘的抗锯齿灰色、消息后面的时间、框外的画面也会「多找到一截」，但不在框的行里
                // 原来找到的框里空着三成以上，按字的颜色找到的又好得多（不到三成的分），也换
                const was = found ? judge(found) : Infinity;
                // 原来找到的已经像这段文字、又认出了几种颜色的字（气泡里黑字夹着红字、蓝字）：
                // 按一种字的颜色找只能找到其中一种，不换；也不换成同色的画面线条（手、头发的轮廓）
                if (found?.colors > 1 && was < 0.5) { /* 保留原来的结果 */ } else
                // 按字的颜色找到的是带描边的字、每个字都被描边围住：这是很强的证据，只要像这段文字（分数 < 1）就用它。
                // 模型的框偏了时，原来的结果可能是框里的画面（衣服褶皱），按框打分反而很好看
                // 原来找到的已经很像（分数 < 0.2）、按字色找到的明显更差时不换：框偏了一点、取到的「字色」是旁边相近的颜色（米色的被子），
              // 它也每块都被同一种颜色围住，却带进了大片画面
              if (solid(best) && judge(best) < 1 && !(was < 0.2 && judge(best) > was + 0.2)) found = best;
                else if (was >= 1 ? judge(best) < 0.5
                  : (was >= 0.3 && judge(best) < was * 0.3) ||
                    (covers >= 0.9 && covers - near(found, best, r) > 0.03 && extraInBand(best, found, r, hint, block.vertical === true) >= 0.7)) found = best;
              }
            } catch {
              found = null;
            }
          }
          if (attempt) {
            // 放大后反而找不到了、或者不如第一遍像这段文字（按模型原来的框打分）：用第一遍的结果
            // 第二遍只能在截断的那一边往外接：要包住第一遍找到的字，其余几边不动（否则是放大窗口后带进来的画面）
            const score = (f, x0, y0) => judgeFound(f, block, { x: px.x - x0, y: px.y - y0, w: px.w, h: px.h }, prior);
            const edges = (f, x0, y0) => ({ left: f.x + x0, top: f.y + y0, right: f.x + x0 + f.w, bottom: f.y + y0 + f.h });
            const extends_ = (a, b) => {
              const tol = Math.max(em, b.glyph || 0) * 0.5;
              const p0 = edges(a, first.wx0, first.wy0);
              const p1 = edges(b, wx0, wy0);
              return ['left', 'top', 'right', 'bottom'].every((side) => {
                const out = side === 'left' || side === 'top' ? p0[side] - p1[side] : p1[side] - p0[side];
                return out >= -tol && (extra[side] > 0 || out <= tol);
              });
            };
            if (!found || !extends_(first.found, found) || score(found, wx0, wy0) > score(first.found, first.wx0, first.wy0)) ({ found, wx0, wy0 } = first);
            break;
          }
          // 只看一行行（竖排一列列）排下去的方向：漏掉的是整行（列）字
          const along = block.vertical === true ? ['left', 'right'] : ['top', 'bottom'];
          const sides = found?.cut ? Object.keys(found.cut).filter((side) => along.includes(side)) : [];
          if (!sides.length) break;
          first = { found, wx0, wy0 };
          const more = Math.max(em, found.glyph || 0) * 2;
          for (const side of sides) extra[side] = more;
        }
      }
      let metrics = found ? lineMetrics(found, block.text, block.vertical === true) : null;
      // 找到的笔画只占模型框的一小角：可能是笔画分析失败（描边加填色的音效字、花体标题），
      // 也可能只是模型的框太松（框住了整个气泡）。笔画范围和字数、量出的字号对得上就是后者，
      // 照常按笔画勾形状；对不上才直接用模型的框
      if (found && found.w * found.h < px.w * px.h * WEAK && !(metrics && consistent(found, metrics.em, block.text, prior.em))) {
        found = null;
        metrics = null;
      }
      // 字号按行（竖排按列）的粗细量，偏离估计值太远时拉回来；找不到笔画时就用估计值。
      // 估计值按模型框和笔画范围各算一次取小的：框太松时按框估的字号会大出一倍
      // 排版字号、向外扩的距离都按它
      const tight = found ? priorEm(block.text, { w: found.w, h: found.h }).em : 0;
      const guess = (tight > 0 ? Math.min(prior.em || tight, tight) : prior.em) || Math.min(px.w, px.h);
      const glyph = metrics ? Math.min(guess * 1.8, Math.max(guess * 0.5, metrics.em)) : guess;
      // 模型框紧贴着文字（框的大小和字数、量出的字号对得上），笔画却只盖住框的一部分：
      // 字压在照片上时，挨着画面的字会和画面连成一片、当成画面丢掉（带描边的字幕）。
      // 这时把没盖住的那几列（竖排是行）上偏离底色的格子也算作笔画，补上没找到的字
      const vertical = block.vertical === true;
      const cover = found && metrics && consistent(px, metrics.em, block.text, prior.em)
        ? coverage(found, { x: px.x - wx0, y: px.y - wy0, w: px.w, h: px.h }, glyph * PAD, vertical) : null;
      if (cover && found.raw && (cover.share < COVER || cover.gap > glyph * GAP)) {
        // 只补框里没盖住的那几列（竖排是行）上确实偏离底色的格子：框两头的空白、气泡外的背景都不补
        // 只补两头已找到的笔画之间的空缺（框比文字长出的那截不补：那里常是气泡描边、画格边线）
        const { covered, cells } = cover;
        const lines = lineCells(found, glyph);
        const first = covered.indexOf(1);
        const last = covered.lastIndexOf(1);
        const gapAt = (k) => !covered[k] && (first < 0 || (k > first && k < last));
        for (let y = cells.y0; y <= cells.y1; y += 1) {
          for (let x = cells.x0; x <= cells.x1; x += 1) {
            const k = y * found.cw + x;
            if (found.raw[k] && !lines[k] && gapAt(vertical ? y - cells.y0 : x - cells.x0)) found.mask[k] = 1;
          }
        }
      }
      // 只丢真正的小字：模型框本身很小（单行小字），而且量出来的字也小。
      // 字号可能量偏（画面纹理、笔画粘连），所以不单凭它判断
      const boxSide = Math.min(px.w, px.h);
      const size = found ? Math.min(glyph, found.w, found.h) : boxSide;
      if (boxSide < floor * SMALL_BOX && size < floor) { small += 1; return; }
      const item = { id: items.length, index, block, px, glyph, fallback: !found,
        align: metrics?.align || 'center', lines: metrics?.lines || 0, bg: found?.bg || null, ink: found?.ink || null };
      items.push(item);
      if (!found) { fallbacks.push(item); return; }
      const { cell, cw, mask } = found;
      for (let k = 0; k < mask.length; k += 1) {
        if (!mask[k]) continue;
        const x = wx0 + (k % cw) * cell;
        const y = wy0 + ((k / cw) | 0) * cell;
        for (let gy = Math.floor(y / g); gy <= Math.min(gh - 1, Math.floor((y + cell - 1) / g)); gy += 1) {
          for (let gx = Math.floor(x / g); gx <= Math.min(gw - 1, Math.floor((x + cell - 1) / g)); gx += 1) {
            claim(gy * gw + gx, item.id);
          }
        }
      }
    });

    // 2. 笔画按字距连成行（或一整块），整行归框住它最多的那块：
    //    模型的框互相压住时，按单个笔画就近分会把一行字拆给两块
    const owner = new Int32Array(gw * gh).fill(-1);
    const glyphs = items.filter((item) => !item.fallback).map((item) => item.glyph).sort((a, b) => a - b);
    const link = glyphs.length ? Math.max(1, Math.round((glyphs[glyphs.length >> 1] * LINK) / g)) : 1;
    const groups = strokeGroups(claims, gw, gh, link);
    const contains = (r, gi) => {
      const x = ((gi % gw) + 0.5) * g;
      const y = (((gi / gw) | 0) + 0.5) * g;
      return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
    };
    for (const cells of groups) {
      const ids = [...new Set(cells.flatMap((gi) => claims.get(gi)))];
      let pick = ids.length === 1 ? ids[0] : -1;
      if (pick < 0) {
        const share = ids.map((id) => cells.filter((gi) => contains(items[id].px, gi)).length / cells.length);
        const order = ids.map((id, k) => k).sort((a, b) => share[b] - share[a]);
        if (share[order[0]] - share[order[1]] >= CLEAR) pick = ids[order[0]];
      }
      for (const gi of cells) {
        if (pick >= 0) { owner[gi] = pick; continue; }
        // 分不清整行归谁：逐格归框更合适的那块
        const x = ((gi % gw) + 0.5) * g;
        const y = (((gi / gw) | 0) + 0.5) * g;
        owner[gi] = claims.get(gi).reduce((best, id) =>
          (best < 0 || closer(items[best].px, items[id].px, x, y) === items[id].px ? id : best), -1);
      }
    }
    // 没有笔画可依的块：整个模型框都当种子，与别的块重叠的部分照样分清归属
    for (const item of fallbacks) {
      const { px } = item;
      for (let gy = Math.floor(px.y / g); gy < Math.min(gh, Math.ceil((px.y + px.h) / g)); gy += 1) {
        for (let gx = Math.floor(px.x / g); gx < Math.min(gw, Math.ceil((px.x + px.w) / g)); gx += 1) {
          const gi = gy * gw + gx;
          const current = owner[gi];
          if (current >= 0 && (!items[current].fallback ||
            closer(items[current].px, px, (gx + 0.5) * g, (gy + 0.5) * g) !== px)) continue;
          owner[gi] = item.id;
        }
      }
    }

    // 各块同时向外扩：谁先到归谁
    const dist = new Float32Array(gw * gh);
    const label = new Int32Array(owner);
    for (let i = 0; i < dist.length; i += 1) dist[i] = owner[i] >= 0 ? 0 : Infinity;
    propagate(dist, label, gw, gh);
    const reach = items.map((item) => (item.fallback ? 0 : (item.glyph * REACH) / g));
    const pad = items.map((item) => (item.fallback ? 0 : (item.glyph * PAD) / g));
    const own = new Int32Array(gw * gh).fill(-1);
    for (let i = 0; i < own.length; i += 1) if (label[i] >= 0 && dist[i] <= reach[label[i]]) own[i] = label[i];

    // 往回收：只在笔画外留一圈边，扩出来连接行列的部分保留
    const depth = inner(own, gw, gh);
    const final = new Int32Array(gw * gh).fill(-1);
    const bounds = items.map(() => ({ x0: gw, y0: gh, x1: -1, y1: -1 }));
    for (let i = 0; i < final.length; i += 1) {
      const id = own[i];
      if (id < 0) continue;
      if (depth[i] > reach[id] - pad[id] || dist[i] <= pad[id]) {
        final[i] = id;
        const b = bounds[id];
        const x = i % gw;
        const y = (i / gw) | 0;
        if (x < b.x0) b.x0 = x;
        if (x > b.x1) b.x1 = x;
        if (y < b.y0) b.y0 = y;
        if (y > b.y1) b.y1 = y;
      }
    }

    separate(final, gw, gh);

    // 收边：每块填平自己的凹口（只填没人要的格子，和别的块之间仍隔两格）。退回模型矩形的块本来就是方的，不用收
    for (const item of items) {
      if (item.fallback || bounds[item.id].x1 < 0) continue;
      closeGaps(final, item.id, gw, gh, bounds[item.id], (item.glyph * SMOOTH) / g);
    }

    const shapes = [];
    for (const item of items) {
      if (bounds[item.id].x1 < 0) continue;
      // 大半落在模型框外的碎片多半是旁边的画面线条，丢掉（至少留下框住最多的一片）
      const all = pieces(final, item.id, gw, gh, bounds[item.id]);
      const share = (cells) => {
        let hit = 0;
        for (let k = 0; k < cells.length; k += 2) {
          const x = (cells[k] + 0.5) * g;
          const y = (cells[k + 1] + 0.5) * g;
          if (x >= item.px.x && x <= item.px.x + item.px.w && y >= item.px.y && y <= item.px.y + item.px.h) hit += 1;
        }
        return hit / Math.max(1, cells.length / 2);
      };
      const shares = all.map(share);
      const best = Math.max(0, ...shares);
      const polygons = all.filter((cells, k) => shares[k] >= INSIDE || shares[k] === best)
        .map(outline)
        .filter(Boolean)
        // 简化的容差跟着字号（约 0.1 个字）：小图一格就是一像素，固定 0.8 格会留下一像素的台阶，放大看是一排小锯齿
        .map((loop) => simplify(loop, item.fallback ? SIMPLIFY : Math.max(SIMPLIFY, (item.glyph * SIMPLIFY_EM) / g)))
        // 拐角倒圆；退回模型矩形的块外面没有留边，不倒圆，免得露出框角上的字
        .map((poly) => (item.fallback ? poly : roundCorners(poly, (item.glyph * ROUND) / g)))
        .map((poly) => poly.map(([x, y]) => [Math.min(1, Math.max(0, (x * g) / width)), Math.min(1, Math.max(0, (y * g) / height))]));
      if (!polygons.length) continue;
      const xs = polygons.flat().map((p) => p[0]);
      const ys = polygons.flat().map((p) => p[1]);
      const x0 = Math.min(...xs);
      const y0 = Math.min(...ys);
      shapes.push({
        index: item.index,
        text: item.block.text,
        box: item.block.box,
        polygons,
        bounds: { x: x0, y: y0, w: Math.max(...xs) - x0, h: Math.max(...ys) - y0 },
        glyph: item.glyph / height,
        vertical: item.block.vertical === true,
        // 横排多行时原文的对齐方式：译文照着排
        align: item.align,
        lines: item.lines,
        // 文字的底色（模型框里最常见的颜色）：铺底色用它，比在形状外沿取色准
        background: item.bg,
        // 文字本身的颜色：译文沿用
        ink: item.ink,
        // 音效字：不覆盖原图，译文小字标在旁边
        sfx: item.block.sfx === true,
        fallback: item.fallback,
      });
    }
    harmonize(shapes, width, height);
    return { shapes, small };
  }

  /**
   * 一段的字号：各行的中位数。模型有时把标题和正文并成一段，标题字大、字少，按行数取会把正文放大，
   * 这时按字数取。只认横排、量得大的那几行框也确实更粗的：竖排读出的字里混着注音，字数不可靠。
   * @param {Array<{em: number, thick: number, chars: number}>} lines
   */
  function bodySize(lines, vertical) {
    const middle = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];
    const usual = middle(lines.map((line) => line.em));
    if (vertical || lines.length < 3) return usual;
    const half = lines.reduce((sum, line) => sum + line.chars, 0) / 2;
    let seen = 0;
    const body = [...lines].sort((a, b) => a.em - b.em).find((line) => (seen += line.chars) > half)?.em;
    if (!body || body >= usual) return usual;
    const title = lines.filter((line) => line.em > body * 1.2);
    const rest = lines.filter((line) => line.em <= body * 1.2);
    return title.length && Math.min(...title.map((line) => line.thick)) > middle(rest.map((line) => line.thick)) * 1.15 ? body : usual;
  }

  /**
   * 按检测出的一行，量字号、底色和字的颜色。位置已经准了，这里只看像素。
   * 底色：先取框外一圈最常见的颜色，量出字的上下边以后改取紧挨着字的那一条（框比气泡大时，框外是气泡外面的颜色）；
   * 字的颜色：偏离底色的像素里最常见的一种；它要是正好夹在底色和离底色最远的那种颜色中间，
   * 就只是笔画边缘的过渡色，改用最远的那种。
   * 字号有两种量法：沿行的方向投影字的颜色，量出字有多高；中日韩文一个字占一个字号的长度，用行长除以读出的字数。
   * 检测框的粗细不能直接当字号：它比字大多少忽大忽小（实测 1.0–1.9 倍）。
   * @param art strangers 认出的画面线条（窄气泡两侧的描边常在框里），量的时候跳过
   */
  function lineLook(ctx, width, height, line, vertical, text, art = null) {
    const Render = globalThis.AITrImageRender;
    const [p, q, r] = line.quad;
    const sides = [Math.hypot(q[0] - p[0], q[1] - p[1]), Math.hypot(r[0] - q[0], r[1] - q[1])];
    const short = Math.min(...sides);
    const long = Math.max(...sides);
    const chars = String(text || '').replace(/\s/g, '');
    const cjk = isCjk(text);
    // 行长除以字数：框两头各比字长出一点，合起来约 0.4 个字。混着拉丁字母、只有一两个字时不准，不用
    const pitch = chars.length >= 3 && (chars.match(CJK) || []).length >= chars.length * 0.8 && long > short * 1.5
      ? Math.min(short, long / (chars.length + 0.4)) : 0; // 字距拉得很开时会偏大，字不会比框还粗
    const guess = pitch || short / (cjk ? 1.5 : 1.35);
    const x0 = Math.max(0, Math.floor(line.x0));
    const y0 = Math.max(0, Math.floor(line.y0));
    const w = Math.min(width, Math.ceil(line.x1)) - x0;
    const h = Math.min(height, Math.ceil(line.y1)) - y0;
    const none = { em: guess, ring: [], ink: null };
    if (!ctx || w < 4 || h < 4) return none;
    try {
      const ring = Render.ringStrips({ x: x0, y: y0, w, h }, width, height, Math.max(2, Math.round(short * 0.09)))
        .map((strip) => ctx.getImageData(strip.x, strip.y, strip.w, strip.h));
      const bg = Render.dominantColor(ring);
      const { data } = ctx.getImageData(x0, y0, w, h);
      const off = (i, c) => Math.max(Math.abs(data[i] - c.r), Math.abs(data[i + 1] - c.g), Math.abs(data[i + 2] - c.b));
      const skip = (i) => {
        if (!art) return false;
        const x = x0 + ((i / 4) % w) - art.x0;
        const y = y0 + (((i / 4) / w) | 0) - art.y0;
        return x >= 0 && y >= 0 && x < art.w && y < art.h && art.kind[y * art.w + x] === 3;
      };
      const far = [];
      let hidden = 0;
      for (let i = 0; i < data.length; i += 4) {
        const d = off(i, bg);
        if (d < 64) continue;
        if (skip(i)) hidden += 1; else far.push(d);
      }
      // 字和画面粘成一块时整行都被认作画面：这时不跳过
      if (hidden > (hidden + far.length) * 0.6) return lineLook(ctx, width, height, line, vertical, text);
      const most = (least) => {
        const marked = new Uint8ClampedArray(data.length);
        for (let i = 0; i < data.length; i += 4) if (off(i, bg) >= least && !skip(i)) marked.set([data[i], data[i + 1], data[i + 2], 255], i);
        return Render.dominantColor([{ data: marked }]);
      };
      const [common, farthest] = far.length ? [most(64), most(Math.max(64, far.sort((c, d) => c - d)[Math.floor(far.length * 0.9)] * 0.7))] : [];
      const gap = (c, d) => Math.max(Math.abs(c.r - d.r), Math.abs(c.g - d.g), Math.abs(c.b - d.b));
      const between = common && farthest && gap(common, bg) + gap(common, farthest) <= gap(bg, farthest) * 1.15;
      const ink = (between ? farthest : common) || null;
      // 倾斜的字投影会糊成一片
      if (!ink || Math.abs(Math.sin(2 * Math.atan2(q[1] - p[1], q[0] - p[0]))) > 0.12) return { ...none, ring, ink };
      const across = vertical ? w : h;
      const count = new Uint32Array(across);
      for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) if (off((y * w + x) * 4, ink) <= 60 && !skip((y * w + x) * 4)) count[vertical ? x : y] += 1;
      // 连着的几排算一条，只隔一两排的接上；留墨最多的那条，旁边的注音、气泡描边是另外几条
      // 拉丁文字的上伸部分（L、d、F）只有几根竖线，门槛要低
      const floor = Math.max(1, Math.max(...count) * (cjk ? 0.1 : 0.04));
      const join = short * 0.06;
      const runs = [];
      let best = null;
      for (let i = 0; i < across; i += 1) {
        if (count[i] < floor) continue;
        let run = runs.at(-1);
        if (run && i - run.end - 1 <= join) { run.end = i; run.mass += count[i]; }
        else runs.push(run = { start: i, end: i, mass: count[i] });
        if (!best || run.mass >= best.mass) best = run;
      }
      // 字的高度占字号的比例，同 lineMetrics
      const size = best.end - best.start + 1;
      // 下伸的字母（g p y）太少时够不上门槛，那一截落在这一条外面，量到的仍是大写字高
      let below = 0;
      while (best.end + 1 + below < across && count[best.end + 1 + below] > 0) below += 1;
      const tail = !cjk && below >= size * 0.15;
      // 拉丁文字量到的高度：全是 a e o 这样的矮字母只有 0.52 个字号，有大写或上伸部的 0.72，再算上下伸部多 0.2
      const tall = /[^\p{Ll}\s\p{P}]|[bdfhklt]/u.test(text) ? 0.72 : 0.52;
      const em = size / (cjk ? 0.92 : /[gjpqy]/.test(text) && !tail ? tall + 0.18 : tall);
      const trusted = pitch ? Math.abs(Math.log(em / pitch)) < 0.22 : em > short * 0.4 && em < short * (cjk ? 1.05 : 1.5);
      // 检测框对小字偏松（能比字大近一倍，会压到气泡描边、分隔线）：按量出的上下边收紧。
      // 其余几条都很细（描边、分隔线）才收；有一定宽度的可能是注音、断开的笔画，收了会露出来。
      // 少数字母才有的下伸部分没算进这一条里，下边多留一点
      const from = vertical ? x0 : y0;
      const fine = runs.every((run) => run === best || run.end - run.start + 1 < size * 0.25);
      // 字的下边：连同紧接在下面、够不上门槛的那几排（几个字母的尾巴）
      const foot = (unit) => from + best.end + 1 + Math.min(below, unit * 0.3);
      const clip = (unit) => (fine ? [from + best.start - unit * 0.3, foot(unit) + unit * 0.3] : null);
      // 字所在的那一条，连同紧挨着的描边（白字黑边）：遮盖让开画面线条时，这里不让
      const band = (unit) => (fine ? [from + best.start - unit * 0.12, foot(unit) + unit * 0.12] : null);
      // 量出的高矮和字数对不上（多半混进了注音）：字号用推算的
      if (!trusted) return { ...none, ring, ink, clip: clip(guess), band: band(guess) };
      const beside = [[best.start - em * 0.3, best.start - em * 0.1], [best.end + 1 + em * (tail ? 0.3 : 0.12), best.end + 1 + em * (tail ? 0.42 : 0.32)]]
        .map(([a, b]) => [Math.max(0, Math.round(from + a)), Math.min(vertical ? width : height, Math.round(from + b))])
        .filter(([a, b]) => b > a)
        .map(([a, b]) => (vertical ? ctx.getImageData(a, y0, b - a, h) : ctx.getImageData(x0, a, w, b - a)));
      return { em, ring: beside.length ? beside : ring, ink, mass: best.mass, clip: clip(em), band: band(em) };
    } catch {
      return none;
    }
  }

  /**
   * 认出一段文字周围不是字的线条（气泡描边、伸进来的画面）：偏离底色的像素连成块，
   * 伸到这几行外面去的、又大又空的一圈就是画面。
   * @returns {{x0, y0, w, h, kind: Uint8Array, parts: number[][]}|null} kind 是 1 底色、2 字、3 画面；
   *   parts 是每个字块的外接框 [x0, y0, x1, y1]（画布坐标）。读不到像素、范围太大、底色不干净时返回 null
   */
  function strangers(ctx, width, height, lines, em, bg) {
    if (!ctx || !bg) return null;
    const x0 = Math.max(0, Math.floor(Math.min(...lines.map((line) => line.x0)) - em));
    const y0 = Math.max(0, Math.floor(Math.min(...lines.map((line) => line.y0)) - em));
    const w = Math.min(width, Math.ceil(Math.max(...lines.map((line) => line.x1)) + em)) - x0;
    const h = Math.min(height, Math.ceil(Math.max(...lines.map((line) => line.y1)) + em)) - y0;
    // 整页的大段文字不查：量大，旁边也多半没有描边
    if (w < 1 || h < 1 || w * h > 1_500_000) return null;
    let data;
    try { ({ data } = ctx.getImageData(x0, y0, w, h)); } catch { return null; }
    const dark = (i) => Math.max(Math.abs(data[i * 4] - bg.r), Math.abs(data[i * 4 + 1] - bg.g), Math.abs(data[i * 4 + 2] - bg.b)) >= 64;
    const slack = em * 0.2;
    const near = (x, y) => lines.some((line) => x >= line.x0 - slack && x <= line.x1 + slack && y >= line.y0 - slack && y <= line.y1 + slack);
    const kind = new Uint8Array(w * h);
    const parts = [];
    for (let start = 0; start < w * h; start += 1) {
      if (kind[start]) continue;
      if (!dark(start)) { kind[start] = 1; continue; }
      const part = [start];
      kind[start] = 2;
      let out = 0;
      let edge = false;
      const box = [Infinity, Infinity, -Infinity, -Infinity];
      for (let k = 0; k < part.length; k += 1) {
        const i = part[k];
        const x = i % w;
        const y = (i / w) | 0;
        box[0] = Math.min(box[0], x0 + x);
        box[1] = Math.min(box[1], y0 + y);
        box[2] = Math.max(box[2], x0 + x);
        box[3] = Math.max(box[3], y0 + y);
        if (!near(x0 + x, y0 + y)) out += 1;
        // 图片自己的边缘不算「伸出去」
        if ((x === 0 && x0 > 0) || (y === 0 && y0 > 0) || (x === w - 1 && x0 + w < width) || (y === h - 1 && y0 + h < height)) edge = true;
        for (let ny = Math.max(0, y - 1); ny <= Math.min(h - 1, y + 1); ny += 1) {
          for (let nx = Math.max(0, x - 1); nx <= Math.min(w - 1, x + 1); nx += 1) {
            const j = ny * w + nx;
            if (kind[j]) continue;
            if (dark(j)) { kind[j] = 2; part.push(j); } else kind[j] = 1;
          }
        }
      }
      // 又大又空的一圈：小气泡的描边会整个落在检测框里
      const [bw, bh] = [box[2] - box[0] + 1, box[3] - box[1] + 1];
      const hollow = Math.min(bw, bh) > em * 1.6 && part.length < bw * bh * 0.2;
      if (edge || hollow || out > part.length * 0.3) for (const i of part) kind[i] = 3;
      else parts.push(box);
    }
    // 只在干净的底色（气泡、文字框）上才认：照片、渐变底上字的描边、阴影会和画面连成一片，让开就露出旧字的边。
    // 实测气泡里不挨着字和线条的像素 93% 以上正好是底色，照片上不到 90%；线条只占框里的一小部分
    let flat = 0;
    let rest = 0;
    let art = 0;
    let all = 0;
    for (let i = 0; i < w * h; i += 1) {
      const x = i % w;
      const y = (i / w) | 0;
      if (!near(x0 + x, y0 + y)) continue;
      all += 1;
      if (kind[i] === 3) art += 1;
      if (kind[i] !== 1) continue;
      if ((x > 0 && kind[i - 1] > 1) || (x < w - 1 && kind[i + 1] > 1) || (y > 0 && kind[i - w] > 1) || (y < h - 1 && kind[i + w] > 1)) continue;
      rest += 1;
      if (Math.max(Math.abs(data[i * 4] - bg.r), Math.abs(data[i * 4 + 1] - bg.g), Math.abs(data[i * 4 + 2] - bg.b)) <= 16) flat += 1;
    }
    if (flat < rest * 0.92 || art > all * 0.12) return null;
    return { x0, y0, w, h, kind, parts };
  }

  /**
   * 遮盖让开画面线条：检测框在字的四周留了边，气泡小的时候会压到描边。画面经过的格子标成 -2（不盖，也不当凹口填平）。
   * 字所在的那一条始终要盖（记在 core 里），字和描边粘在一起时也不会露出旧字。
   */
  function giveWay(item, final, core, g, gw, gh) {
    const { art, vertical, glyph: em } = item;
    const keep = (x0, y0, x1, y1) => {
      for (let gy = Math.max(0, Math.floor(y0 / g)); gy <= Math.min(gh - 1, Math.floor(y1 / g)); gy += 1) {
        for (let gx = Math.max(0, Math.floor(x0 / g)); gx <= Math.min(gw - 1, Math.floor(x1 / g)); gx += 1) {
          if (final[gy * gw + gx] === item.id) core[gy * gw + gx] = 1;
        }
      }
    };
    for (const line of item.lines) {
      if (!art || !line.band) { keep(line.x0, line.y0, line.x1, line.y1); continue; }
      const [lo, hi] = vertical ? [line.y0, line.y1] : [line.x0, line.x1];
      // 两头到第一个、最后一个字为止
      let first = Infinity;
      let last = -Infinity;
      for (const [x0, y0, x1, y1] of art.parts) {
        const [a, b, c, d] = vertical ? [x0, x1, y0, y1] : [y0, y1, x0, x1];
        if ((a + b) / 2 < line.band[0] || (a + b) / 2 > line.band[1] || (c + d) / 2 < lo || (c + d) / 2 > hi) continue;
        first = Math.min(first, c);
        last = Math.max(last, d);
      }
      // 再往外、到框边以内的那一截：满是画面的笔画，多半是和描边粘成一块的字，也要盖；只是描边掠过就不管
      const glued = (a, b) => {
        let ink = 0;
        let area = 0;
        for (let along = Math.max(0, Math.ceil(a)); along < b; along += 1) {
          for (let across = Math.max(0, Math.ceil(line.band[0])); across < line.band[1]; across += 1) {
            const [x, y] = vertical ? [across - art.x0, along - art.y0] : [along - art.x0, across - art.y0];
            if (x < 0 || y < 0 || x >= art.w || y >= art.h) continue;
            area += 1;
            if (art.kind[y * art.w + x] === 3) ink += 1;
          }
        }
        return ink > area * 0.2;
      };
      const [inner, outer] = [lo + em * 0.35, hi - em * 0.35];
      const from = first === Infinity || glued(inner, first) ? inner : first - em * 0.12;
      const to = last === -Infinity || glued(last, outer) ? outer : last + em * 0.12;
      if (vertical) keep(line.band[0], from, line.band[1], to);
      else keep(from, line.band[0], to, line.band[1]);
    }
    if (!art) return;
    for (let y = 0; y < art.h; y += 1) {
      for (let x = 0; x < art.w; x += 1) {
        if (art.kind[y * art.w + x] !== 3) continue;
        // 线条边缘的过渡色也让开
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            const gx = Math.floor((art.x0 + x + dx) / g);
            const gy = Math.floor((art.y0 + y + dy) / g);
            if (gx < 0 || gy < 0 || gx >= gw || gy >= gh) continue;
            const gi = gy * gw + gx;
            if (!core[gi] && (final[gi] === item.id || final[gi] === -1)) final[gi] = -2;
          }
        }
      }
    }
  }

  /**
   * 按检测出的行勾形状：每段盖住自己那几行（见 text-lines.js），不再从大模型给的框里猜哪些像素是字。
   * 没有配上行的段落、音效字仍按 findShapes 的老办法。
   * @param {Array<Array<{quad: number[][], text: string}>>} rows 与 blocks 等长，每段的行，坐标 0-1
   * @param {Array<{quad: number[][]}>} [others] 不翻译的文字（标题下的灰色小字、时间），遮盖让开它们
   * @returns 与 findShapes 相同
   */
  function shapesFromLines(ctx, width, height, blocks, rows, natural = { w: width, h: height }, others = []) {
    const { measure } = globalThis.AITrTextLines;
    const g = Math.max(1, Math.ceil(Math.max(width, height) / GRID));
    const gw = Math.ceil(width / g);
    const gh = Math.ceil(height / g);
    const floor = Math.max(SMALL_TEXT_PX * (width / Math.max(1, natural.w)), SMALL_TEXT * Math.min(width, height));
    const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];
    const items = [];
    const rest = new Set();
    let small = 0;
    blocks.forEach((block, index) => {
      const lines = rows[index].map(({ quad, text }) => ({ ...measure(quad.map(([x, y]) => [x * width, y * height])), text }));
      if (!lines.length || block.sfx === true) { rest.add(index); return; }
      const vertical = block.vertical === true;
      // 注音比正文细得多，只跟着盖住，不参与量字号、数行数
      const thickest = Math.max(...lines.map((line) => line.thick));
      const main = lines.filter((line) => line.thick >= thickest * 0.6);
      let looks = main.map((line) => lineLook(ctx, width, height, line, vertical, line.text || block.text));
      // 先按初步的底色认出画面线条，再排除它们重量一遍
      const art = strangers(ctx, width, height, lines, median(looks.map((look) => look.em)),
        globalThis.AITrImageRender.dominantColor(looks.flatMap((look) => look.ring)));
      if (art?.kind.includes(3)) looks = main.map((line) => lineLook(ctx, width, height, line, vertical, line.text || block.text, art));
      main.forEach((line, i) => { line.clip = looks[i].clip; line.band = looks[i].band; });
      const glyph = bodySize(main.map((line, i) => ({ em: looks[i].em, thick: line.thick, chars: String(line.text || '').length })), vertical);
      if (glyph < floor) { small += 1; return; }
      // 同一行可能检测成前后几截（词间空得大时），并成一行再数、再看对齐
      const bands = [];
      const [from, to] = vertical ? ['x0', 'x1'] : ['y0', 'y1'];
      for (const line of [...main].sort((m, n) => m[from] - n[from])) {
        const row = bands.find((r) => Math.min(r[to], line[to]) - Math.max(r[from], line[from]) > 0.5 * Math.min(r[to] - r[from], line[to] - line[from]));
        if (!row) { bands.push({ x0: line.x0, y0: line.y0, x1: line.x1, y1: line.y1 }); continue; }
        row.x0 = Math.min(row.x0, line.x0);
        row.y0 = Math.min(row.y0, line.y0);
        row.x1 = Math.max(row.x1, line.x1);
        row.y1 = Math.max(row.y1, line.y1);
      }
      // 横排多行：各行起点对齐、终点参差是左对齐，反之右对齐。
      // 居中的几行长短相近时起点也差不多对齐，所以还要比中线更齐才算
      let align = 'center';
      if (!vertical && bands.length >= 2) {
        const spread = (of) => Math.max(...bands.map(of)) - Math.min(...bands.map(of));
        const tol = glyph * 0.6;
        const left = spread((row) => row.x0);
        const right = spread((row) => row.x1);
        const middle = spread((row) => (row.x0 + row.x1) / 2);
        if (left <= tol && right > tol && left < middle) align = 'left';
        else if (right <= tol && left > tol && right < middle) align = 'right';
      }
      const inked = looks.filter((look) => look.ink).sort((a, b) => (b.mass || 0) - (a.mass || 0));
      items.push({ id: items.length, index, block, lines, art, vertical, glyph, align, count: bands.length,
        background: globalThis.AITrImageRender.dominantColor(looks.flatMap((look) => look.ring)),
        ink: inked[0]?.ink || null });
    });

    // 各行落到格子上。两行的框略有重叠时，格子归离中线更近的那一行
    const final = new Int32Array(gw * gh).fill(-1);
    const near = new Float32Array(gw * gh).fill(Infinity);
    const bounds = items.map(() => ({ x0: gw, y0: gh, x1: -1, y1: -1 }));
    for (const item of items) {
      for (const line of item.lines) {
        const [a, b, , d] = line.quad;
        const lu = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const lv = Math.hypot(d[0] - a[0], d[1] - a[1]) || 1;
        const u = [(b[0] - a[0]) / lu, (b[1] - a[1]) / lu];
        const v = [(d[0] - a[0]) / lv, (d[1] - a[1]) / lv];
        // 沾到一点的格子也算，再留一点边：轮廓简化、倒圆会往里收一点
        const pad = line.thick * 0.06 + g / 2;
        for (let gy = Math.max(0, Math.floor((line.y0 - pad) / g)); gy <= Math.min(gh - 1, Math.floor((line.y1 + pad) / g)); gy += 1) {
          for (let gx = Math.max(0, Math.floor((line.x0 - pad) / g)); gx <= Math.min(gw - 1, Math.floor((line.x1 + pad) / g)); gx += 1) {
            const px = (gx + 0.5) * g - a[0];
            const py = (gy + 0.5) * g - a[1];
            const s = px * u[0] + py * u[1];
            const t = px * v[0] + py * v[1];
            if (s < -pad || s > lu + pad || t < -pad || t > lv + pad) continue;
            const across = ((item.vertical ? gx : gy) + 0.5) * g;
            if (line.clip && (across < line.clip[0] - g / 2 || across > line.clip[1] + g / 2)) continue;
            const off = lu < lv ? Math.abs(s - lu / 2) / lu : Math.abs(t - lv / 2) / lv;
            const gi = gy * gw + gx;
            if (off >= near[gi]) continue;
            near[gi] = off;
            final[gi] = item.id;
          }
        }
      }
    }
    for (let i = 0; i < final.length; i += 1) {
      if (final[i] < 0) continue;
      const b = bounds[final[i]];
      const x = i % gw;
      const y = (i / gw) | 0;
      if (x < b.x0) b.x0 = x;
      if (x > b.x1) b.x1 = x;
      if (y < b.y0) b.y0 = y;
      if (y > b.y1) b.y1 = y;
    }
    // 让开伸进来的气泡描边、画面线条
    const core = new Uint8Array(gw * gh);
    for (const item of items) giveWay(item, final, core, g, gw, gh);
    // 不翻译的文字盖住就没了：除了字本身所在的那一条，都让开
    for (const { quad } of others) {
      const line = measure(quad.map(([x, y]) => [x * width, y * height]));
      // 检测框比字大一圈，让开的范围往里收一点
      const inset = line.thick * 0.12;
      for (let gy = Math.max(0, Math.floor((line.y0 + inset) / g)); gy <= Math.min(gh - 1, Math.floor((line.y1 - inset) / g)); gy += 1) {
        for (let gx = Math.max(0, Math.floor((line.x0 + inset) / g)); gx <= Math.min(gw - 1, Math.floor((line.x1 - inset) / g)); gx += 1) {
          const gi = gy * gw + gx;
          if (!core[gi]) final[gi] = -2;
        }
      }
    }
    separate(final, gw, gh);
    // 同一段的行与行之间、行尾的凹口填平，连成一片
    for (const item of items) if (bounds[item.id].x1 >= 0) closeGaps(final, item.id, gw, gh, bounds[item.id], (item.glyph * JOIN) / g);

    const shapes = [];
    for (const item of items) {
      if (bounds[item.id].x1 < 0) continue;
      // 让开描边以后，描边外侧会剩下一小条，里面没有字的都不要
      const polygons = pieces(final, item.id, gw, gh, bounds[item.id], 0)
        .filter((cells) => cells.some((x, k) => k % 2 === 0 && core[cells[k + 1] * gw + x]))
        .map(outline)
        .filter(Boolean)
        .map((loop) => simplify(loop, Math.max(SIMPLIFY, (item.glyph * SIMPLIFY_EM) / g)))
        .map((poly) => roundCorners(poly, (item.glyph * ROUND) / g))
        .map((poly) => poly.map(([x, y]) => [Math.min(1, Math.max(0, (x * g) / width)), Math.min(1, Math.max(0, (y * g) / height))]));
      if (!polygons.length) continue;
      const xs = polygons.flat().map((p) => p[0]);
      const ys = polygons.flat().map((p) => p[1]);
      const x0 = Math.min(...xs);
      const y0 = Math.min(...ys);
      shapes.push({
        index: item.index, text: item.block.text, box: item.block.box, polygons,
        bounds: { x: x0, y: y0, w: Math.max(...xs) - x0, h: Math.max(...ys) - y0 },
        glyph: item.glyph / height, vertical: item.vertical, align: item.align, lines: item.count,
        background: item.background, ink: item.ink, sfx: false, fallback: false,
      });
    }
    if (rest.size) {
      // 老办法要看到全部段落才分得清归属，算完只取没配上行的那几段
      const old = findShapes(ctx, width, height, blocks, natural).shapes.filter((shape) => rest.has(shape.index));
      small += rest.size - old.length;
      shapes.push(...old);
      shapes.sort((a, b) => a.index - b.index);
    }
    alignSingles(shapes, width, height);
    evenSizes(shapes, width, height);
    return { shapes, small };
  }

  /**
   * 本机检测到了每一行的位置时，按行给各段勾形状。
   * @param {{lines, read}|null} located text-lines.js 的 find 结果
   * @returns 同 findShapes；没有位置、配不上、中途出任何错都是 null，由调用方用原来的办法
   */
  function locatedShapes(ctx, width, height, blocks, located, natural = { w: width, h: height }) {
    if (!ctx || !located) return null;
    try {
      const matched = globalThis.AITrTextLines.match(blocks, located, width, height, ctx);
      const found = matched && shapesFromLines(ctx, width, height, blocks, matched.rows, natural, matched.others);
      return found?.shapes.length ? found : null;
    } catch (err) {
      console.warn('[Huaci] image text lines:', err?.message);
      return null;
    }
  }

  /** 自动识别用的入口（右键翻译图片、截图翻译）：有本机检测的位置就按行勾，否则按 findShapes 的老办法。 */
  function placeShapes(ctx, width, height, blocks, located, natural = { w: width, h: height }) {
    return locatedShapes(ctx, width, height, blocks, located, natural) || findShapes(ctx, width, height, blocks, natural);
  }

  /**
   * 量一块范围里单个字的大小（相对图高）：用户新画或改过的形状没有模型给的字号。
   * 读不到像素或找不到笔画时返回 0。
   */
  function measureGlyph(ctx, width, height, box) {
    if (!ctx || !box) return 0;
    const x0 = Math.max(0, Math.floor(box.x * width));
    const y0 = Math.max(0, Math.floor(box.y * height));
    const x1 = Math.min(width, Math.ceil((box.x + box.w) * width));
    const y1 = Math.min(height, Math.ceil((box.y + box.h) * height));
    if (x1 - x0 < 6 || y1 - y0 < 6) return 0;
    try {
      const { data } = ctx.getImageData(x0, y0, x1 - x0, y1 - y0);
      const found = globalThis.AITrImageRender.inkBox(data, x1 - x0, y1 - y0, { x: 0, y: 0, w: x1 - x0, h: y1 - y0 });
      return found ? found.glyph / height : 0;
    } catch {
      return 0;
    }
  }

  globalThis.AITrTextShapes = { GRID, findShapes, shapesFromLines, evenSizes, bodySize, locatedShapes, placeShapes, measureGlyph, outline, simplify, roundCorners, priorEm, lineMetrics, coverage, isCjk };
})();
