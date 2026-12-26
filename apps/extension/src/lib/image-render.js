/**
 * 把译文画回图上：取相近背景色、选文字颜色、断行定字号，以及合成整张新图。
 *
 * 弹窗预览（DOM 覆盖层）和导出的图片用同一套配色和遮盖范围，
 * 看到的就是下载的。全部在本机完成，图片不会因为导出而上传。
 *
 * 纯计算部分不依赖 DOM，可以单独测；renderImage / toBlob 需要 canvas。
 * 与 tiles.js 一样不能出现 import / export。
 */
(() => {
  /** 背景色选项：自动取相近色、深色半透明（旧样式）、白、黑、自定义。 */
  const FILLS = ['auto', 'dark', 'white', 'black', 'custom'];
  const DARK = { bg: 'rgba(17, 20, 26, 0.82)', fg: '#ffffff' };
  const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", ' +
    '"Hiragino Sans GB", "Microsoft YaHei", "Noto Sans", sans-serif';
  const LINE_HEIGHT = 1.2;
  /** Chrome 画布的单边与总面积上限，超过会画不出来（toBlob 得到 null）。 */
  const MAX_SIDE = 16384;
  const MAX_AREA = 120000000;
  /** 识别框往往贴着笔画，四周放出一点，免得露出原文的边角。 */
  const LINE_PAD = 0.12;
  /** 整段按行高放出的比例：整段译文往往比原文长，要留点地方。 */
  const REGION_PAD = 0.3;

  const clamp01 = (v) => Math.min(1, Math.max(0, v));
  const toHex = ({ r, g, b }) =>
    `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;

  function parseHex(value) {
    const m = /^#([0-9a-f]{6})$/i.exec(String(value || ''));
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return { r: n >> 16, g: (n >> 8) & 255, b: n & 255 };
  }

  /** WCAG 相对亮度。 */
  function luminance({ r, g, b }) {
    const lin = (v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  }

  /** 黑字和白字里对比度更高的那个。 */
  function textColorFor(rgb) {
    const l = luminance(rgb);
    return (l + 0.05) / 0.05 >= 1.05 / (l + 0.05) ? '#111111' : '#ffffff';
  }

  /**
   * 选项 + 采样结果 → 实际的背景色与文字颜色。
   * 「自动」取不到颜色（跨域读不到像素）时退回深色半透明。
   */
  function paint(mode, custom, sampled) {
    if (mode === 'white') return { bg: '#ffffff', fg: '#111111' };
    if (mode === 'black') return { bg: '#000000', fg: '#ffffff' };
    if (mode === 'custom') {
      const c = parseHex(custom) || { r: 255, g: 255, b: 255 };
      return { bg: toHex(c), fg: textColorFor(c) };
    }
    if (mode === 'auto' && sampled) return { bg: toHex(sampled), fg: textColorFor(sampled) };
    return DARK;
  }

  /**
   * 若干条像素带里最常见的颜色，作为「相近色」。
   * 颜色先量化（每通道 16 级）再取众数，桶内取真实平均值：
   * 文字笔画、噪点、轻微渐变都不会把结果拉偏。
   * @param {Array<{data: Uint8ClampedArray}>} strips ImageData 一类的对象
   * @returns {{r:number,g:number,b:number}|null}
   */
  function dominantColor(strips) {
    const buckets = new Map();
    for (const strip of strips) {
      const data = strip?.data;
      if (!data) continue;
      const pixels = data.length >> 2;
      // 大选区的边很长，抽样到一两千个点就足够稳定
      const step = Math.max(1, Math.floor(pixels / 1500));
      for (let i = 0; i < pixels; i += step) {
        const p = i << 2;
        if (data[p + 3] < 16) continue; // 透明像素没有颜色可言
        const key = ((data[p] >> 4) << 8) | ((data[p + 1] >> 4) << 4) | (data[p + 2] >> 4);
        let bucket = buckets.get(key);
        if (!bucket) buckets.set(key, (bucket = { n: 0, r: 0, g: 0, b: 0 }));
        bucket.n += 1;
        bucket.r += data[p];
        bucket.g += data[p + 1];
        bucket.b += data[p + 2];
      }
    }
    let best = null;
    for (const bucket of buckets.values()) if (!best || bucket.n > best.n) best = bucket;
    return best ? { r: best.r / best.n, g: best.g / best.n, b: best.b / best.n } : null;
  }

  /**
   * 文字框外沿四条像素带的位置（像素）。只看外沿不看框内：框内是笔画，
   * 混进来会让背景色偏向文字颜色。框贴着图片边缘时那一侧没有外沿，
   * 四边都没有（选区就是整张图）才退回框内的一圈。
   */
  function ringStrips(rect, width, height, band = 4) {
    const x0 = Math.max(0, Math.floor(rect.x));
    const y0 = Math.max(0, Math.floor(rect.y));
    const x1 = Math.min(width, Math.ceil(rect.x + rect.w));
    const y1 = Math.min(height, Math.ceil(rect.y + rect.h));
    const left = Math.max(0, x0 - band);
    const right = Math.min(width, x1 + band);
    const outside = [
      { x: left, y: Math.max(0, y0 - band), w: right - left, h: y0 - Math.max(0, y0 - band) },
      { x: left, y: y1, w: right - left, h: Math.min(height, y1 + band) - y1 },
      { x: left, y: y0, w: x0 - left, h: y1 - y0 },
      { x: x1, y: y0, w: right - x1, h: y1 - y0 },
    ].filter((s) => s.w > 0 && s.h > 0);
    if (outside.length) return outside;
    const inner = Math.max(1, Math.min(band, Math.floor((x1 - x0) / 4), Math.floor((y1 - y0) / 4)));
    return [
      { x: x0, y: y0, w: x1 - x0, h: inner },
      { x: x0, y: y1 - inner, w: x1 - x0, h: inner },
    ].filter((s) => s.w > 0 && s.h > 0);
  }

  /** 在画布上取一个框的相近色（像素坐标）。画布被跨域污染时返回 null。 */
  /**
   * 底色是不是渐变：比较形状外沿上下、左右两对色带。两头都和文字的底色相近（同一片背景）、
   * 彼此又有明显差别，就返回过渡的方向和两头的颜色；否则返回 null（单色）。
   * @param {{r,g,b}} base 文字的底色
   */
  function gradientAt(ctx, rect, width, height, base) {
    if (!ctx || !base) return null;
    const gap = (a, b) => Math.max(Math.abs(a.r - b.r), Math.abs(a.g - b.g), Math.abs(a.b - b.b));
    const band = 4;
    const x0 = Math.max(0, Math.floor(rect.x));
    const y0 = Math.max(0, Math.floor(rect.y));
    const x1 = Math.min(width, Math.ceil(rect.x + rect.w));
    const y1 = Math.min(height, Math.ceil(rect.y + rect.h));
    const strip = (x, y, w, h) => {
      if (w <= 0 || h <= 0 || x < 0 || y < 0 || x + w > width || y + h > height) return null;
      try { return dominantColor([ctx.getImageData(x, y, w, h)]); } catch { return null; }
    };
    const pairs = [
      { axis: 'y', from: strip(x0, y0 - band, x1 - x0, band), to: strip(x0, y1, x1 - x0, band) },
      { axis: 'x', from: strip(x0 - band, y0, band, y1 - y0), to: strip(x1, y0, band, y1 - y0) },
    ].filter((p) => p.from && p.to && gap(p.from, base) <= 60 && gap(p.to, base) <= 60)
      .map((p) => ({ ...p, diff: gap(p.from, p.to) }))
      .filter((p) => p.diff >= 10)
      .sort((a, b) => b.diff - a.diff);
    return pairs.length ? { axis: pairs[0].axis, from: pairs[0].from, to: pairs[0].to } : null;
  }

  function sampleAt(ctx, rect, width, height) {
    try {
      return dominantColor(ringStrips(rect, width, height).map((s) => ctx.getImageData(s.x, s.y, s.w, s.h)));
    } catch {
      return null;
    }
  }

  /**
   * 实际遮盖的范围（0-1 相对坐标）。识别出的单行文字四周放出一点，免得露出原文边角；
   * 合成的整段（选区里的文字、AI 分出的段落）盖住各行的外接框，按行高多放出一些，
   * 整段译文往往比原文长，不至于贴边。选区里的段限制在选区以内；
   * 选区里没有文字坐标可依时铺满选区。
   */
  function coverBox(item, natural) {
    const region = item.region != null;
    const grouped = item.textBox != null;
    if (!natural?.w || !natural?.h || (region && !grouped)) return item.box;
    const base = grouped ? item.textBox : item.box;
    const lineHeight = grouped && item.fontMax ? item.fontMax : base.h;
    const padPx = Math.max(1, lineHeight * natural.h * (grouped ? REGION_PAD : LINE_PAD));
    const px = padPx / natural.w;
    const py = padPx / natural.h;
    const bound = region ? item.box : { x: 0, y: 0, w: 1, h: 1 };
    const x0 = Math.max(bound.x, base.x - px);
    const y0 = Math.max(bound.y, base.y - py);
    const x1 = Math.min(bound.x + bound.w, base.x + base.w + px);
    const y1 = Math.min(bound.y + bound.h, base.y + base.h + py);
    return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
  }

  /* ------------------------------------------------------ 按笔画校正 */

  /** 与底色差多少算笔画（各通道最大差值）。JPEG 噪点一般在 20 以内，灰色网点约 40。 */
  const INK_DIFF = 64;
  /** 字和它四周（描边、衬底）的颜色至少差这么多，才算「每个字都被同一种衬底围住」。 */
  const CONTRAST = 128;

  /**
   * 提示框里最常见的几种颜色（量化后取众数，彼此至少差 INK_DIFF），按出现次数排。
   * 用作「字的颜色」的候选：白字黑边的字压在照片上时，框里最多的是字的白色、描边的黑色和画面的颜色。
   * @returns {Array<{r,g,b}>}
   */
  function hintColors(data, width, height, hint, count = 3) {
    const x0 = Math.max(0, Math.floor(hint.x));
    const y0 = Math.max(0, Math.floor(hint.y));
    const x1 = Math.min(width, Math.ceil(hint.x + hint.w));
    const y1 = Math.min(height, Math.ceil(hint.y + hint.h));
    if (x1 - x0 < 4 || y1 - y0 < 4) return [];
    const step = Math.max(1, Math.floor(Math.sqrt(((x1 - x0) * (y1 - y0)) / 6000)));
    const buckets = new Map();
    for (let y = y0; y < y1; y += step) {
      for (let x = x0; x < x1; x += step) {
        const p = (y * width + x) << 2;
        if (data[p + 3] < 16) continue;
        const key = ((data[p] >> 4) << 8) | ((data[p + 1] >> 4) << 4) | (data[p + 2] >> 4);
        let bucket = buckets.get(key);
        if (!bucket) buckets.set(key, (bucket = { n: 0, r: 0, g: 0, b: 0 }));
        bucket.n += 1;
        bucket.r += data[p];
        bucket.g += data[p + 1];
        bucket.b += data[p + 2];
      }
    }
    const out = [];
    for (const b of [...buckets.values()].sort((a, c) => c.n - a.n)) {
      const color = { r: b.r / b.n, g: b.g / b.n, b: b.b / b.n };
      if (out.some((c) => Math.max(Math.abs(c.r - color.r), Math.abs(c.g - color.g), Math.abs(c.b - color.b)) <= INK_DIFF)) continue;
      out.push(color);
      if (out.length >= count) break;
    }
    return out;
  }

  /**
   * 在一块像素里找出文字笔画的外接框。
   * 视觉模型给的坐标只是大致位置（竖排漫画上常偏出半个对话框），直接拿来遮盖
   * 会盖歪、露出原文。这里以窗口里最常见的颜色为底色，偏离底色的像素算笔画，
   * 按小格子连成块：
   *   - 很大又很稀疏的块是对话框描边，很大且碰到窗口边缘的是跨进来的画面，都不算；
   *   - 从提示框里的块出发，把离得不远的块逐个并进来（同一段文字的字挨得近）。
   * @param {Uint8ClampedArray} data 窗口的 RGBA 像素
   * @param {{x,y,w,h}} hint 窗口内的提示范围（像素）：模型给的框，或用户画的选区
   * @param {Array<{x,y,w,h}>} [others] 窗口内其他文字块的提示范围：更靠近它们的笔画归它们
   * @param {boolean} [withMask] 同时返回选中笔画的格子（cell 边长、cw × ch、mask）和字高 textSize，用来勾出不规则的文字形状
   * @param {{em:number, chars:number}} [prior] 按模型给的原文字数和框大小估出的字号（像素）与字数。
   *   给了它：底色只在提示框里取（窗口放宽后常带进气泡外面另一种颜色的画面）；
   *   「比字大得多」这类判断按它算，不受笔画粘连、网点的影响；满地的小点（网点、星空）整批丢掉
   *   prior.border：窗口哪几边就是图片的边（left / top / right / bottom），碰到这几边不算「从窗口外伸进来」
   *   prior.core：模型原来的框（窗口内像素）；hint 被往外延伸过时，「框外的实心块不是字」仍按它判断
   * @returns {{x,y,w,h,glyph:number}|null} 窗口内像素坐标；glyph 是单个字的大致尺寸
   */
  function inkBox(data, width, height, hint, others = [], withMask = false, prior = null) {
    let bg = null;
    // 指定了文字本身的颜色（prior.inkColor）时，只认接近它的像素是笔画
    const fill = prior?.inkColor || null;
    if (prior) {
      // 提示框里的像素单独取众数
      const hx0 = Math.max(0, Math.floor(hint.x));
      const hy0 = Math.max(0, Math.floor(hint.y));
      const hx1 = Math.min(width, Math.ceil(hint.x + hint.w));
      const hy1 = Math.min(height, Math.ceil(hint.y + hint.h));
      if (hx1 - hx0 >= 4 && hy1 - hy0 >= 4) {
        const step = Math.max(1, Math.floor(Math.sqrt(((hx1 - hx0) * (hy1 - hy0)) / 6000)));
        // away：只取偏离这个颜色的像素
        const sample = (band, away = null) => {
          const out = [];
          for (let y = hy0; y < hy1; y += step) {
            for (let x = hx0; x < hx1; x += step) {
              if (band && x - hx0 >= band && hx1 - 1 - x >= band && y - hy0 >= band && hy1 - 1 - y >= band) continue;
              const q = (y * width + x) << 2;
              if (away && Math.max(Math.abs(data[q] - away.r), Math.abs(data[q + 1] - away.g), Math.abs(data[q + 2] - away.b)) <= INK_DIFF) continue;
              out.push(data[q], data[q + 1], data[q + 2], data[q + 3]);
            }
          }
          return dominantColor([{ data: out }]);
        };
        // prior.bgFrom === 'edge'：只看提示框的一圈边。又粗又大的字（音效、标题）占了框里大半，
        // 框里最常见的颜色是字本身，框的边上才是底色。
        // 指定了字的颜色时，底色去掉接近字色的像素再取（框偏了、框边压在字上时，边上最多的是字的颜色）
        const band = prior.bgFrom === 'edge' ? Math.max(2, Math.round(Math.min(hx1 - hx0, hy1 - hy0) * 0.05)) : 0;
        bg = sample(band, fill) || (fill && sample(0, fill));
        if (fill && !bg) return null;
      }
    }
    bg ||= dominantColor([{ data }]);
    if (!bg || width < 4 || height < 4) return null;
    // 格子边长：窗口长边分成约 240 格，几百万像素的窗口也只要几毫秒
    const cell = Math.max(1, Math.ceil(Math.max(width, height) / 240));
    const cw = Math.ceil(width / cell);
    const ch = Math.ceil(height / cell);
    const ink = new Uint8Array(cw * ch);
    // 每格笔画像素的颜色总和：文字通常一个颜色，旁边的插画颜色不同
    const color = new Float32Array(cw * ch * 4);
    // 按字的颜色找时，另记每格所有像素的颜色：看每个字四周是什么颜色
    const whole = fill ? new Float32Array(cw * ch * 4) : null;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const p = (y * width + x) << 2;
        if (data[p + 3] < 16) continue;
        if (whole) {
          const c = (((y / cell) | 0) * cw + ((x / cell) | 0)) * 4;
          whole[c] += data[p];
          whole[c + 1] += data[p + 1];
          whole[c + 2] += data[p + 2];
          whole[c + 3] += 1;
        }
        const diff = Math.max(Math.abs(data[p] - bg.r), Math.abs(data[p + 1] - bg.g), Math.abs(data[p + 2] - bg.b));
        if (fill) {
          // 按字的颜色认笔画：离字的颜色近、又比底色更近
          const near = Math.max(Math.abs(data[p] - fill.r), Math.abs(data[p + 1] - fill.g), Math.abs(data[p + 2] - fill.b));
          if (near > INK_DIFF || near >= diff) continue;
        } else if (diff <= INK_DIFF) continue;
        const i = ((y / cell) | 0) * cw + ((x / cell) | 0);
        ink[i] = 1;
        color[i * 4] += data[p];
        color[i * 4 + 1] += data[p + 1];
        color[i * 4 + 2] += data[p + 2];
        color[i * 4 + 3] += 1;
      }
    }

    // 窗口贴着图片边缘的那几边：碰到它们的块不是从窗口外伸进来的（字幕常贴着图片底边）
    const border = prior?.border || {};
    // 八连通找块
    const label = new Int32Array(cw * ch).fill(-1);
    const parts = [];
    const stack = [];
    for (let start = 0; start < ink.length; start += 1) {
      if (!ink[start] || label[start] >= 0) continue;
      const part = { id: parts.length, x0: cw, y0: ch, x1: -1, y1: -1, cells: 0, edge: false, r: 0, g: 0, b: 0, n: 0 };
      label[start] = parts.length;
      stack.push(start);
      while (stack.length) {
        const i = stack.pop();
        const x = i % cw;
        const y = (i / cw) | 0;
        part.cells += 1;
        part.r += color[i * 4];
        part.g += color[i * 4 + 1];
        part.b += color[i * 4 + 2];
        part.n += color[i * 4 + 3];
        if (x < part.x0) part.x0 = x;
        if (x > part.x1) part.x1 = x;
        if (y < part.y0) part.y0 = y;
        if (y > part.y1) part.y1 = y;
        if ((x === 0 && !border.left) || (y === 0 && !border.top) || (x === cw - 1 && !border.right) || (y === ch - 1 && !border.bottom)) part.edge = true;
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= cw || ny >= ch) continue;
            const j = ny * cw + nx;
            if (ink[j] && label[j] < 0) {
              label[j] = parts.length;
              stack.push(j);
            }
          }
        }
      }
      parts.push(part);
    }

    const dims = (p) => [p.x1 - p.x0 + 1, p.y1 - p.y0 + 1];
    // 描边、圆圈是细细的一圈：外接框不小、实际笔画格子很少
    const sparse = (p) => {
      const [pw, ph] = dims(p);
      return Math.max(pw, ph) > 6 && p.cells / (pw * ph) < 0.12;
    };
    const expect = prior?.em > 0 ? prior.em / cell : 0;
    // 按字的颜色找时，字和旁边同色的大片画面（浅色的墙、下一格的白边）常只隔着一两像素的模糊过渡，
    // 连成一块后整块被当成画面丢掉。对这种伸到窗口边上的大块，剥掉一层再连块：过渡断开，
    // 剥完还在、又不碰窗口边的小块（字）留下，剥掉的那层格子归还给挨着的小块
    if (fill) {
      const touches = (x, y) => (x === 0 && !border.left) || (y === 0 && !border.top) || (x === cw - 1 && !border.right) || (y === ch - 1 && !border.bottom);
      for (const big of parts.filter((p) => p.edge && p.cells > 4)) {
        const core = new Uint8Array(cw * ch);
        for (let y = big.y0; y <= big.y1; y += 1) {
          for (let x = big.x0; x <= big.x1; x += 1) {
            const i = y * cw + x;
            if (label[i] !== big.id) continue;
            if (x > 0 && x < cw - 1 && y > 0 && y < ch - 1 &&
              label[i - 1] === big.id && label[i + 1] === big.id && label[i - cw] === big.id && label[i + cw] === big.id) core[i] = 1;
          }
        }
        // 剥完后重新连块；碰到窗口边的仍是画面
        const sub = new Int32Array(cw * ch).fill(-1);
        const pieces = [];
        for (let y = big.y0; y <= big.y1; y += 1) {
          for (let x = big.x0; x <= big.x1; x += 1) {
            const start = y * cw + x;
            if (!core[start] || sub[start] >= 0) continue;
            const cells = [];
            let edge = false;
            sub[start] = pieces.length;
            stack.push(start);
            while (stack.length) {
              const i = stack.pop();
              cells.push(i);
              const cx = i % cw;
              const cy = (i / cw) | 0;
              if (touches(cx, cy)) edge = true;
              for (let dy = -1; dy <= 1; dy += 1) {
                for (let dx = -1; dx <= 1; dx += 1) {
                  const nx = cx + dx;
                  const ny = cy + dy;
                  if (nx < 0 || ny < 0 || nx >= cw || ny >= ch) continue;
                  const j = ny * cw + nx;
                  if (core[j] && sub[j] < 0) { sub[j] = pieces.length; stack.push(j); }
                }
              }
            }
            pieces.push({ cells, edge });
          }
        }
        const free = pieces.filter((piece) => !piece.edge);
        if (!free.length || free.length === pieces.length) continue;
        // 小块各自成为新的块；剥掉的那层格子（原来属于大块、挨着小块）归还给小块
        for (const piece of free) {
          const part = { id: parts.length, x0: cw, y0: ch, x1: -1, y1: -1, cells: 0, edge: false, r: 0, g: 0, b: 0, n: 0 };
          const add = (i) => {
            label[i] = part.id;
            const x = i % cw;
            const y = (i / cw) | 0;
            part.cells += 1;
            part.r += color[i * 4];
            part.g += color[i * 4 + 1];
            part.b += color[i * 4 + 2];
            part.n += color[i * 4 + 3];
            if (x < part.x0) part.x0 = x;
            if (x > part.x1) part.x1 = x;
            if (y < part.y0) part.y0 = y;
            if (y > part.y1) part.y1 = y;
          };
          for (const i of piece.cells) add(i);
          for (const i of piece.cells) {
            const x = i % cw;
            const y = (i / cw) | 0;
            for (let dy = -1; dy <= 1; dy += 1) {
              for (let dx = -1; dx <= 1; dx += 1) {
                const nx = x + dx;
                const ny = y + dy;
                if (nx < 0 || ny < 0 || nx >= cw || ny >= ch) continue;
                const j = ny * cw + nx;
                if (label[j] === big.id && !core[j]) add(j);
              }
            }
          }
          if (part.n) parts.push(part);
        }
      }
    }
    let keep = parts.filter((p) => {
      const [pw, ph] = dims(p);
      if ((pw > cw * 0.4 || ph > ch * 0.4) && p.edge) return false; // 从窗口外伸进来的画面
      if ((pw > cw * 0.6 || ph > ch * 0.6) && sparse(p)) return false; // 对话框描边
      // 知道字大概多大时：碰到窗口边缘、又比一个半字还大的，是气泡外面的画面
      if (expect && p.edge && Math.max(pw, ph) > expect * 1.5) return false;
      // 被窗口边截断的对话框描边、气泡尾巴、旗子：碰到窗口边、又是细细的一截线（外接框里笔画很少，或者很窄）、
      // 实心的一块（几乎填满外接框）或不到半个字的碎片，不是字
      if (expect && p.edge && (Math.max(pw, ph) < expect * 0.5 || p.cells / (pw * ph) < 0.35 || p.cells / (pw * ph) > 0.75 ||
        Math.min(pw, ph) < expect * 0.2)) return false;
      // 按字的颜色找时，带描边的字一个个被描边围着，伸到窗口边上的同色块是画面（浅色的墙、天空）
      if (fill && p.edge) return false;
      return true;
    });
    if (expect) {
      // 文字所在的那片底色（气泡、文字框的内部）：没有笔画的格子连成片，取提示框里占得最多的一片。
      // 只认挨着这片底色的笔画——框线另一侧的网点、画面不挨着它，再近也不算。
      // 窗口最外一圈格子不算底色：气泡被窗口边截掉一角时，气泡里外会顺着窗口边连成一片
      const region = new Int32Array(cw * ch).fill(-1);
      const inHint = [];
      const size = [];
      const queue = [];
      const rim = (i) => i % cw === 0 || i % cw === cw - 1 || i < cw || i >= cw * (ch - 1);
      // 字大时（一个字至少 16 格）笔画加粗一格再分片：对话框的细描边在格子上常断开一格，气泡里外从缺口连成一片。
      // 小字行距、字距只有一两格，加粗会把字间的底色隔成碎片，不加粗
      const thick = expect >= 16;
      const wall = thick ? new Uint8Array(ink) : ink;
      if (thick) {
        for (let i = 0; i < ink.length; i += 1) {
          if (!ink[i]) continue;
          const x = i % cw;
          if (x > 0) wall[i - 1] = 1;
          if (x < cw - 1) wall[i + 1] = 1;
          if (i >= cw) wall[i - cw] = 1;
          if (i < cw * (ch - 1)) wall[i + cw] = 1;
        }
      }
      for (let start = 0; start < ink.length; start += 1) {
        if (wall[start] || region[start] >= 0 || rim(start)) continue;
        const id = inHint.length;
        let hits = 0;
        let count = 0;
        region[start] = id;
        queue.push(start);
        while (queue.length) {
          const i = queue.pop();
          count += 1;
          const x = i % cw;
          const y = (i / cw) | 0;
          const px = (x + 0.5) * cell;
          const py = (y + 0.5) * cell;
          if (px >= hint.x && px <= hint.x + hint.w && py >= hint.y && py <= hint.y + hint.h) hits += 1;
          for (const j of [x > 0 ? i - 1 : -1, x < cw - 1 ? i + 1 : -1, y > 0 ? i - cw : -1, y < ch - 1 ? i + cw : -1]) {
            if (j < 0 || wall[j] || region[j] >= 0 || rim(j)) continue;
            region[j] = id;
            queue.push(j);
          }
        }
        inHint.push(hits);
        size.push(count);
      }
      const home = inHint.indexOf(Math.max(0, ...inHint));
      if (home >= 0 && inHint[home] > 0) {
        const touches = new Uint8Array(parts.length);
        // 气泡里的字四周只有气泡的底色（和字里的小空洞）；一侧是气泡、另一侧是气泡外一大片的，
        // 是气泡描边、尾巴上断开的一截线。只在按偏离底色找、字又大（加粗分片）时这样判断
        const straddle = new Uint8Array(parts.length);
        const judgeSides = thick && !fill;
        const large = expect * expect;
        // 加粗过时，字和底色之间隔着加粗的那一格
        const span = thick ? 2 : 1;
        for (let i = 0; i < ink.length; i += 1) {
          if (!ink[i] || (touches[label[i]] && (!judgeSides || straddle[label[i]]))) continue;
          const x = i % cw;
          const y = (i / cw) | 0;
          for (let dy = -span; dy <= span; dy += 1) {
            for (let dx = -span; dx <= span; dx += 1) {
              const nx = x + dx;
              const ny = y + dy;
              if (nx < 0 || ny < 0 || nx >= cw || ny >= ch) continue;
              const r = region[ny * cw + nx];
              if (r === home) touches[label[i]] = 1;
              else if (judgeSides && r >= 0 && size[r] >= large) straddle[label[i]] = 1;
            }
          }
        }
        keep = keep.filter((p) => touches[p.id] && !straddle[p.id]);
      }
      // 网点、星空：比字小得多的点成片出现，数量远超原文的字数（标点最多也就和字数相当）
      const tiny = (p) => Math.max(...dims(p)) < expect * 0.22;
      if (keep.filter(tiny).length > (prior.chars || 0) * 3 + 8) keep = keep.filter((p) => !tiny(p));
    }
    if (!keep.length) return null;

    // 单个字的大致尺寸：各块长边的四分之三分位（注音假名和笔画断开的汉字会偏小），
    // 不算描边和圆圈。只看中心落在提示框里的块：窗口放宽后常带进树林、星空这类
    // 满是细碎小点的画面，全算进来字号会被拉到只有几个像素
    const hintCenter = (p) => {
      const cx = ((p.x0 + p.x1 + 1) / 2) * cell;
      const cy = ((p.y0 + p.y1 + 1) / 2) * cell;
      return cx >= hint.x && cx <= hint.x + hint.w && cy >= hint.y && cy <= hint.y + hint.h;
    };
    const solid = keep.some((p) => !sparse(p)) ? keep.filter((p) => !sparse(p)) : keep;
    const inside = solid.filter(hintCenter);
    const sizes = (inside.length ? inside : solid)
      .map((p) => Math.max(...dims(p))).sort((a, b) => a - b);
    const measured = sizes[Math.floor(sizes.length * 0.75)];
    // 字挨得紧时笔画连成整个词，量出来的是词宽；有估计值时按估计值判断
    const glyph = expect || measured;
    // 单个字的块不会太大：横竖都比字大得多的是画面、圆圈或描边；
    // 一边比两个字还长、另一边又细的是线条（心里话两侧的波浪线、速度线）
    // 字的笔画不会实心一片：几乎填满外接框、又长又扁的是进度条、色条；
    // 中心在模型框外、几乎填满外接框、又比一个半字大的是旗子、图标、色块（列表里挨着名字的国旗）
    const core = prior?.core || hint;
    const overlapsHint = (p) => {
      const cx = ((p.x0 + p.x1 + 1) / 2) * cell;
      const cy = ((p.y0 + p.y1 + 1) / 2) * cell;
      return cx >= core.x && cx <= core.x + core.w && cy >= core.y && cy <= core.y + core.h;
    };
    keep = keep.filter((p) => {
      const [pw, ph] = dims(p);
      if (pw > glyph * 2.5 && ph > glyph * 2.5) return false;
      const filled = p.cells / (pw * ph);
      if (filled > 0.8 && Math.max(pw, ph) >= Math.min(pw, ph) * 8 && Math.max(pw, ph) > glyph * 2) return false;
      if (filled > 0.75 && Math.max(pw, ph) >= glyph * 1.5 && !overlapsHint(p)) return false;
      return !(Math.max(pw, ph) > glyph * 2 && Math.min(pw, ph) < glyph * 0.35);
    });
    if (!keep.length) return null;

    // 模型给的相邻两个框常常互相重叠：笔画中心落在别的框里、又离那个框的中心更近，就归那个框
    const center = (b) => [(b.x + b.w / 2) / cell, (b.y + b.h / 2) / cell];
    const [ox, oy] = center(hint);
    const foreign = others.map((o) => ({ o, c: center(o) }));
    keep = keep.filter((p) => {
      const px = (p.x0 + p.x1 + 1) / 2;
      const py = (p.y0 + p.y1 + 1) / 2;
      const own = Math.hypot(px - ox, py - oy);
      return !foreign.some(({ o, c }) =>
        px >= o.x / cell && px <= (o.x + o.w) / cell && py >= o.y / cell && py <= (o.y + o.h) / cell &&
        Math.hypot(px - c[0], py - c[1]) < own);
    });
    if (!keep.length) return null;

    // 按字的颜色找时，同一段里每个字四周是同一种颜色（白字的黑描边、黑字的白气泡）。取框里各块四周最常见的颜色，
    // 它和字的颜色反差很大（确实是字和它的衬底）时，四周大半不是这个颜色的块（手上的高光、浅色的墙、衣服的褶皱）不算字。
    // 反差小的（衣服上深浅不同的褶皱）不算
    let outline = null;
    if (whole) {
      const tone = (j) => ({ r: whole[j * 4] / whole[j * 4 + 3], g: whole[j * 4 + 1] / whole[j * 4 + 3], b: whole[j * 4 + 2] / whole[j * 4 + 3] });
      const gap = (a, b) => Math.max(Math.abs(a.r - b.r), Math.abs(a.g - b.g), Math.abs(a.b - b.b));
      // 每个块四周：从紧挨着的格子往外看三格，取和字的颜色反差最大的那格。
      // 模糊的图里紧挨着字的一圈是字和描边之间的灰色过渡，再往外才是描边
      const ring = new Map(); // 块 id -> 四周各个方向看到的颜色
      const owner = new Set(keep.map((p) => p.id));
      for (let i = 0; i < label.length; i += 1) {
        if (label[i] < 0 || !owner.has(label[i])) continue;
        const x = i % cw;
        const y = (i / cw) | 0;
        for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
          let best = null;
          let most = -1;
          for (let k = 1; k <= 3; k += 1) {
            const nx = x + dx * k;
            const ny = y + dy * k;
            if (nx < 0 || ny < 0 || nx >= cw || ny >= ch) break;
            const j = ny * cw + nx;
            if (label[j] === label[i]) break;
            if (!whole[j * 4 + 3]) continue;
            const c = tone(j);
            const d = gap(c, fill);
            if (d > most) { most = d; best = c; }
          }
          if (best) {
            let list = ring.get(label[i]);
            if (!list) ring.set(label[i], (list = []));
            list.push(best);
          }
        }
      }
      const hintCx = (p) => ((p.x0 + p.x1 + 1) / 2) * cell;
      const hintCy = (p) => ((p.y0 + p.y1 + 1) / 2) * cell;
      const inside = keep.filter((p) => hintCx(p) >= hint.x && hintCx(p) <= hint.x + hint.w && hintCy(p) >= hint.y && hintCy(p) <= hint.y + hint.h);
      const sample = [];
      for (const p of inside) for (const c of ring.get(p.id) || []) sample.push(c.r, c.g, c.b, 255);
      const edge = sample.length ? dominantColor([{ data: sample }]) : null;
      if (edge && gap(edge, fill) >= CONTRAST) {
        const enclosed = (p) => {
          const list = ring.get(p.id) || [];
          return list.length ? list.filter((c) => gap(c, edge) <= INK_DIFF).length / list.length : 0;
        };
        const scores = new Map(keep.map((p) => [p.id, enclosed(p)]));
        const kept = keep.filter((p) => scores.get(p.id) >= 0.5);
        // 一侧挨着画面的字（行尾贴着手、贴着画面的那个字）围得没那么全：和已认定的字在同一行、
        // 相距不到半个字的，四成围住也算。孤零零的高光、褶皱离字远，照样不算
        const glyphCells = expect || 0;
        for (let grew = true; grew && glyphCells;) {
          grew = false;
          for (const p of keep) {
            if (kept.includes(p) || scores.get(p.id) < 0.25) continue;
            const beside = kept.some((t) =>
              Math.min(t.y1, p.y1) - Math.max(t.y0, p.y0) + 1 >= Math.min(t.y1 - t.y0 + 1, p.y1 - p.y0 + 1) * 0.5 &&
              p.x0 - t.x1 <= glyphCells * 0.5 && t.x0 - p.x1 <= glyphCells * 0.5);
            if (beside) { kept.push(p); grew = true; }
          }
        }
        if (kept.filter((p) => inside.includes(p)).length >= 3) {
          const inner = inside.filter((p) => scores.get(p.id) >= 0.5).map((p) => scores.get(p.id)).sort((a, b) => a - b);
          outline = { color: edge, enclosed: inner.length ? inner[inner.length >> 1] : 0 };
          keep = kept;
        }
      }
    }

    // 从提示框里的块出发，逐个并进离得不远的块
    const hx0 = hint.x / cell;
    const hy0 = hint.y / cell;
    const hx1 = (hint.x + hint.w) / cell;
    const hy1 = (hint.y + hint.h) / cell;
    // 最多超出提示框一个半字（大框按比例多放一些）：旁边的画面线条离字再近也并不过来
    const reach = Math.max(glyph * 1.5, Math.max(hx1 - hx0, hy1 - hy0) * 0.15);
    const within = (p) => p.x0 >= hx0 - reach && p.x1 <= hx1 + reach && p.y0 >= hy0 - reach && p.y1 <= hy1 + reach;
    const inHint = (p) => p.x1 >= hx0 && p.x0 <= hx1 && p.y1 >= hy0 && p.y0 <= hy1;
    let chosen = keep.filter(inHint);
    // 框里一笔也没有（模型的框偏了半行，压在旁边的进度条、空白上）：取离框最近、不到大半个字的那一行字。
    // 只在按偏离底色找时这样做：按某种字色找时，框外同色的东西（上一行的红旗）会被当成字
    if (!chosen.length && fill) return null;
    if (!chosen.length) {
      const away = (p) => Math.max(hx0 - p.x1 - 1, p.x0 - hx1, hy0 - p.y1 - 1, p.y0 - hy1, 0);
      const close = keep.filter((p) => away(p) <= glyph * 0.8);
      if (!close.length) return null;
      const least = Math.min(...close.map(away));
      chosen = close.filter((p) => away(p) <= least + glyph * 0.3);
    }
    // 文字的颜色：提示框里「笔画量 × 与底色的反差」最大的那种颜色——文字一般是反差最大的，
    // 旁边的彩色插画（白板上画的河）反差小；颜色差太多的不并进来
    const tone = (p) => ({ r: p.r / p.n, g: p.g / p.n, b: p.b / p.n });
    const gap3 = (a, b) => Math.max(Math.abs(a.r - b.r), Math.abs(a.g - b.g), Math.abs(a.b - b.b));
    const far = (a, b) => gap3(a, b) > 90;
    const weight = (p) => p.n * gap3(tone(p), bg);
    const main = tone(chosen.reduce((m, p) => (weight(p) > weight(m) ? p : m)));
    // 同一个气泡里常有几种颜色的字（黑字里夹着红色、蓝色的强调词）。压在提示框上的另一种颜色的块
    // 也像一个字（不细、不是实心一片、和底色反差大）时，这种颜色也算字的颜色。
    // 插画里的彩色线条、色块不像字；不知道字号时（没有 prior）照旧只认一种颜色
    const colors = [main];
    if (expect && !fill) {
      const glyphLike = (p) => {
        const [pw, ph] = dims(p);
        return Math.max(pw, ph) >= expect * 0.5 && Math.min(pw, ph) >= expect * 0.35 &&
          p.cells / (pw * ph) < 0.8 && gap3(tone(p), bg) >= CONTRAST;
      };
      // 只要压在提示框上就看（框偏窄时，另一列的字常只有一半在框里）
      for (const p of [...chosen].sort((a, b) => b.n - a.n)) {
        if (colors.some((c) => !far(tone(p), c)) || !glyphLike(p)) continue;
        colors.push(tone(p));
      }
    }
    const text = (p) => colors.some((c) => !far(tone(p), c));
    chosen = chosen.filter(text);
    keep = keep.filter(text);
    const box = {
      x0: Math.min(...chosen.map((p) => p.x0)), y0: Math.min(...chosen.map((p) => p.y0)),
      x1: Math.max(...chosen.map((p) => p.x1)), y1: Math.max(...chosen.map((p) => p.y1)),
    };
    const gap = glyph * 0.8;
    const taken = new Set(chosen.map((p) => p.id));
    let rest = keep.filter((p) => !chosen.includes(p));
    // 横排时，框外的块要么和框里的字在同一行（漏框的词、句尾的标点），要么和框里的字差不多高（漏框的一行）。
    // 下一行那种矮一截的小字（聊天截图里消息下面的时间）不是这一块的
    const horizontal = prior && !prior.vertical;
    const heights = chosen.map((p) => p.y1 - p.y0 + 1).sort((a, b) => a - b);
    const tall = heights[Math.floor(heights.length * 0.75)] * 0.8;
    const belongs = (p) => !horizontal || p.y1 - p.y0 + 1 >= tall ||
      chosen.some((c) => Math.min(c.y1, p.y1) - Math.max(c.y0, p.y0) + 1 >= (p.y1 - p.y0 + 1) * 0.5);
    // 带描边的字（每个字都被描边围着，旁边的画面已经筛掉）：同一行上一个挨一个的字可以一直往外接，
    // 不受「最多超出框一个半字」的限制——模型的框偏了半行、短了一截时，行首行尾的字照样接得上
    const joined = parts.filter((p) => taken.has(p.id));
    const alongLine = (p) => Boolean(outline) && horizontal && joined.some((t) =>
      Math.min(t.y1, p.y1) - Math.max(t.y0, p.y0) + 1 >= Math.min(t.y1 - t.y0 + 1, p.y1 - p.y0 + 1) * 0.5 &&
      p.x0 - t.x1 <= gap && t.x0 - p.x1 <= gap);
    for (let grew = true; grew;) {
      grew = false;
      rest = rest.filter((p) => {
        if (!(within(p) || alongLine(p)) || !belongs(p)) return true;
        const near = p.x0 <= box.x1 + gap && p.x1 >= box.x0 - gap && p.y0 <= box.y1 + gap && p.y1 >= box.y0 - gap;
        if (!near) return true;
        box.x0 = Math.min(box.x0, p.x0);
        box.y0 = Math.min(box.y0, p.y0);
        box.x1 = Math.max(box.x1, p.x1);
        box.y1 = Math.max(box.y1, p.y1);
        taken.add(p.id);
        joined.push(p);
        grew = true;
        return false;
      });
    }
    // 横排时，紧贴着正文、却不在同一行上的一小串字（聊天截图里消息后面的时间）是另一段更小的字，
    // 不算这一块（模型的框也常把它带进来）：并进来会把字号量大一倍、形状盖到时间上又只盖住一半
    const notes = prior && !prior.vertical ? sideNotes(parts.filter((p) => taken.has(p.id)), glyph) : [];
    if (notes.length) {
      for (const p of notes) taken.delete(p.id);
      const members = parts.filter((p) => taken.has(p.id));
      if (!members.length) return null;
      box.x0 = Math.min(...members.map((p) => p.x0));
      box.y0 = Math.min(...members.map((p) => p.y0));
      box.x1 = Math.max(...members.map((p) => p.x1));
      box.y1 = Math.max(...members.map((p) => p.y1));
    }
    // 被窗口边截掉、又紧挨着找到的字的块：字很可能延续到窗口外（模型的框短了一行），调用方可以放大窗口再找
    const cut = {};
    for (const p of parts) {
      const [pw, ph] = dims(p);
      // 实心的一块（旗子、色块、进度条）不是字
      if (!p.edge || taken.has(p.id) || Math.max(pw, ph) < glyph * 0.3 || p.cells / (pw * ph) > 0.75) continue;
      const acrossX = Math.min(p.x1, box.x1) >= Math.max(p.x0, box.x0);
      const acrossY = Math.min(p.y1, box.y1) >= Math.max(p.y0, box.y0);
      if (acrossX && p.y1 === ch - 1 && !border.bottom && p.y0 - box.y1 <= gap) cut.bottom = true;
      if (acrossX && p.y0 === 0 && !border.top && box.y0 - p.y1 <= gap) cut.top = true;
      if (acrossY && p.x1 === cw - 1 && !border.right && p.x0 - box.x1 <= gap) cut.right = true;
      if (acrossY && p.x0 === 0 && !border.left && box.x0 - p.x1 <= gap) cut.left = true;
    }
    const x = box.x0 * cell;
    const y = box.y0 * cell;
    const found = {
      x, y, cut,
      w: Math.min(width, (box.x1 + 1) * cell) - x,
      h: Math.min(height, (box.y1 + 1) * cell) - y,
      glyph: glyph * cell,
    };
    if (withMask) {
      // 文字框的边框、对话框描边不算字：勾进形状的话，铺底色会把边框盖掉。
      // 边框是比字大得多、笔画几乎都贴着外接框四边的一圈（抗锯齿让线变粗时也不算「稀疏」）
      const rim = (p) => {
        let edge = 0;
        for (let y = p.y0; y <= p.y1; y += 1) {
          for (let x = p.x0; x <= p.x1; x += 1) {
            if (label[y * cw + x] !== p.id) continue;
            if (x - p.x0 < 3 || p.x1 - x < 3 || y - p.y0 < 3 || p.y1 - y < 3) edge += 1;
          }
        }
        return edge / Math.max(1, p.cells) > 0.85;
      };
      // 框线两个方向都比字大；一个细长的词（笔画细、连成一片）只有一个方向长，不能当成框线
      const outlines = new Set(parts.filter((p) => taken.has(p.id) && Math.max(...dims(p)) > glyph * 3 &&
        Math.min(...dims(p)) > glyph * 1.5 && (sparse(p) || rim(p)))
        .map((p) => p.id));
      const mask = new Uint8Array(cw * ch);
      for (let i = 0; i < mask.length; i += 1) if (label[i] >= 0 && taken.has(label[i]) && !outlines.has(label[i])) mask[i] = 1;
      // 字高：选中各块短边的四分之三分位。字挨得紧时笔画会连成整个词、好几个字，
      // 长边量的是词宽；短边才接近一行的字高（竖排是一列的字宽）
      // 标点、噪点这类比半个字还小的块不算
      const mins = parts.filter((p) => taken.has(p.id) && !sparse(p) && Math.max(...dims(p)) >= glyph * 0.5)
        .map((p) => Math.min(...dims(p))).sort((a, b) => a - b);
      const textSize = mins.length ? mins[Math.floor(mins.length * 0.75)] * cell : glyph * cell;
      // raw：窗口里所有偏离底色的格子（去掉上面认出的小字），字没找全时调用方按它补
      const raw = new Uint8Array(ink);
      if (notes.length) {
        const dropped = new Set(notes.map((p) => p.id));
        for (let i = 0; i < raw.length; i += 1) if (raw[i] && dropped.has(label[i])) raw[i] = 0;
      }
      // ink 是文字本身的颜色：译文沿用它。几种颜色的字时取笔画最多的那种（黑字夹着几个红字，译文用黑色）
      const amount = colors.map(() => 0);
      for (const p of parts) {
        if (!taken.has(p.id)) continue;
        const k = colors.findIndex((c) => !far(tone(p), c));
        if (k >= 0) amount[k] += p.n;
      }
      const inkTone = colors[amount.indexOf(Math.max(...amount))] || main;
      // outline：带描边的字的描边色和字被描边围住的程度（中位数），挑选结果时当作「确实是字」的证据
      // colors：认作字的颜色有几种（一个气泡里黑字夹着红字、蓝字时大于 1）
      Object.assign(found, { cell, cw, ch, mask, raw, textSize, bg, ink: inkTone, outline, colors: colors.length });
    }
    return found;
  }

  /**
   * 选中的笔画块里，哪些是紧贴正文行的另一段小字（横排）。
   * 先按竖直方向的重叠把块分成行（与某行重叠不到较矮一方的一半就另起一行），
   * 再找出这样的行：至少两块、比旁边某一行矮两成以上、位置比它低，而且和它挨着或压着（相距不到四分之一个字）。
   * 正常的下一行和上一行之间隔着行距；逗号、句点只有一块；横排的注音在正文上方，照常算这一块，不受影响。
   * 行里有下伸字母（g、p、y）时，紧跟在后面的时间会和这一行重叠过半、被分进同一行：
   * 所以同一行里整个落在基线下面、又贴着基线的一串（至少两块）也算另一段小字。
   * @param {number} glyph 字号（格）
   */
  function sideNotes(members, glyph) {
    const lines = [];
    for (const p of [...members].sort((a, b) => a.y0 + a.y1 - b.y0 - b.y1)) {
      const h = p.y1 - p.y0 + 1;
      const line = lines.find((l) => Math.min(l.y1, p.y1) - Math.max(l.y0, p.y0) + 1 >= Math.min(h, l.y1 - l.y0 + 1) * 0.5);
      if (line) {
        line.parts.push(p);
        line.y0 = Math.min(line.y0, p.y0);
        line.y1 = Math.max(line.y1, p.y1);
        line.x0 = Math.min(line.x0, p.x0);
        line.x1 = Math.max(line.x1, p.x1);
      } else lines.push({ parts: [p], y0: p.y0, y1: p.y1, x0: p.x0, x1: p.x1 });
    }
    const out = [];
    // 同一行里整个落在基线下面、又贴着基线的一串小块：被行里的下伸字母（g、p、y）拉进这一行的时间
    for (const l of lines) {
      const bottoms = l.parts.filter((p) => p.y1 - p.y0 + 1 >= glyph * 0.3).map((p) => p.y1).sort((a, b) => a - b);
      if (!bottoms.length) continue;
      const baseline = bottoms[bottoms.length >> 1];
      const under = l.parts.filter((p) => p.y0 >= baseline - glyph * 0.1 && p.y0 - baseline <= glyph * 0.25);
      const xs = under.map((p) => p.x0);
      const xe = under.map((p) => p.x1);
      if (under.length >= 2 && Math.max(...xe) - Math.min(...xs) + 1 >= glyph * 0.3) {
        out.push(...under);
        l.parts = l.parts.filter((p) => !under.includes(p));
      }
    }
    if (lines.length < 2) return out;
    const height = (l) => l.y1 - l.y0 + 1;
    for (const l of lines) {
      if (l.parts.length < 2 || l.x1 - l.x0 + 1 < glyph * 0.3) continue;
      const beside = lines.some((o) => o !== l && height(l) < height(o) * 0.8 && l.y0 + l.y1 > o.y0 + o.y1 &&
        Math.max(o.y0, l.y0) - Math.min(o.y1, l.y1) <= glyph * 0.25);
      if (beside) out.push(...l.parts);
    }
    return out;
  }

  /**
   * 按笔画校正遮盖范围和字号上限（0-1 相对坐标）。
   * 选区：窗口就是选区本身，完全不依赖模型坐标；
   * 识别结果：窗口是模型给的框四周放宽一圈，框偏了也找得到。
   * 读不到像素或找不到笔画时返回 null，调用方退回 coverBox。
   * @param ctx 送检那份画布（未被跨域污染）
   */
  /**
   * @param others 其他文字块（同样的 item 结构），相邻的框互相重叠时用来分清笔画归谁
   */
  function refineCover(ctx, width, height, item, others = []) {
    const region = item.region != null;
    const hint = region ? item.box : item.textBox || item.box;
    if (!ctx || !hint) return null;
    const grow = region ? 0 : 0.35;
    const wx0 = Math.max(0, Math.floor((hint.x - hint.w * grow - 0.01) * width));
    const wy0 = Math.max(0, Math.floor((hint.y - hint.h * grow - 0.01) * height));
    const wx1 = Math.min(width, Math.ceil((hint.x + hint.w * (1 + grow) + 0.01) * width));
    const wy1 = Math.min(height, Math.ceil((hint.y + hint.h * (1 + grow) + 0.01) * height));
    if (wx1 - wx0 < 6 || wy1 - wy0 < 6) return null;
    let data;
    try {
      data = ctx.getImageData(wx0, wy0, wx1 - wx0, wy1 - wy0).data;
    } catch {
      return null;
    }
    const ellipse = ellipseOf(item);
    if (ellipse) {
      // 圆形选区：圆外的像素当透明，既不算底色也不算笔画
      const ww = wx1 - wx0;
      const cx = (ellipse.x + ellipse.w / 2) * width - wx0;
      const cy = (ellipse.y + ellipse.h / 2) * height - wy0;
      const rx = Math.max(1, (ellipse.w / 2) * width);
      const ry = Math.max(1, (ellipse.h / 2) * height);
      for (let y = 0; y < wy1 - wy0; y += 1) {
        for (let x = 0; x < ww; x += 1) {
          const dx = (x + 0.5 - cx) / rx;
          const dy = (y + 0.5 - cy) / ry;
          if (dx * dx + dy * dy > 1) data[((y * ww + x) << 2) + 3] = 0;
        }
      }
    }
    const toWindow = (b) => ({ x: b.x * width - wx0, y: b.y * height - wy0, w: b.w * width, h: b.h * height });
    const otherHints = others
      .map((o) => (o.region != null ? o.box : o.textBox || o.box))
      .filter((b) => b && b !== hint)
      .map(toWindow);
    const found = inkBox(data, wx1 - wx0, wy1 - wy0, toWindow(hint), otherHints);
    if (!found) return null;
    // 四周留出约三分之一个字，盖住笔画的抗锯齿边缘，译文也不贴边
    const pad = Math.max(2, found.glyph * 0.35);
    const bound = region ? item.box : { x: 0, y: 0, w: 1, h: 1 };
    const x0 = Math.max(bound.x, (wx0 + found.x - pad) / width);
    const y0 = Math.max(bound.y, (wy0 + found.y - pad) / height);
    const x1 = Math.min(bound.x + bound.w, (wx0 + found.x + found.w + pad) / width);
    const y1 = Math.min(bound.y + bound.h, (wy0 + found.y + found.h + pad) / height);
    if (x1 <= x0 || y1 <= y0) return null;
    return { cover: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, fontMax: found.glyph / height };
  }

  /** 圆形选区的外接框（0-1）；不是圆形选区时返回 null。 */
  const ellipseOf = (item) => (item?.region != null && item.shape === 'ellipse' ? item.box : null);

  /**
   * 译文的排版范围：圆形选区里取遮盖范围和圆的内接矩形的交集，免得字落到圆外被裁掉；
   * 交集太小（遮盖范围贴着圆边）时仍用遮盖范围。
   */
  function textArea(item, cover) {
    const e = ellipseOf(item);
    if (!e) return cover;
    const k = Math.SQRT1_2;
    const inner = { x: e.x + (e.w * (1 - k)) / 2, y: e.y + (e.h * (1 - k)) / 2, w: e.w * k, h: e.h * k };
    const x0 = Math.max(cover.x, inner.x);
    const y0 = Math.max(cover.y, inner.y);
    const x1 = Math.min(cover.x + cover.w, inner.x + inner.w);
    const y1 = Math.min(cover.y + cover.h, inner.y + inner.h);
    if (x1 <= x0 || y1 <= y0 || (x1 - x0) * (y1 - y0) < cover.w * cover.h * 0.3) return cover;
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  /**
   * 预览覆盖层（DOM）里圆形选区的样式：clip-path 把铺底裁成圆，padding 把文字收进内接矩形。
   * @param base 覆盖层元素的包含块宽度（0-1）：padding 的百分比都按它的宽度算
   * @returns {{clipPath:string, padding:string}|null}
   */
  function overlayShape(item, cover, natural, base = cover.w) {
    const e = ellipseOf(item);
    if (!e || !cover.w || !cover.h || !natural?.w) return null;
    const pct = (v) => `${(v * 100).toFixed(3)}%`;
    const clipPath = `ellipse(${pct(e.w / 2 / cover.w)} ${pct(e.h / 2 / cover.h)} at ` +
      `${pct((e.x + e.w / 2 - cover.x) / cover.w)} ${pct((e.y + e.h / 2 - cover.y) / cover.h)})`;
    const t = textArea(item, cover);
    const across = base * natural.w;
    const padding = [
      ((t.y - cover.y) * natural.h) / across,
      ((cover.x + cover.w - t.x - t.w) * natural.w) / across,
      ((cover.y + cover.h - t.y - t.h) * natural.h) / across,
      ((t.x - cover.x) * natural.w) / across,
    ].map((v) => pct(Math.max(0, v))).join(' ');
    return { clipPath, padding };
  }

  const toPixels = (box, width, height) => ({
    x: box.x * width, y: box.y * height, w: box.w * width, h: box.h * height,
  });

  /* ---------------------------------------------------------- 排版 */

  const wordSegmenter =
    typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'word' }) : null;
  const graphemeSegmenter =
    typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

  /** 可以断行的最小单位：拉丁文字按词（带上后面的空格），中日文按字。 */
  function pieces(text) {
    if (wordSegmenter) return [...wordSegmenter.segment(text)].map((s) => s.segment);
    return text.split(/(?<=\s)/);
  }
  const graphemes = (text) =>
    graphemeSegmenter ? [...graphemeSegmenter.segment(text)].map((s) => s.segment) : [...text];

  /** 整行只有左引号、左括号。 */
  const OPENERS = /^[“‘「『（【《〈(]+$/;
  /** 中文标点不放在行首：把它挂到上一行末尾。 */
  const NO_LINE_START = /^[，。、；：？！）】」』》〉…”’,.;:?!)\]}%·・‧]/;

  function wrap(text, width, size, measure) {
    const lines = [];
    const fits = (s) => measure(s, size) <= width;
    for (const paragraph of String(text).split('\n')) {
      let line = '';
      const push = () => {
        // 左引号、左括号不留在行尾，挪到下一行开头
        const opener = /[“‘「『（【《〈(]+$/.exec(line.trimEnd());
        const head = opener && opener.index > 0 ? line.trimEnd().slice(0, opener.index) : line;
        const done = head.trimEnd();
        if (done) lines.push(done);
        line = head === line ? '' : opener[0];
      };
      // 一个词比整行还宽：按字强行断开
      const breakLong = (piece) => {
        for (const ch of graphemes(piece)) {
          if (line && !fits(line + ch) && !NO_LINE_START.test(ch)) push();
          line += ch;
        }
      };
      for (const piece of pieces(paragraph)) {
        if (fits((line + piece).trimEnd()) || (line && NO_LINE_START.test(piece))) {
          line = line ? line + piece : piece.trimStart();
          continue;
        }
        // 行里只剩挪过来的左引号时不能单独成行，接着按字断开
        if (!OPENERS.test(line)) push();
        // push 之后 line 里可能是从上一行挪过来的左引号
        const head = line ? piece : piece.trimStart();
        if (fits((line + head).trimEnd())) line += head;
        else breakLong(head);
      }
      push();
    }
    return lines;
  }

  /** 挂在行尾的一个标点允许超出一点，不算放不下。省略号、连着的几个标点占地方，要算进长度，否则会伸出气泡。 */
  const HANGING = /[，。、；：？！）】」』》〉”’,.;:?!)\]}%]$/;

  /**
   * 在 width×height 里排下文字：二分找能放下的最大字号。
   * @param {(text:string, size:number)=>number} measure 文本宽度（像素）
   * @returns {{size:number, lines:string[], lineHeight:number}}
   */
  function layoutText(text, width, height, measure, { min = 6, max = Infinity } = {}) {
    const fits = (size) => {
      const lines = wrap(text, width, size, measure);
      const ok = lines.length * size * LINE_HEIGHT <= height &&
        lines.every((line) => measure(line.replace(HANGING, ''), size) <= width + 0.5);
      return { ok, lines };
    };
    let lo = min;
    let hi = Math.max(min, Math.min(max, height / LINE_HEIGHT));
    let best = { size: lo, lines: wrap(text, width, lo, measure) };
    const top = fits(hi);
    if (top.ok) return { size: hi, lines: top.lines, lineHeight: hi * LINE_HEIGHT };
    for (let i = 0; i < 14 && hi - lo > 0.25; i += 1) {
      const mid = (lo + hi) / 2;
      const attempt = fits(mid);
      if (attempt.ok) {
        best = { size: mid, lines: attempt.lines };
        lo = mid;
      } else hi = mid;
    }
    return { ...best, lineHeight: best.size * LINE_HEIGHT };
  }

  const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/;

  /* ---------------------------------------------------------- 导出 */

  /** 导出尺寸：原图分辨率，超过画布上限时等比缩小。 */
  function exportSize(w, h) {
    const scale = Math.min(1, MAX_SIDE / Math.max(w, h), Math.sqrt(MAX_AREA / (w * h)));
    return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
  }

  /**
   * 合成一张带译文的新图。
   * @param {CanvasImageSource} source 原图（不能被跨域污染，否则导出时报错）
   * @param {{w:number,h:number}} natural 原图像素尺寸
   * @param {Array<{box:object, translation:string, region?:number, fontMax?:number}>} blocks
   * @param {{fill:string, custom:string}} options
   */
  function renderImage(source, natural, blocks, { fill = 'auto', custom = '' } = {}) {
    const { width, height } = exportSize(natural.w, natural.h);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    // 先逐框取相近色（多次 getImageData）再画，声明后 Chrome 改用 CPU 画布，读回更快
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(source, 0, 0, width, height);

    // 先把颜色全部取完再画，免得后画的框采到前面盖上去的颜色
    const jobs = blocks
      .filter((b) => b.box && b.translation)
      .map((b) => {
        // 预览时已按笔画校正过的范围优先，保证下载的和看到的一样
        const rect = toPixels(b.cover || coverBox(b, natural), width, height);
        return { b, rect, color: paint(fill, custom, fill === 'auto' ? sampleAt(ctx, rect, width, height) : null) };
      });

    const fontAt = (size) => `500 ${size}px ${FONT}`;
    const measure = (text, size) => {
      ctx.font = fontAt(size);
      return ctx.measureText(text).width;
    };
    // 按不含行尾挂点的宽度居中：挂在行尾的逗号允许超出行宽，整行居中会把行首挤出框外
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (const { b, rect, color } of jobs) {
      ctx.save();
      const ellipse = ellipseOf(b);
      if (ellipse) {
        // 圆形选区：铺底和文字都不出圆
        const e = toPixels(ellipse, width, height);
        ctx.beginPath();
        ctx.ellipse(e.x + e.w / 2, e.y + e.h / 2, e.w / 2, e.h / 2, 0, 0, Math.PI * 2);
        ctx.clip();
      }
      ctx.fillStyle = color.bg;
      ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
      // 文字排在圆的内接矩形里（矩形选区就是遮盖范围本身）
      const area = ellipse ? toPixels(textArea(b, b.cover || coverBox(b, natural)), width, height) : rect;
      const padX = Math.min(area.w * 0.06, area.h * 0.2, 12 * (width / 1000 + 1));
      const padY = Math.min(area.h * 0.08, 8 * (width / 1000 + 1));
      const max = b.fontMax ? Math.max(6, b.fontMax * height) : Infinity;
      const layout = layoutText(b.translation, area.w - padX * 2, area.h - padY * 2, measure,
        { min: Math.max(6, height / 400), max });
      ctx.beginPath();
      ctx.rect(rect.x, rect.y, rect.w, rect.h);
      ctx.clip();
      ctx.font = fontAt(layout.size);
      ctx.fillStyle = color.fg;
      ctx.direction = RTL.test(b.translation) ? 'rtl' : 'ltr';
      const first = area.y + area.h / 2 - (layout.lines.length - 1) * layout.lineHeight / 2;
      layout.lines.forEach((line, i) => {
        const w = ctx.measureText(line.replace(HANGING, '')).width;
        ctx.fillText(line, area.x + (area.w - w) / 2, first + i * layout.lineHeight);
      });
      ctx.restore();
    }
    return canvas;
  }

  /* ------------------------------------------------- 按文字形状覆盖 */

  /** 竖排时换成竖排专用的标点和括号，画在画布上才不会横躺着。 */
  const VERTICAL_FORMS = {
    '，': '︐', '、': '︑', '。': '︒', '：': '︓', '；': '︔', '！': '︕', '？': '︖',
    '「': '﹁', '」': '﹂', '『': '﹃', '』': '﹄', '（': '︵', '）': '︶', '(': '︵', ')': '︶',
    '【': '︻', '】': '︼', '《': '︽', '》': '︾', '〈': '︿', '〉': '﹀', '［': '﹇', '］': '﹈',
    '｛': '︷', '｝': '︸', '…': '︙', '‥': '︰', '—': '︱', '–': '︲', 'ー': '丨', '～': '≀', '~': '≀',
    '“': '﹁', '”': '﹂', '‘': '﹃', '’': '﹄',
  };
  /** 竖排每个字占的高度（相对字号）。 */
  const VERTICAL_ADVANCE = 1.05;
  /** 原文竖排时，只有这些目标语言的译文也竖排：拉丁、阿拉伯等文字竖着写没法读。 */
  const VERTICAL_TARGETS = /^(zh|ja|ko)/;
  const verticalTarget = (targetId) => VERTICAL_TARGETS.test(String(targetId || ''));

  /** 竖排按字数断列：每列放得下几个字；标点照样不放在列首。 */
  function wrapVertical(text, height, size) {
    const count = (str, sz) => graphemes(str).length * sz * VERTICAL_ADVANCE;
    return wrap(String(text).replace(/\s+/g, ' ').trim(), height, size, count);
  }

  /**
   * 译文的排版：从原文字号开始往下找，能放进形状的外接框就用；放不下时先往两边加宽
   * （竖排是多加几列），仍放不下就用最小字号、允许溢出。排好的框以形状中心为中心，
   * 并挪回图片以内。全部是原图像素。
   * @param {{x,y,w,h}} rect 形状的外接框（像素）
   * @param {{w,h}} image 原图尺寸
   * @param {(text:string, size:number)=>number} measure 横排文字宽度
   * @returns {{size:number, lines:string[], vertical:boolean, box:{x,y,w,h}}}
   */
  function layoutShape(text, rect, image, measure, { vertical = false, glyph = 0, min = 10, align = 'center', fixed = false } = {}) {
    const lineHeight = LINE_HEIGHT;
    const max = Math.max(min, glyph > 0 ? glyph : Math.min(rect.w, rect.h) / 2);
    // 用空格分词的文字（英文等）不能把一个词拆到两行：拆了就算放不下，宁可加宽
    const words = String(text).trim().split(/\s+/).filter(Boolean);
    // 只有一个词时也一样（「Huh?」不能拆成 H / uh?）；中日韩文字不分词，随便断
    const spaced = words.length > 1 || !/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(String(text));
    const intact = (lines) => !spaced ||
      words.every((word) => lines.some((line) => line.split(/\s+/).includes(word)));
    const attempt = (size, width) => {
      if (vertical) {
        let lines = wrapVertical(text, rect.h, size);
        // 各列排匀：最后一列只剩一两个字时，把每列的字数摊平（列数不变）
        if (lines.length > 1) {
          const counts = lines.map((l) => graphemes(l).length);
          const total = counts.reduce((sum, n) => sum + n, 0);
          // 从最匀的字数试起；词不拆开时可能多出一列，每列再多放一个字
          for (let n = Math.ceil(total / lines.length); n < Math.max(...counts); n += 1) {
            const even = wrapVertical(text, (n + 0.5) * size * VERTICAL_ADVANCE, size);
            if (even.length <= lines.length) { lines = even; break; }
          }
        }
        const w = lines.length * size * lineHeight;
        const h = Math.max(...lines.map((l) => graphemes(l.replace(HANGING, '')).length)) * size * VERTICAL_ADVANCE;
        return { size, lines, w, h, ok: w <= width + 0.5 && h <= rect.h + 0.5 };
      }
      let lines = wrap(text, width, size, measure);
      // 居中的多行（气泡）各行排匀：行数不变的前提下把行宽收窄，最后一行不至于只剩一两个字
      if (align === 'center' && lines.length > 1) {
        for (let k = 0.6; k < 1; k += 0.05) {
          const even = wrap(text, width * k, size, measure);
          if (even.length === lines.length && intact(even)) { lines = even; break; }
        }
      }
      const w = Math.max(0, ...lines.map((l) => measure(l.replace(HANGING, ''), size)));
      const h = lines.length * size * lineHeight;
      return { size, lines, w, h, ok: w <= width + 0.5 && h <= rect.h + 0.5 && intact(lines) };
    };
    // 在给定宽度里二分找能放下的最大字号
    const best = (width) => {
      const top = attempt(max, width);
      if (top.ok) return top;
      let lo = min;
      let hi = max;
      let found = null;
      for (let i = 0; i < 14 && hi - lo > 0.25; i += 1) {
        const mid = (lo + hi) / 2;
        const tried = attempt(mid, width);
        if (tried.ok) { found = tried; lo = mid; } else hi = mid;
      }
      return found || { ...attempt(min, width), ok: false };
    };
    // 字号缩到原文的七成还放不下，就加宽；最多加到图宽的九成
    const limit = Math.max(rect.w, image.w * 0.9);
    let chosen = null;
    let widest = null;
    for (const factor of [1, 1.4, 2, 2.8, 4]) {
      const width = Math.min(limit, rect.w * factor);
      // fixed：用户自己定了字号，不再缩小去适应形状，只找一个放得下的宽度
      const tried = fixed ? attempt(Math.max(6, glyph), width) : best(width);
      widest = tried;
      if (tried.ok && (!chosen || tried.size > chosen.size)) chosen = tried;
      if (tried.ok && (fixed || tried.size >= max * 0.7)) break;
      if (width >= limit) break;
    }
    // 怎么加宽都放不下：用最宽的那次（最小字号），允许溢出
    chosen ||= widest;
    const cx = rect.x + rect.w / 2;
    const cy = rect.y + rect.h / 2;
    const w = chosen.w;
    const h = chosen.h;
    // 原文左对齐（右对齐）的段落：译文贴着同一边、从第一行的位置排起，不居中。
    // 形状在笔画外留了约 0.3 个字的边，译文从笔画的位置开始
    const side = !vertical && (align === 'left' || align === 'right') ? align : 'center';
    const inset = Math.max(0, glyph > 0 ? glyph * 0.3 : 0);
    const left = side === 'left' ? rect.x + inset : side === 'right' ? rect.x + rect.w - inset - w : cx - w / 2;
    const top = side === 'center' ? cy - h / 2 : rect.y + Math.min(inset, Math.max(0, (rect.h - h) / 2));
    const x = Math.min(Math.max(0, left), Math.max(0, image.w - w));
    const y = Math.min(Math.max(0, top), Math.max(0, image.h - h));
    return { size: chosen.size, lines: chosen.lines, vertical, align: side, box: { x, y, w, h } };
  }

  /** 中日韩文字（汉字、假名、谚文）。 */
  const CJK_CHAR = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/g;
  /** 一段文字是不是中日韩文：去掉空白、标点、符号和数字后，中日韩字符占三成以上。 */
  function cjkText(text) {
    const chars = String(text || '').replace(/[\s\p{P}\p{S}\p{N}]/gu, '');
    return chars.length > 0 && (chars.match(CJK_CHAR) || []).length / chars.length >= 0.3;
  }
  /** 英文等译成中日韩文时，译文字号上限乘这个数；反过来乘 FROM_CJK。 */
  const TO_CJK = 0.9;
  const FROM_CJK = 1.1;
  /**
   * 译文字号相对原文字号的倍数。同一个字号，中日韩文每个字几乎占满整个字号高（约九成），
   * 拉丁字母的大写只占七成左右、小写约五成，所以按原文字号排中文会比原文大一圈，
   * 反过来按中文原文的字号排英文会显得小。同类文字之间不变。
   * 按原文、译文各自的内容判断，不看目标语言：译文里夹着品牌名、原文是纯数字时不至于判错。
   */
  function glyphScale(source, translation) {
    const from = cjkText(source);
    const to = cjkText(translation);
    if (!from && to) return TO_CJK;
    if (from && !to) return FROM_CJK;
    return 1;
  }

  /** 按形状铺底要用的颜色：形状外沿的相近色；底色是渐变时，两头各是什么颜色。width、height 是 ctx 那份画布的尺寸。 */
  function backdrop(ctx, width, height, shape) {
    if (!ctx) return { sample: null, gradient: null };
    const rect = toPixels(shape.bounds, width, height);
    return { sample: sampleAt(ctx, rect, width, height), gradient: shape.sfx ? null : gradientAt(ctx, rect, width, height, shape.background) };
  }

  /** 按形状排好每段译文（原图像素）。items 里要有 polygons、bounds、translation、glyph、vertical。 */
  function layoutShapes(items, natural, targetId) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const measure = (text, size) => {
      ctx.font = `500 ${size}px ${FONT}`;
      return ctx.measureText(text).width;
    };
    const vertical = verticalTarget(targetId);
    return items.map((item) => {
      // item.tweak 是用户对这一段的手动修改：改过的译文、字号倍数、挪动的距离（相对原图宽高）
      const tweak = item.tweak || {};
      const text = tweak.text ?? item.translation;
      const scale = tweak.scale > 0 ? tweak.scale : 1;
      if (item.sfx) {
        // 音效字：原来的美术字留着，译文用小字标在它下面（下面出了图就标在上面）
        const b = toPixels(item.bounds, natural.w, natural.h);
        const size = Math.min(34, Math.max(12, natural.h / 90, (item.glyph || 0) * natural.h * 0.3)) * scale;
        const below = b.y + b.h + size * 1.4 <= natural.h;
        const strip = { x: b.x, y: below ? b.y + b.h : b.y - size * 1.3, w: b.w, h: size * 1.3 };
        const layout = layoutShape(text, strip, natural, measure, { glyph: size, fixed: true });
        if (tweak.dx || tweak.dy) {
          layout.box.x = Math.min(Math.max(0, layout.box.x + (tweak.dx || 0) * natural.w), Math.max(0, natural.w - layout.box.w));
          layout.box.y = Math.min(Math.max(0, layout.box.y + (tweak.dy || 0) * natural.h), Math.max(0, natural.h - layout.box.h));
        }
        return { ...item, translation: text, natural, layout };
      }
      const layout = layoutShape(text, toPixels(item.bounds, natural.w, natural.h), natural, measure, {
        vertical: vertical && item.vertical,
        // 原文字号按原文与译文的文字类型换算（英文译成中文时缩小一点），再乘用户调的倍数
        glyph: (item.glyph || 0) * natural.h * glyphScale(item.source ?? item.text, text) * scale,
        min: Math.max(10, natural.h / 160),
        align: item.align,
        fixed: scale !== 1,
      });
      if (tweak.dx || tweak.dy) {
        const { box } = layout;
        box.x = Math.min(Math.max(0, box.x + (tweak.dx || 0) * natural.w), Math.max(0, natural.w - box.w));
        box.y = Math.min(Math.max(0, box.y + (tweak.dy || 0) * natural.h), Math.max(0, natural.h - box.h));
      }
      return { ...item, translation: text, natural, layout };
    });
  }

  /**
   * 把覆盖和译文画到画布上：底色按识别出的形状铺，译文按排好的位置画，
   * 溢出形状的部分描一圈底色的边，压在画面上也看得清。
   * @param {number} scale 画布像素 / 原图像素
   */
  function drawShapes(ctx, items, scale, { fill = 'auto', custom = '' } = {}) {
    ctx.save();
    ctx.scale(scale, scale);
    // 先铺完所有底色再写字，免得后铺的底色盖住前一段溢出的字
    // 相近色优先用文字自己的底色，取不到再用形状外沿采到的颜色
    const rgb = (c) => `rgb(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)})`;
    const contrast = (a, b) => {
      const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    const colored = items.map((item) => {
      // 音效字不覆盖原图：译文是压在画面上的小字，黑字白边
      if (item.sfx) return { item, color: { bg: '#ffffff', fg: '#111111' } };
      const base = item.background || item.sample;
      const color = { ...paint(fill, custom, base) };
      // 相近色时译文沿用原文的颜色（和底色的对比度够才用，否则按黑白选）
      if (fill === 'auto' && base && item.ink && contrast(item.ink, base) >= 3) color.fg = rgb(item.ink);
      return { item, color };
    });
    for (const { item, color } of colored) {
      if (item.sfx) continue;
      ctx.beginPath();
      for (const poly of item.polygons) {
        poly.forEach(([x, y], i) => ctx[i ? 'lineTo' : 'moveTo'](x * item.natural.w, y * item.natural.h));
        ctx.closePath();
      }
      ctx.fillStyle = color.bg;
      // 底色是渐变（天空、海报背景）时照着两头的颜色过渡，不留下一块单色的补丁
      const g = fill === 'auto' ? item.gradient : null;
      if (g) {
        const b = item.bounds;
        const [w, h] = [item.natural.w, item.natural.h];
        const gradient = g.axis === 'x'
          ? ctx.createLinearGradient(b.x * w, 0, (b.x + b.w) * w, 0)
          : ctx.createLinearGradient(0, b.y * h, 0, (b.y + b.h) * h);
        gradient.addColorStop(0, rgb(g.from));
        gradient.addColorStop(1, rgb(g.to));
        ctx.fillStyle = gradient;
      }
      ctx.fill();
    }
    ctx.lineJoin = 'round';
    for (const { item, color } of colored) {
      const { size, lines, vertical, box } = item.layout;
      ctx.font = `500 ${size}px ${FONT}`;
      ctx.fillStyle = color.fg;
      ctx.strokeStyle = color.bg;
      ctx.lineWidth = size * (item.sfx ? 0.34 : 0.22);
      ctx.textBaseline = 'middle';
      const put = (text, x, y) => {
        ctx.strokeText(text, x, y);
        ctx.fillText(text, x, y);
      };
      if (vertical) {
        // 竖排：从右往左一列列写，每列从上往下
        ctx.textAlign = 'center';
        const column = size * LINE_HEIGHT;
        lines.forEach((line, i) => {
          const x = box.x + box.w - (i + 0.5) * column;
          graphemes(line).forEach((ch, j) => put(VERTICAL_FORMS[ch] || ch, x, box.y + (j + 0.5) * size * VERTICAL_ADVANCE));
        });
      } else {
        ctx.textAlign = 'left';
        ctx.direction = RTL.test(item.translation) ? 'rtl' : 'ltr';
        const lineHeight = size * LINE_HEIGHT;
        lines.forEach((line, i) => {
          const w = ctx.measureText(line.replace(HANGING, '')).width;
          const x = item.layout.align === 'left' ? box.x : item.layout.align === 'right' ? box.x + box.w - w : box.x + (box.w - w) / 2;
          put(line, x, box.y + (i + 0.5) * lineHeight);
        });
      }
    }
    ctx.restore();
  }

  /** 合成按文字形状覆盖的新图，与预览用同一套画法。 */
  function renderShapes(source, natural, items, options) {
    const { width, height } = exportSize(natural.w, natural.h);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(source, 0, 0, width, height);
    drawShapes(ctx, items, width / natural.w, options);
    return canvas;
  }

  /** 画布 → 图片文件。剪贴板只认 PNG；下载时大图用 JPEG，免得文件动辄几十 MB。 */
  function toBlob(canvas, { forClipboard = false } = {}) {
    const png = forClipboard || canvas.width * canvas.height <= 4000000;
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('toBlob'))),
        png ? 'image/png' : 'image/jpeg',
        png ? undefined : 0.92
      );
    });
  }

  /** 下载文件名：原文件名（去掉扩展名）加目标语言。 */
  function fileName(src, targetId, blob) {
    let base = 'image';
    try {
      if (!String(src).startsWith('data:')) {
        const last = decodeURIComponent(new URL(src).pathname.split('/').pop() || '');
        base = last.replace(/\.[a-z0-9]{2,5}$/i, '') || base;
      }
    } catch {
      /* 网址不合法时用默认名 */
    }
    base = base.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 80) || 'image';
    const ext = blob?.type === 'image/jpeg' ? 'jpg' : 'png';
    return `${base}-${targetId || 'translated'}.${ext}`;
  }

  function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  async function copy(blob) {
    await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
  }

  globalThis.AITrImageRender = {
    FILLS,
    DARK,
    parseHex,
    luminance,
    textColorFor,
    paint,
    dominantColor,
    backdrop,
    ringStrips,
    sampleAt,
    gradientAt,
    coverBox,
    textArea,
    overlayShape,
    inkBox,
    hintColors,
    refineCover,
    wrap,
    layoutText,
    exportSize,
    renderImage,
    VERTICAL_FORMS,
    verticalTarget,
    wrapVertical,
    layoutShape,
    layoutShapes,
    glyphScale,
    drawShapes,
    renderShapes,
    toBlob,
    fileName,
    download,
    copy,
  };
})();
