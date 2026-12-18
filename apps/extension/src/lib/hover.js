/**
 * 悬停单段翻译的纯逻辑（见 docs/extension/hover-translation.md）：判断「单独轻点了一下设定的按键」，
 * 以及从鼠标下的节点找出要翻译的那一段。界面与请求在 content/hover.js。
 * 与 lang.js 等一样不能使用 import / export。
 */
(() => {
  if (globalThis.AITrHover) return;

  /** 设置里可选的按键（KeyboardEvent.key 的值）；off 表示关闭。 */
  const KEYS = ['Alt', 'Control', 'Shift', 'off'];
  const DEFAULT_KEY = 'Alt';
  const FLAGS = { Alt: 'altKey', Control: 'ctrlKey', Shift: 'shiftKey', Meta: 'metaKey' };

  /** 按下的只有这一个修饰键（Alt + C、Ctrl + 点击都不算）。 */
  function only(event, key) {
    return Object.entries(FLAGS).every(([name, flag]) => Boolean(event[flag]) === (name === key));
  }

  /**
   * 轻点判断：按下设定的键、中间没有按别的键或点鼠标、松开时才算一次。
   * 在按下时就触发会误伤 Ctrl + C、Alt + Tab 这类组合键。按住不放时浏览器会重复发 keydown（repeat），不影响判断。
   */
  function createTap() {
    let armed = '';
    return {
      down(event, key) {
        if (event.key === key && event.repeat) return;
        armed = KEYS.includes(key) && key !== 'off' && event.key === key && only(event, key) ? key : '';
      },
      /** 返回 true 表示这次松开是一次轻点。 */
      up(event, key) {
        const hit = Boolean(armed) && armed === key && event.key === key;
        armed = '';
        return hit;
      },
      cancel() {
        armed = '';
      },
    };
  }

  /* ---------------------------------------------------------------- 找段落 */

  /** 与行文连在一起的元素：找段落时往上走过它们。inline-block 的按钮、标签自成一段。 */
  const INLINE = new Set([
    'a', 'abbr', 'b', 'bdi', 'bdo', 'big', 'br', 'cite', 'data', 'del', 'dfn', 'em', 'font', 'i', 'ins', 'kbd',
    'label', 'mark', 'q', 'rp', 'rt', 'ruby', 's', 'samp', 'small', 'span', 'strike', 'strong', 'sub', 'sup',
    'time', 'tt', 'u', 'var', 'wbr', 'img',
  ]);
  const INLINE_DISPLAY = /^(inline|contents|ruby|ruby-base|ruby-text)$/;
  /** 段落中间的行内级元素（包括 inline-block 的小标签）：收集同一段文字时不在这里断开。 */
  const LINE_DISPLAY = /^(inline|inline-block|inline-flex|inline-grid|inline-table|contents|ruby|ruby-base|ruby-text|none)$/;

  const display = (element) => element.ownerDocument?.defaultView?.getComputedStyle?.(element)?.display || '';

  function isInline(element) {
    const value = display(element);
    return value ? INLINE_DISPLAY.test(value) : INLINE.has(element.localName);
  }

  function isLineLevel(node) {
    if (node.nodeType !== 1) return node.nodeType === 3 || node.nodeType === 8;
    const value = display(node);
    return value ? LINE_DISPLAY.test(value) : INLINE.has(node.localName);
  }

  /** 从节点往上走过行内元素，到最近的块级容器（段落、列表项、标题、单元格、按钮……）。 */
  function blockOf(node) {
    let box = node?.nodeType === 1 ? node : node?.parentElement;
    while (box && isInline(box) && box.parentElement) box = box.parentElement;
    return box || null;
  }

  /**
   * 鼠标所在的一段：块级容器里包含 node 的那一串连续行内内容。
   * 段落本身（<p>、标题）就是全部子节点；列表项带嵌套列表、帖子里文字和 <div> 混排时，只取鼠标所在的那一串，
   * 碰到块级子元素就断开。返回 { block, nodes, whole }，whole 表示取的是容器的全部子节点；找不到返回 null。
   * skip(node) 为真的子节点（扩展插进去的译文）不算进来，也不会断开这一串。
   */
  function paragraphAt(node, skip = () => false) {
    const block = blockOf(node);
    if (!block) return null;
    const children = [...block.childNodes];
    let child = node;
    while (child && child.parentNode !== block) child = child.parentNode;
    if (!child) return { block, nodes: children.filter((item) => !skip(item)), whole: true };
    let start = children.indexOf(child);
    let end = start;
    const joins = (item) => skip(item) || isLineLevel(item);
    if (child.nodeType === 1 && !joins(child)) return null; // 鼠标在块级子元素里却没走进去，说明找错了
    while (start > 0 && joins(children[start - 1])) start--;
    while (end < children.length - 1 && joins(children[end + 1])) end++;
    const nodes = children.slice(start, end + 1).filter((item) => !skip(item));
    return { block, nodes, whole: start === 0 && end === children.length - 1 };
  }

  /** 收拢空白：每行内的连续空白合成一个空格，去掉首尾空行。<br> 等换行由调用方按 \n 传进来。 */
  function tidy(text) {
    return String(text || '')
      .split('\n')
      .map((line) => line.replace(/[^\S\n]+/g, ' ').trim())
      .filter((line, i, lines) => line || (i > 0 && lines[i - 1]))
      .join('\n')
      .trim();
  }

  globalThis.AITrHover = { KEYS, DEFAULT_KEY, createTap, blockOf, paragraphAt, tidy };
})();
