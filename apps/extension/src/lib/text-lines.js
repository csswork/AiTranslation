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
   *    还没有行的段落，收框附近大小合适的行。夹在段落里、和旁边一样粗的行，大模型漏读了也归这一段。
   *    不能只看字像不像：「フージャー」和隔壁气泡的「フォージャーさん」更像，单个的「し」在哪段都找得到。
   * 4. 只有数字、符号的行（名次、时间、!?）：那段文字里真有它，又挨着或就在框里。
   * 5. 紧挨着已配好的行、又细得多的（注音，竖排在右边，横排在上边）：跟着那一行。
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
          const like = share >= 0.5;
          const started = own.includes(j);
          if (started ? !beside(i, j) : gap > (like ? 0.12 : 0.05)) return;
          // 没有行的段落：不收比整段文字还长出一大截的行
          if (!started && line.room > need(block.text) * 1.8 + 1) return;
          const within = gap === 0 && members(j).some((k) => adjacent(line, info[k]) && Math.abs(Math.log(line.thick / info[k].thick)) < 0.3);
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
      if (own[i] >= 0 || (words[i] && !lettered[i])) return;
      const host = info.findIndex((other, j) => {
        if (j === i || settled[j] < 0 || line.thick > other.thick * 0.7) return false;
        if (blocks[settled[j]].vertical === true ? line.x0 + line.x1 <= other.x0 + other.x1 : line.y0 + line.y1 >= other.y0 + other.y1) return false;
        const pad = other.thick * 0.35;
        return line.x0 < other.x1 + pad && line.x1 > other.x0 - pad && line.y0 < other.y1 + pad && line.y1 > other.y0 - pad;
      });
      if (host >= 0) own[i] = settled[host];
    });
    return own;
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
   * @param {object} grabbed content/image.js 的 grabImage 结果（要能读到像素）
   * @param {(message: object) => Promise<object>} request 发给 service worker
   * @returns {Promise<{lines: Array<{quad: number[][]}>, read: string[]}|null>} 出错、没有文字、读不全都是 null
   */
  async function find({ grabbed, request, providerId, fresh = false, sheet = drawSheet }) {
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
      const reply = await request({ type: 'read-image', purpose: 'lines', fresh, image, imageSize: size, providerId });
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
   * @returns {Array<Array<{quad: number[][], text: string}>>|null} 与 blocks 等长，配不上的是空数组
   */
  function match(blocks, located, width, height) {
    if (!located || !blocks.length) return null;
    const own = assign(blocks, located.lines, located.read, width, height);
    const out = blocks.map(() => []);
    own.forEach((j, i) => { if (j >= 0) out[j].push({ quad: located.lines[i].quad, text: String(located.read[i] ?? '') }); });
    return out.filter((list) => list.length).length >= blocks.length * TRUST ? out : null;
  }

  globalThis.AITrTextLines = { MAX_LINES, measure, need, contained, assign, dedupe, sheetLayout, drawSheet, find, late, match };
})();
