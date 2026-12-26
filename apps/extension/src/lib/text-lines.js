/**
 * 图片翻译的「文字在哪里」：本机的文字检测给出每一行的位置（offscreen/text-detect.js），大模型只负责读字。
 *
 * 大模型读字很准，但给的坐标不稳：同一张图连问几次能差出一两行。检测器给的位置准，却不知道写了什么，
 * 所以把每一行裁出来、印上编号拼成一张图，请大模型读「编号 + 文字」，再按文字内容把各行配给大模型分好的段落。
 * 不要把检测出的坐标写进提示词让大模型填行号：它会照抄坐标，表格里看错一行，后面就整片错开一行。
 *
 * 任何一步出错、结果不可信都返回 null，由调用方退回按笔画勾形状的老办法（text-shapes.js 的 findShapes）。
 * 与 lang.js 一样不能出现 import / export。
 */
(() => {
  /** 一张图的行数超过它就不拼图：字缩得太小，读不准。 */
  const MAX_LINES = 200;
  /** 检测出的框比文字本身大一圈，除以它约等于字的高度。 */
  const LOOSE = 1.35;
  /** 拼图里每行缩放到大约这么粗（像素）。 */
  const SHEET_THICK = 34;
  /** 大模型读回的行数、分到行的段落数少于这个比例，说明这一趟没读好。 */
  const TRUST = 0.6;
  /** 段落已经读回来之后，最多再等这么久。 */
  const LATE_MS = 10_000;

  const CJK = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/g;
  const plain = (text) => String(text ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const hasLetter = (text) => /\p{L}/u.test(String(text ?? ''));

  /** 四个角（像素）→ 外接框、粗细、长度，以及大约放得下几个字（中日韩文一个字算 1，拉丁字母算 0.55）。 */
  function measure(quad) {
    const xs = quad.map((p) => p[0]);
    const ys = quad.map((p) => p[1]);
    const side = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    const a = side(quad[0], quad[1]);
    const b = side(quad[1], quad[2]);
    const thick = Math.min(a, b) / LOOSE;
    return {
      quad,
      x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys),
      thick,
      room: Math.max(0.5, (Math.max(a, b) - 0.35 * thick) / Math.max(1, thick)),
    };
  }

  /** 一段文字大约要占几个字的位置，和 measure 的 room 同一把尺子。 */
  function need(text) {
    const chars = String(text || '').replace(/\s/g, '');
    const cjk = (chars.match(CJK) || []).length;
    return cjk + (chars.length - cjk) * 0.55 || 0.5;
  }

  /** a 有多少能在 b 里连着找到（0-1）。 */
  function contained(a, b) {
    if (!a || !b) return 0;
    if (b.includes(a)) return 1;
    let best = 0;
    const row = new Array(b.length + 1).fill(0);
    for (let i = 1; i <= a.length; i += 1) {
      let diagonal = 0;
      for (let j = 1; j <= b.length; j += 1) {
        const up = row[j];
        row[j] = a[i - 1] === b[j - 1] ? diagonal + 1 : 0;
        diagonal = up;
        if (row[j] > best) best = row[j];
      }
    }
    return best / a.length;
  }

  /** 两行挨着：外接框之间的空隙不到一个多字（行距再宽也在这个范围里）。 */
  function adjacent(a, b) {
    const dx = Math.max(a.x0 - b.x1, b.x0 - a.x1, 0);
    const dy = Math.max(a.y0 - b.y1, b.y0 - a.y1, 0);
    return Math.hypot(dx, dy) <= Math.max(a.thick, b.thick) * 1.2;
  }

  /**
   * 把检测出的行配给段落。一段的各行一定挨在一起，所以先找有把握的，再从它们往旁边长：
   * 1. 有把握的：这一行读出的字（两个字以上）原样出现在某段文字里；好几段都有时取近的。段落的框会偏一两行，
   *    只用来在相同的字里挑近的、排除离得太远的。
   * 2. 同一段里配到的行分成了几堆时，留下字最多的一堆，另外几堆只有就在段落的框里才留。
   * 3. 其余的行（读错了字、只有一个字）：挨着哪段已有的行、又像那段的字或那段还缺着字，就归哪段；
   *    还没有行的段落，收框附近大小合适的行。中日韩文字的段落里，
   *    夹在框里、和旁边一样粗、起点也对齐的行，大模型漏读了也归这一段（英文网页里这样的行多半是另一条的说明）。
   *    不能只看字像不像：「フージャー」和隔壁气泡的「フォージャーさん」更像，单个的「し」在哪段都找得到。
   * 4. 只有数字、符号的行（名次、时间、!?）：那段文字里真有它，又挨着或就在框里。
   * 5. 紧挨着已配好的行、又细得多的（注音，竖排在右边，横排在上边）：跟着那一行。只有中日韩文字才有注音：
   *    英文网页里标题上方的灰色小字是上一条的，收进来会被盖掉又没有译文。
   * @param {Array<{text: string, box: {x,y,w,h}}>} blocks 大模型分好的段落，坐标 0-1
   * @param {Array<{quad: number[][]}>} lines 检测出的行，坐标 0-1
   * @param {string[]} read 每一行读出的文字，没读到的是 undefined
   * @returns {number[]} 每一行归第几段，-1 是不属于任何一段
   */
  function assign(blocks, lines, read, width, height) {
    const side = Math.max(width, height);
    const info = lines.map(({ quad }) => measure(quad.map(([x, y]) => [x * width, y * height])));
    const texts = blocks.map((b) => plain(b.text));
    const words = info.map((_, i) => plain(read[i]));
    const lettered = info.map((_, i) => hasLetter(words[i]));
    /** 行的中心离段落的框多远（相对长边，在框里是 0），以及离框中心多远。 */
    const distance = info.map((line) => blocks.map((block) => {
      if (!block.box) return { gap: Infinity, away: Infinity };
      const cx = (line.x0 + line.x1) / 2;
      const cy = (line.y0 + line.y1) / 2;
      const x0 = block.box.x * width;
      const y0 = block.box.y * height;
      const x1 = x0 + block.box.w * width;
      const y1 = y0 + block.box.h * height;
      return {
        gap: Math.hypot(Math.max(x0 - cx, 0, cx - x1), Math.max(y0 - cy, 0, cy - y1)) / side,
        away: Math.hypot(cx - (x0 + x1) / 2, cy - (y0 + y1) / 2) / side,
      };
    }));
    const own = info.map(() => -1);
    const members = (j) => own.flatMap((k, i) => (k === j ? [i] : []));

    // 1. 有把握的
    info.forEach((_, i) => {
      const text = words[i];
      if (!lettered[i] || text.length < 2) return;
      let best = Infinity;
      texts.forEach((whole, j) => {
        if (!whole.includes(text)) return;
        const { gap, away } = distance[i][j];
        // 整段就这一行，字全对上：框偏得再多也认；两三个字的一截（「です」）到处都有，只认近的
        if (gap > (whole === text ? 0.2 : text.length > 3 ? 0.12 : 0.05)) return;
        const score = gap + 0.15 * away - (whole === text ? 0.02 : 0);
        if (score < best) { best = score; own[i] = j; }
      });
    });

    // 2. 分成几堆的留下字最多的一堆
    blocks.forEach((_, j) => {
      const left = new Set(members(j));
      const heaps = [];
      while (left.size) {
        const heap = [left.values().next().value];
        left.delete(heap[0]);
        for (const i of heap) for (const k of left) if (adjacent(info[i], info[k])) { heap.push(k); left.delete(k); }
        heaps.push(heap);
      }
      const chars = (heap) => heap.reduce((sum, i) => sum + words[i].length, 0);
      heaps.sort((a, b) => chars(b) - chars(a) || distance[a[0]][j].gap - distance[b[0]][j].gap);
      for (const heap of heaps.slice(1)) for (const i of heap) if (distance[i][j].gap > 0.015) own[i] = -1;
    });

    // 3. 从已有的行往旁边长，每次收最合适的一行
    const lacking = (j, line) => {
      const whole = need(blocks[j].text);
      const filled = members(j).reduce((sum, i) => sum + info[i].room, 0);
      return whole - filled >= 0.5 * Math.min(whole, line.room);
    };
    const beside = (i, j) => members(j).some((k) => adjacent(info[i], info[k]));
    for (;;) {
      let pick = null;
      info.forEach((line, i) => {
        if (own[i] >= 0 || !lettered[i]) return;
        blocks.forEach((block, j) => {
          const { gap } = distance[i][j];
          const share = words[i].length > 1 ? contained(words[i], texts[j]) : 0;
          // 英文读字很少出错：对不上的就是别的内容，不因为段落还缺字就收；两三个字母碰巧相同也不算像
          const latin = /\p{Script=Latin}/u.test(words[i]);
          const like = share >= 0.5 && (!latin || share * words[i].length >= 3);
          if (latin && !like) return;
          const started = own.includes(j);
          if (started ? !beside(i, j) : gap > (like ? 0.12 : 0.05)) return;
          // 没有行的段落：不收比整段文字还长出一大截的行
          if (!started && line.room > need(block.text) * 1.8 + 1) return;
          const within = gap === 0 && (block.text.match(CJK) || []).length > 0 && members(j).some((k) => adjacent(line, info[k])
            && Math.abs(Math.log(line.thick / info[k].thick)) < 0.25
            && Math.abs(block.vertical === true ? line.y0 - info[k].y0 : line.x0 - info[k].x0) < line.thick * 0.8);
          if (!lacking(j, line) && share < 0.8 && !within) return;
          const score = share + (started ? 0.3 : 0) + (gap < 0.01 ? 0.3 : 0) - gap * 4;
          if (!pick || score > pick.score) pick = { i, j, score };
        });
      });
      if (!pick) break;
      own[pick.i] = pick.j;
    }

    // 4. 只有数字、符号的行
    const main = [...own];
    info.forEach((_, i) => {
      const raw = String(read[i] ?? '').normalize('NFKC').replace(/\s/g, '');
      if (own[i] >= 0 || !raw || lettered[i]) return;
      let best = Infinity;
      blocks.forEach((block, j) => {
        const text = String(block.text).normalize('NFKC');
        // 数字要整个对上（8 不算 86 里的）
        const has = words[i] ? (text.match(/\d[\d.,:/]*/g) || []).some((n) => plain(n) === words[i]) : text.replace(/\s/g, '').includes(raw);
        const { gap } = distance[i][j];
        if (!has || gap >= best || !(gap < 0.02 || (gap < 0.05 && main.some((k, m) => k === j && adjacent(info[i], info[m]))))) return;
        best = gap;
        own[i] = j;
      });
    });

    // 5. 注音
    const settled = [...own];
    info.forEach((line, i) => {
      if (own[i] >= 0 || (words[i] && !lettered[i]) || /\p{Script=Latin}/u.test(words[i])) return;
      const host = info.findIndex((other, j) => {
        if (j === i || settled[j] < 0 || line.thick > other.thick * 0.7 || !(blocks[settled[j]].text.match(CJK) || []).length) return false;
        if (blocks[settled[j]].vertical === true ? line.x0 + line.x1 <= other.x0 + other.x1 : line.y0 + line.y1 >= other.y0 + other.y1) return false;
        const pad = other.thick * 0.35;
        return line.x0 < other.x1 + pad && line.x1 > other.x0 - pad && line.y0 < other.y1 + pad && line.y1 > other.y0 - pad;
      });
      if (host >= 0) own[i] = settled[host];
    });
    return own;
  }

  /** 一个字符大约多宽（字号的倍数）：切开一行时估位置用。 */
  const charWidth = (ch) => (/[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af\uff00-\uffef]/.test(ch) ? 1 : /[\s.,:;|!'()[\]il]/.test(ch) ? 0.3 : 0.55);

  /**
   * 估出的切点挪到最近的空白处：沿行的方向找没有笔画的一段，取附近最宽的那段的中间。读不到像素时原样返回。
   * @param at 沿行方向的像素坐标
   */
  function snap(ctx, line, vertical, at, width, height) {
    const x0 = Math.max(0, Math.floor(line.x0));
    const y0 = Math.max(0, Math.floor(line.y0));
    const w = Math.min(width, Math.ceil(line.x1)) - x0;
    const h = Math.min(height, Math.ceil(line.y1)) - y0;
    if (!ctx || w < 4 || h < 4) return at;
    let image;
    try { image = ctx.getImageData(x0, y0, w, h); } catch { return at; }
    const { data } = image;
    const bg = globalThis.AITrImageRender.dominantColor([image]);
    if (!bg) return at;
    const start = vertical ? y0 : x0;
    const reach = line.thick * 1.2;
    const [along, across] = vertical ? [h, w] : [w, h];
    const blank = (a) => {
      let ink = 0;
      for (let c = 0; c < across; c += 1) {
        const p = (vertical ? a * w + c : c * w + a) * 4;
        if (Math.max(Math.abs(data[p] - bg.r), Math.abs(data[p + 1] - bg.g), Math.abs(data[p + 2] - bg.b)) > 48) ink += 1;
      }
      return ink <= across * 0.04;
    };
    let best = null;
    let from = -1;
    const first = Math.max(0, Math.floor(at - start - reach));
    const last = Math.min(along - 1, Math.ceil(at - start + reach));
    for (let a = first; a <= last + 1; a += 1) {
      if (a <= last && blank(a)) { if (from < 0) from = a; continue; }
      if (from < 0) continue;
      const middle = start + (from + a) / 2;
      // 宽的空白优先，差不多宽时取近的
      const score = a - from - Math.abs(middle - at) * 0.25;
      if (!best || score > best.score) best = { score, middle };
      from = -1;
    }
    return best ? best.middle : at;
  }

  /**
   * 一行里不只有要翻译的字时切开：检测把「1. 标题」「Nadia 10:12」、导航栏的几项框成一行，
   * 而段落里没有编号、时间，或者几项各是一段。整行盖住，编号和时间就被抹掉了。
   * 按读出的文字找到各段在行里的位置，切成几截；多出来的（编号、时间、分隔线）单独成一截，不归任何一段。
   */
  function split(blocks, lines, read, width, height, ctx = null) {
    const side = Math.max(width, height);
    const out = { lines: [], read: [] };
    const keep = (line, text) => { out.lines.push(line); out.read.push(text); };
    lines.forEach((line, i) => {
      const raw = String(read[i] ?? '').normalize('NFKC');
      // 去掉标点空格后的每个字，对应原文里的第几个字符
      const at = [];
      let bare = '';
      [...raw].forEach((ch, k) => { const p = plain(ch); for (const c of p) { bare += c; at.push(k); } });
      const px = measure(line.quad.map(([x, y]) => [x * width, y * height]));
      const vertical = px.y1 - px.y0 > (px.x1 - px.x0) * 1.3;
      const [q0, q1] = line.quad;
      const level = Math.abs(Math.sin(2 * Math.atan2((q1[1] - q0[1]) * height, (q1[0] - q0[0]) * width))) < 0.12;
      const cuts = [];
      if (level && hasLetter(bare)) {
        const near = blocks.filter((block) => {
          if (!block.box) return false;
          const text = plain(block.text);
          if (text.length < 2 || text.length >= bare.length || !bare.includes(text)) return false;
          const x0 = block.box.x * width;
          const y0 = block.box.y * height;
          return Math.hypot(Math.max(x0 - px.x1, px.x0 - x0 - block.box.w * width, 0), Math.max(y0 - px.y1, px.y0 - y0 - block.box.h * height, 0)) / side <= 0.05;
        }).map((block) => plain(block.text));
        // 长的先占位置，互不重叠
        for (const text of near.sort((a, b) => b.length - a.length)) {
          for (let from = bare.indexOf(text); from >= 0; from = bare.indexOf(text, from + 1)) {
            const to = from + text.length;
            // 要从词的边上切：「art」不能从「start」里切出来
            const [a, b] = [at[from], at[to - 1]];
            const chars = [...raw];
            const joined = (x, y) => /\p{Script=Latin}/u.test(chars[x] || '') && /\p{Script=Latin}/u.test(chars[y] || '');
            if (joined(a - 1, a) || joined(b, b + 1) || cuts.some((cut) => from < cut.to && to > cut.from)) continue;
            cuts.push({ from, to, a, b: b + 1 });
            break;
          }
        }
      }
      if (!cuts.length) { keep(line, read[i]); return; }
      cuts.sort((m, n) => m.from - n.from);
      const chars = [...raw];
      const total = chars.reduce((sum, ch) => sum + charWidth(ch), 0);
      const [lo, hi] = vertical ? [px.y0, px.y1] : [px.x0, px.x1];
      // 框两头各比字长出一点
      const margin = Math.min(px.thick * 0.2, (hi - lo) * 0.05);
      const place = (k) => lo + margin + ((hi - lo - margin * 2) * chars.slice(0, k).reduce((sum, ch) => sum + charWidth(ch), 0)) / total;
      const marks = [0, ...cuts.flatMap(({ a, b }) => [a, b]), chars.length];
      const spots = marks.map((k, n) => (n === 0 ? lo : n === marks.length - 1 ? hi
        : k === 0 ? lo : k === chars.length ? hi : snap(ctx, px, vertical, place(k), width, height)));
      for (let n = 0; n + 1 < marks.length; n += 1) {
        if (marks[n + 1] <= marks[n] || spots[n + 1] - spots[n] < 1) continue;
        const text = chars.slice(marks[n], marks[n + 1]).join('').trim();
        const [x0, y0, x1, y1] = vertical ? [px.x0, spots[n], px.x1, spots[n + 1]] : [spots[n], px.y0, spots[n + 1], px.y1];
        keep({ ...line, quad: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => [x / width, y / height]) }, text);
      }
    });
    return out;
  }

  /** 长图分块检测时，相邻两块的重叠处同一行会出现两次，留大的那个。 */
  function dedupe(lines, width, height) {
    const boxes = lines.map(({ quad }) => measure(quad.map(([x, y]) => [x * width, y * height])));
    const area = (b) => (b.x1 - b.x0) * (b.y1 - b.y0);
    const drop = new Set();
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        if (drop.has(i) || drop.has(j) || lines[i].part === lines[j].part) continue;
        const [a, b] = [boxes[i], boxes[j]];
        const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
        const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
        if (w <= 0 || h <= 0 || w * h < 0.6 * Math.min(area(a), area(b))) continue;
        drop.add(area(a) >= area(b) ? j : i);
      }
    }
    return lines.filter((_, i) => !drop.has(i));
  }

  /** 编号拼图的排法：每行缩放到差不多粗，矮的在前，排成接近正方形。纯计算。 */
  function sheetLayout(lines, natural) {
    const GAP = 14;
    const TAG = 22;
    const cells = lines.map(({ quad }, i) => {
      const box = measure(quad.map(([x, y]) => [x * natural.w, y * natural.h]));
      const pad = Math.min(box.x1 - box.x0, box.y1 - box.y0) * 0.06;
      const sx = Math.max(0, box.x0 - pad);
      const sy = Math.max(0, box.y0 - pad);
      const sw = Math.max(1, Math.min(natural.w, box.x1 + pad) - sx);
      const sh = Math.max(1, Math.min(natural.h, box.y1 + pad) - sy);
      const scale = Math.min(3, Math.max(0.4, SHEET_THICK / Math.max(1, Math.min(box.x1 - box.x0, box.y1 - box.y0))));
      return { id: i + 1, sx, sy, sw, sh, dw: sw * scale, dh: sh * scale, w: Math.max(38, sw * scale), h: sh * scale + TAG };
    });
    const area = cells.reduce((sum, c) => sum + (c.w + GAP) * (c.h + GAP), 0);
    const width = Math.max(Math.sqrt(area) * 1.12, ...cells.map((c) => c.w + GAP * 2));
    let x = GAP;
    let y = GAP;
    let row = 0;
    for (const cell of [...cells].sort((a, b) => a.h - b.h)) {
      if (x + cell.w + GAP > width) { x = GAP; y += row + GAP; row = 0; }
      cell.x = x;
      cell.y = y;
      x += cell.w + GAP;
      row = Math.max(row, cell.h);
    }
    return { cells, tag: TAG, side: Math.ceil(Math.max(width, y + row + GAP)) };
  }

  /** 把每一行从原图裁下来，上面印好编号，拼成一张送检图。 */
  function drawSheet(source, natural, lines) {
    const { cells, tag, side } = sheetLayout(lines, natural);
    const canvas = document.createElement('canvas');
    canvas.width = side;
    canvas.height = side;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#9aa0a6';
    ctx.fillRect(0, 0, side, side);
    ctx.imageSmoothingQuality = 'high';
    ctx.font = 'bold 18px Helvetica, Arial, sans-serif';
    ctx.textBaseline = 'middle';
    for (const cell of cells) {
      ctx.fillStyle = '#ffe94d';
      ctx.fillRect(cell.x, cell.y, 34, tag - 2);
      ctx.fillStyle = '#d00000';
      ctx.fillText(String(cell.id), cell.x + 3, cell.y + tag / 2);
      ctx.drawImage(source, cell.sx, cell.sy, cell.sw, cell.sh, cell.x, cell.y + tag, cell.dw, cell.dh);
    }
    return globalThis.AITrTiles.squareImage(canvas, 0, 0, side, side);
  }

  /**
   * 检测每一行的位置并读出文字。与「找段落」的识图请求同时进行，不多等。
   * 右键翻译图片与截图翻译共用。
   * @param {object} grabbed 送检的图（要能读到像素）：parts、plan、fullHeight、width、height 同 AITrTiles.squareParts 的那份画布，
   *   source 与 natural 是原图和它的尺寸（从原图裁各行）
   * @param {string} [surface] 截图翻译传 'screenshot'，读字的识图请求记在截图翻译名下
   * @param {(message: object) => Promise<object>} request 发给 service worker
   * @returns {Promise<{lines: Array<{quad: number[][]}>, read: string[]}|null>} 出错、没有文字、读不全都是 null
   */
  async function find({ grabbed, request, providerId, surface, fresh = false, sheet = drawSheet }) {
    try {
      const found = await Promise.all(grabbed.parts.map(async (part, index) => {
        const reply = await request({ type: 'detect-text', image: part.image, frame: part.frame });
        if (!reply?.ok || !Array.isArray(reply.lines)) throw new Error(reply?.error || 'detect_failed');
        const { top, height } = grabbed.plan[index];
        return reply.lines.map(({ quad }) => ({ part: index, quad: quad.map(([x, y]) => [x, (top + y * height) / grabbed.fullHeight]) }));
      }));
      const lines = dedupe(found.flat(), grabbed.width, grabbed.height);
      if (!lines.length || lines.length > MAX_LINES) return null;
      const { image, size } = sheet(grabbed.source, grabbed.natural, lines);
      const reply = await request({ type: 'read-image', purpose: 'lines', surface, fresh, image, imageSize: size, providerId });
      if (!reply?.ok) return null;
      const read = new Array(lines.length);
      for (const { id, text } of reply.blocks || []) if (Number.isInteger(id) && id >= 1 && id <= lines.length) read[id - 1] = text;
      // 没有编号（还没更新的后台按普通识图处理）或漏了一大半：这一趟不能用
      if (read.filter((text) => text !== undefined).length < lines.length * TRUST) return null;
      return { lines, read };
    } catch {
      return null;
    }
  }

  /** 段落已经有了，位置还没回来：最多再等 LATE_MS，等不到就当没有。 */
  function late(pending, ms = LATE_MS) {
    let timer = 0;
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); });
    return Promise.race([pending, timeout]).finally(() => clearTimeout(timer));
  }

  /**
   * 每段文字各有哪几行。能配上行的段落太少说明这张图检测或读字不可靠，返回 null。
   * @param ctx 用来把切点挪到空白处，可以没有
   * @returns {{rows: Array<Array<{quad: number[][], text: string}>>, others: Array<{quad: number[][]}>}|null}
   *   rows 与 blocks 等长，配不上的是空数组；others 是读得出字、但不属于任何一段的行（不翻译，遮盖要让开）
   */
  function match(blocks, located, width, height, ctx = null) {
    if (!located || !blocks.length) return null;
    const { lines, read } = split(blocks, located.lines, located.read, width, height, ctx);
    const own = assign(blocks, lines, read, width, height);
    const rows = blocks.map(() => []);
    const others = [];
    own.forEach((j, i) => {
      if (j >= 0) rows[j].push({ quad: lines[i].quad, text: String(read[i] ?? '') });
      else if (plain(read[i])) others.push({ quad: lines[i].quad });
    });
    return rows.filter((list) => list.length).length >= blocks.length * TRUST ? { rows, others } : null;
  }

  globalThis.AITrTextLines = { MAX_LINES, measure, need, contained, assign, split, dedupe, sheetLayout, drawSheet, find, late, match };
})();
