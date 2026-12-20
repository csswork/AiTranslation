/**
 * 把 pdf.js 的文字片段拼成「可以整体翻译、再盖回原位」的段落块。
 *
 * PDF 里没有段落，只有一串带坐标的文字片段（常常一个词、甚至半个词一段），
 * 顺序大体是内容流顺序——对多数排版器来说就是阅读顺序，双栏也是先左栏再右栏。
 * 所以这里不重新排序，只按顺序做两步合并：
 *   片段 → 行：基线接近、从左往右接着排、中间没有大空隙；
 *   行   → 块：字号接近、上下挨着、水平方向有重叠。
 *
 * 坐标约定：输入已换算到「页面左上角为原点、向下为正」的 CSS 像素（缩放 1），
 * y 是基线，size 是字号，font 是 pdf.js 的字体名（可省略）。纯函数、无 DOM，可以在 node 里测。
 *
 * 和 lang.js 一样不能用 import / export，结果挂在 globalThis 上。
 */
(() => {
  /** 单个块最多多少字。再长就在行边界切开：既控制单次请求大小，也让译文的字号更容易排下。 */
  const MAX_BLOCK_CHARS = 1200;
  /** 每批送多少块、最多多少字（与区域翻译同一量级，托管接口单次上限 6000 字、100 段）。 */
  const BATCH_ITEMS = 25;
  const BATCH_CHARS = 2200;
  /** 接不上上一块时，往前再找几块（见 buildBlocks）。 */
  const RECENT_BLOCKS = 6;

  const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}　-〿＀-￯]/u;
  const LETTER = /\p{L}/gu;

  /** 两段文字之间要不要补空格：中日韩文字之间不补。 */
  function glue(before, after) {
    if (!before || !after) return '';
    if (/\s$/.test(before) || /^\s/.test(after)) return '';
    if (CJK.test(before.at(-1)) || CJK.test(after[0])) return '';
    return ' ';
  }

  /**
   * 部首字符换成正常汉字。有些 PDF（Chrome、macOS 生成的中文文件常见）的字形对照表把「一」「门」
   * 记成了康熙部首（U+2F00 起）或部首补充区（U+2E80 起）里长得一样的字符，抽出来的「⼀」「⻔」
   * 会让用词偏好、义项提示、缓存都对不上。康熙部首按 NFKC 换；部首补充区大多没有 NFKC 对应，
   * 只换本身就是一个完整汉字的那些（按 Unicode 的 EquivalentUnifiedIdeograph），偏旁形状的不动。
   * 不对整段做 NFKC：那样会把全角标点也换成半角。
   */
  const RADICALS = {
    '⺟': '母', '⺠': '民', '⻁': '虎', '⻄': '西', '⻅': '见', '⻆': '角', '⻉': '贝', '⻋': '车',
    '⻑': '長', '⻓': '长', '⻔': '门', '⻘': '青', '⻙': '韦', '⻚': '页', '⻛': '风', '⻜': '飞',
    '⻝': '食', '⻢': '马', '⻣': '骨', '⻤': '鬼', '⻥': '鱼', '⻦': '鸟', '⻧': '卤', '⻨': '麦',
    '⻩': '黄', '⻪': '黾', '⻫': '斉', '⻬': '齐', '⻭': '歯', '⻮': '齿', '⻯': '竜', '⻰': '龙',
    '⻲': '亀', '⻳': '龟',
  };
  function fixRadicals(text) {
    return text.replace(/[\u2E80-\u2EF3\u2F00-\u2FD5]/gu, (ch) => RADICALS[ch] || (ch >= '\u2F00' ? ch.normalize('NFKC') : ch));
  }

  /**
   * 两端对齐的正文：一行里各处的空隙（空白片段的宽度）都一样宽，空隙再宽也是词间空格。
   * 表格同一行的几格之间空隙宽窄不一；表头那种等距的几格、或者只有一处空隙（看不出宽窄）时，
   * 还要左右两边都和上一行或下一行对齐（正文的整行两边齐平，表头和下面的数据行对不齐）才算正文；
   * 而且空隙后面那段的起点不能和上下行断开处的起点对齐：那是栏间距或表格的列（双栏按行交错写入时，
   * 每行都是「左栏一段 + 空隙 + 右栏一段」，两边也齐平）。
   */
  const evenGaps = (gaps) => gaps.length > 0 && Math.max(...gaps) <= Math.min(...gaps) * 1.1;
  /** 一眼就能认出的两端对齐行：两处以上空隙、一样宽、都不超过 2.2 个字宽。 */
  const plainlyJustified = (row) => row.gaps.length >= 2 && evenGaps(row.gaps) && Math.max(...row.gaps) <= row.size * 2.2;

  function justified(row, neighbors) {
    if (plainlyJustified(row)) return true;
    if (!evenGaps(row.gaps)) return false;
    const near = row.size * 0.3;
    const around = neighbors.filter((other) => other && Math.abs(other.y - row.y) < row.size * 2.5);
    const flush = around.some((other) => Math.abs(other.left - row.left) < near && Math.abs(other.right - row.right) < near);
    // 只和本身不像正文的上下行比（正文行的词间断开处是随机的，碰巧对上不算）
    const column = around.some((other) => !plainlyJustified(other) &&
      other.starts.some((x) => row.starts.some((at) => Math.abs(x - at) < near)));
    return flush && !column;
  }

  /** 片段 → 行。 */
  function buildLines(items) {
    const raw = [];
    let line = null;
    for (const item of items) {
      if (!item || item.rotated) {
        line = null;
        continue;
      }
      const str = fixRadicals(String(item.str || ''));
      // 纯空白片段：pdf.js 用它标出词间或格间的空隙，宽度可能横跨整整一格。
      // 只记下「这里有空格」，不能算进行宽，否则表格同一行的各格会连成一行。
      if (!str.trim()) {
        if (line && str) {
          line.space = true;
          const width = item.w || 0;
          // 超过一个字宽的空隙可能是表格分格，也可能是两端对齐撑开的词间距：
          // 先在这里断开，整行收齐后再看（见 justified）。正文的普通词间空格本来就在文字片段里
          if (width > Math.max(item.size || 0, line.size)) line.soft = true;
          if (width > 0) line.row.gaps.push(width);
        }
        if (item.hasEOL && line) line.ended = true;
        continue;
      }
      const size = item.size > 0 ? item.size : 10;
      const right = item.x + Math.max(0, item.w || 0);
      const fresh =
        !line ||
        line.ended ||
        Math.abs(item.y - line.y) > Math.min(size, line.size) * 0.5 ||
        item.x < line.right - Math.max(size, line.size) * 0.6 || // 回到左边：换行了
        // 中间空得太远：分栏或表格的另一格（有空白片段标出的空隙已经记在 soft 里，留到后面判断）
        (!line.soft && item.x - line.right > Math.max(size, line.size) * 2.2);
      if (fresh || line.soft) {
        // row：同一条视觉行里被宽空隙隔开的几段共用一个，记下这一行所有空隙的宽度
        const row = fresh ? { gaps: [], parts: [] } : line.row;
        line = { text: str, left: item.x, right, y: item.y, size, ended: false, soft: false, space: false, fonts: new Set(), row };
        row.parts.push(line);
        raw.push(line);
      } else {
        const gap = item.x - line.right;
        if (line.space || gap > Math.min(size, line.size) * 0.12) line.text += glue(line.text, str);
        line.space = false;
        line.text += str;
        line.right = Math.max(line.right, right);
        line.size = Math.max(line.size, size);
      }
      if (item.font) line.fonts.add(item.font);
      if (item.hasEOL) line.ended = true;
    }
    // 被宽空隙断开的几段：两端对齐的正文接回一行，表格的几格保持分开
    const rows = [...new Set(raw.map((part) => part.row))];
    for (const row of rows) {
      row.y = row.parts[0].y;
      row.left = Math.min(...row.parts.map((part) => part.left));
      row.right = Math.max(...row.parts.map((part) => part.right));
      row.size = Math.max(...row.parts.map((part) => part.size));
      row.starts = row.parts.slice(1).map((part) => part.left); // 各处宽空隙后面那段从哪里开始
    }
    const lines = [];
    rows.forEach((row, i) => {
      const [head, ...rest] = row.parts;
      if (rest.length && justified(row, [rows[i - 1], rows[i + 1]])) {
        for (const part of rest) {
          head.text += glue(head.text, part.text) + part.text;
          head.right = Math.max(head.right, part.right);
          head.size = Math.max(head.size, part.size);
          for (const font of part.fonts) head.fonts.add(font);
        }
        lines.push(head);
      } else {
        lines.push(...row.parts);
      }
    });
    return lines
      .map((l) => ({ ...l, text: l.text.replace(/\s+/g, ' ').trim() }))
      .filter((l) => l.text)
      .map(({ ended, soft, space, row, ...l }) => ({ ...l, top: l.y - l.size * 0.9, bottom: l.y + l.size * 0.28 }));
  }

  /**
   * 标出表格单元格：同一条基线上还有别的行（左右分开的几格），而且自己不长。
   * 双栏正文同样左右并排，但每行都很长，不算。
   */
  function markCells(lines) {
    for (const line of lines) {
      line.cell = line.right - line.left < line.size * 15 && lines.some((other) => other !== line &&
        Math.abs(other.y - line.y) < Math.min(other.size, line.size) * 0.5 &&
        (other.right <= line.left || other.left >= line.right));
    }
    return lines;
  }

  /**
   * 把多行合成一段：英文行尾连字符断开的词接回去。
   * 行尾的连字符可能是排版断词（remark-/ably），也可能是复合词本来的连字符恰好落在行尾
   * （Retrieval-/augmented），光看这两行分不出来；context 是同一页的全部文字，
   * 别处出现过带连字符的完整写法就保留连字符。
   */
  function joinLines(texts, context = '') {
    let out = '';
    for (const raw of texts) {
      const text = raw.trim();
      if (!text) continue;
      if (!out) {
        out = text;
      } else if (/\p{Ll}-$/u.test(out) && /^\p{Ll}/u.test(text)) {
        // 本来就带连字符的复合词（state-of-the-）保留连字符，只是不补空格
        const word = out.slice(out.lastIndexOf(' ') + 1, -1);
        const next = text.match(/^\p{L}+/u)[0];
        const keep = word.includes('-') || context.includes(`${word}-${next}`);
        out = (keep ? out : out.slice(0, -1)) + text;
      } else {
        out += glue(out, text) + text;
      }
    }
    return out;
  }

  /** 行 → 块。 */
  function buildBlocks(items) {
    const blocks = [];
    let block = null;
    const lines = markCells(buildLines(items));
    const context = lines.map((line) => line.text).join('\n');
    /** 这一行能不能接在这一块下面。 */
    const fits = (block, line) => {
      const last = block.lines.at(-1);
      // 上一行比这一段明显短：段落在那里结束了，或者它是小标题
      const reach = Math.max(block.right, line.right);
      const short = last.right < reach - Math.max(block.size * 8, (reach - block.left) * 0.3);
      // 上下两行用的字体完全不同：多半是粗体小标题接正文。行内夹几个粗体词时仍有共用的正文字体。
      // 有的 PDF 把同一款字体拆成很多子集（中日韩文件常见，一行里就有好几个字体），换行后换了子集
      // 也会「完全不同」：这种情况上一行排满了整行、或者一行里用到两个以上字体，不算换了样式
      const restyled = last.fonts.size && line.fonts.size && last.fonts.size <= 2 && line.fonts.size <= 2 &&
        last.right < reach - block.size &&
        ![...line.fonts].some((font) => last.fonts.has(font));
      return (
        !short &&
        !restyled &&
        !(line.cell && last.cell) && // 表格的格子各自成块，保持行列不变
        // 格子与普通行相接（表格标题接表头、格内换行）：只有左边对齐时才是同一段
        (!(line.cell || last.cell) || Math.abs(line.left - block.left) < block.size) &&
        line.size / block.size < 1.3 &&
        block.size / line.size < 1.3 &&
        line.top >= last.top + last.size * 0.3 && // 在上一行下面
        line.top - last.bottom < block.size * 0.75 && // 行距以内，没有段间空白
        line.left < block.right + block.size && // 水平方向有重叠
        line.right > block.left - block.size &&
        block.chars + line.text.length <= MAX_BLOCK_CHARS
      );
    };
    for (const line of lines) {
      // 先接在上一块下面（内容流就是阅读顺序时总是这样）。接不上时，再看前面几块里有没有
      // 左边对齐、刚好在这一行正上方的：有的 PDF 不按阅读顺序写字（双栏按行交错写、页眉页脚最后写），
      // 只看上一块的话每行都会自成一块
      const target = block && fits(block, line) ? block
        : blocks.slice(-RECENT_BLOCKS).reverse()
          .find((other) => other !== block && Math.abs(line.left - other.lines.at(-1).left) < other.size && fits(other, line));
      if (target) {
        block = target;
      } else {
        block = { lines: [], left: line.left, right: line.right, top: line.top, bottom: line.bottom, size: line.size, chars: 0, cell: true };
        blocks.push(block);
      }
      block.lines.push(line);
      block.left = Math.min(block.left, line.left);
      block.right = Math.max(block.right, line.right);
      block.bottom = Math.max(block.bottom, line.bottom);
      block.chars += line.text.length;
      block.cell &&= line.cell;
    }
    return blocks.map((b) => {
      const text = joinLines(b.lines.map((l) => l.text), context);
      const letters = (text.match(LETTER) || []).length;
      // 外扩一点再盖：PDF 记录的字宽常比实际渲染的字形略窄，不扩的话右边会露出原文的残笔。
      // 表格格子紧挨着表格线，只扩一小圈，免得把线盖掉
      const pad = b.size * 0.12;
      return {
        text,
        left: b.left - pad,
        top: b.top - pad,
        width: b.right - b.left + pad + b.size * (b.cell ? 0.15 : 0.6),
        height: b.bottom - b.top + pad * 2,
        size: b.size,
        lines: b.lines.length,
        cell: b.cell,
        // 页码、公式编号、纯数字表格格子不送去翻译，原样保留
        translatable: letters >= 2,
      };
    });
  }

  /** 按条数和字数切批；返回块下标的数组。 */
  function batches(blocks, { items = BATCH_ITEMS, chars = BATCH_CHARS } = {}) {
    const out = [];
    let current = [];
    let size = 0;
    blocks.forEach((block, index) => {
      if (!block.translatable) return;
      const length = block.text.length;
      if (current.length && (current.length >= items || size + length > chars)) {
        out.push(current);
        current = [];
        size = 0;
      }
      current.push(index);
      size += length;
    });
    if (current.length) out.push(current);
    return out;
  }

  globalThis.AITrPdfLayout = { buildLines, buildBlocks, joinLines, batches, MAX_BLOCK_CHARS };
})();
