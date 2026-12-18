/**
 * 悬停单段翻译：鼠标停在网页的某一段上，轻点一下设定的按键（默认 Alt / Option），
 * 译文插在这一段下面；在同一段（或它的译文）上再点一下就收起。见 docs/extension/hover-translation.md。
 *
 * - 只翻鼠标所在的那一段，不扫描整页；原文不动，译文放在扩展自己的元素里（封闭 shadow root），
 *   整站翻译、区域翻译看不到它，也不会再翻一遍。
 * - 平台用设置里的翻译平台，请求经 service worker 代发（surface 'page'，与区域翻译同一类）；
 *   整段送去翻译，可以逐段命中本机缓存，同一页面里同样的文字只请求一次。
 * - 已经是目标语言的段落不翻译；代码、输入框、明确标了不翻译的区域不翻译。
 *
 * 独立于 content.js / elements.js / site.js：自己的事件和元素，互不引用。
 */
(() => {
  const t = (...args) => AITrI18n.t(...args);
  if (window.__aiTranslationHoverLoaded) return;
  window.__aiTranslationHoverLoaded = true;

  const H = globalThis.AITrHover;
  const S = globalThis.AITrSettings;
  const Requests = globalThis.AITrRequests;
  const Lang = globalThis.AITrLang;
  if (!H || !S || !Requests || !Lang) return;
  const { signal: lifeSignal, onRetire } = globalThis.AITrLifecycle;

  const TAG = 'huaci-hover';
  const MAX_TEXT = 4000;      // 一段超过这么长多半是整块容器，不当成一段
  const CACHE_LIMIT = 200;    // 同一页面里记住多少段译文
  const NOTE_MS = 2600;       // 提示（已是目标语言、太长……）显示多久
  const LETTER = /\p{L}/u;
  const CHINESE = new Set(['zh-Hans', 'zh-Hant']);

  /** 文字在这些元素里面时不翻译：代码、输入框、可编辑区域、明确标了不翻译的区域。 */
  const SKIP = [
    'script', 'style', 'noscript', 'template', 'textarea', 'input', 'select', 'option',
    'code', 'pre', 'kbd', 'samp', 'svg', 'math', 'canvas', 'iframe',
    '[translate="no"]', '.notranslate', '[contenteditable=""]', '[contenteditable="true"]',
  ].join(',');

  let hoverKey = H.DEFAULT_KEY;
  const tap = H.createTap();
  let pointer = null;
  /** 段落的块级容器 -> 这个容器里插着的译文（一个容器里可以有几段，如列表项文字和嵌套列表之间） */
  const entries = new WeakMap();
  /** 译文元素 -> 它的记录，鼠标停在译文上轻点时用来收起 */
  const byHost = new WeakMap();
  const cache = new Map();
  /** 页面上所有的译文记录（包括插在网页组件 shadow root 里的），扩展停用时一并移除 */
  const live = new Set();

  function send(message) {
    try {
      const promise = chrome.runtime.sendMessage(message);
      if (promise && typeof promise.catch === 'function') promise.catch(() => {});
    } catch {
      /* 扩展刚更新时上下文会失效，忽略即可 */
    }
  }

  /* -------------------------------------------------------------- 找段落 */

  const isOurs = (node) => node?.nodeType === 1 && node.localName === TAG;

  /** 鼠标下最深的元素：走进网页组件的开放 shadow root；落在扩展自己的译文上时返回译文元素。 */
  function elementAt(x, y) {
    let element = document.elementFromPoint(x, y);
    while (element?.shadowRoot) {
      const inner = element.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === element) break;
      element = inner;
    }
    return element;
  }

  /**
   * 鼠标下的文字节点（只在普通文档里能取到）。浏览器会把光标吸到最近的文字上，
   * 所以还要确认鼠标确实压在这段文字的某一行上；指着空白处时返回 null。
   */
  function textAt(x, y, element) {
    let node = null;
    try {
      if (document.caretPositionFromPoint) node = document.caretPositionFromPoint(x, y)?.offsetNode;
      else node = document.caretRangeFromPoint?.(x, y)?.startContainer;
    } catch {
      node = null;
    }
    if (!node || node.nodeType !== Node.TEXT_NODE || !element.contains(node)) return null;
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const rect of range.getClientRects()) {
      if (x >= rect.left - 2 && x <= rect.right + 2 && y >= rect.top - 2 && y <= rect.bottom + 2) return node;
    }
    return null;
  }

  /** 一串节点的文字：<br> 换行，元素用 innerText（不含隐藏的文字），文字节点收拢空白。 */
  function textOf(paragraph) {
    if (paragraph.whole) return H.tidy(paragraph.block.innerText);
    let text = '';
    for (const node of paragraph.nodes) {
      if (node.nodeType === Node.TEXT_NODE) text += node.nodeValue.replace(/\s+/g, ' ');
      else if (node.localName === 'br') text += '\n';
      else if (node.nodeType === Node.ELEMENT_NODE) text += node.innerText || '';
    }
    return H.tidy(text);
  }

  /** 已经是目标语言：中文目标按汉字比例判断（含假名的是日文），其他语言交给浏览器的语种识别。 */
  async function alreadyTarget(text, target) {
    if (CHINESE.has(target)) return Lang.analyze(text).isChinese;
    if (text.length < 24) return false;
    try {
      const result = await chrome.i18n.detectLanguage(text);
      const top = result?.languages?.[0];
      return Boolean(result?.isReliable && top?.language && AITrLanguages.match(top.language) === target);
    } catch {
      return false;
    }
  }

  /* ---------------------------------------------------------------- 界面 */

  /**
   * 译文元素：普通的块级元素，字体、字号、颜色跟随所在段落，看起来像网页自己的一段；
   * 样式写在封闭 shadow root 的 :host 里并加 !important，网页的样式盖不过，网页脚本也读不到里面的文字。
   */
  const STYLE = `
    :host {
      display: block !important; position: static !important; float: none !important;
      margin: 0.35em 0 0 !important; padding: 0 !important; border: 0 !important;
      width: auto !important; max-width: 100% !important; min-width: 0 !important;
      flex: 1 1 100% !important; grid-column: 1 / -1 !important;
      visibility: visible !important; opacity: 1 !important;
      text-indent: 0 !important; text-transform: none !important;
    }
    .tr {
      white-space: pre-line; overflow-wrap: anywhere;
      border-inline-start: 2px solid rgba(79, 70, 229, 0.45);
      padding-inline-start: 0.6em;
    }
    .busy { opacity: 0.55; animation: pulse 0.9s ease-in-out infinite alternate }
    .note { opacity: 0.65; font-size: 0.88em }
    .error { color: #dc2626; font-size: 0.88em }
    .error button {
      font: inherit; font-size: 1em; margin-inline-start: 0.6em; padding: 0 0.5em;
      border: 1px solid currentColor; border-radius: 6px; background: transparent; color: inherit; cursor: pointer;
    }
    @keyframes pulse { from { opacity: 0.35 } to { opacity: 0.7 } }
    @media (prefers-reduced-motion: reduce) { .busy { animation: none } }
  `;

  function createHost(target) {
    const host = document.createElement(TAG);
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = STYLE;
    const box = document.createElement('div');
    box.className = 'tr';
    box.lang = target;
    box.dir = AITrLanguages.LANGUAGES[target]?.dir || 'auto';
    root.append(style, box);
    return { host, box };
  }

  function button(label, onClick) {
    const el = document.createElement('button');
    el.type = 'button';
    el.textContent = label;
    el.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      onClick();
    });
    return el;
  }

  /** 段落是完整的块：译文放在块里面最后（列表项、单元格、标题里照样排版）；只取了一串时紧跟在这一串后面。 */
  function place(entry) {
    const { paragraph, host } = entry;
    const last = paragraph.nodes.at(-1);
    if (!paragraph.whole && last?.isConnected) last.after(host);
    else paragraph.block.appendChild(host);
  }

  function render(entry, kind, text, actions = []) {
    entry.box.className = `tr ${kind}`;
    const label = document.createElement('span');
    label.textContent = text;
    entry.box.replaceChildren(label, ...actions);
  }

  function remove(entry) {
    entry.controller?.abort();
    clearTimeout(entry.timer);
    entry.host.remove();
    live.delete(entry);
    const list = entries.get(entry.paragraph.block);
    if (list) {
      const index = list.indexOf(entry);
      if (index >= 0) list.splice(index, 1);
    }
  }

  /** 一句提示，过一会儿自己收起。 */
  function note(entry, text) {
    render(entry, 'note', text);
    entry.timer = setTimeout(() => remove(entry), NOTE_MS);
  }

  function remember(key, value) {
    if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value);
    cache.set(key, value);
  }

  /* ---------------------------------------------------------------- 翻译 */

  async function translate(entry) {
    const settings = await S.loadSettings();
    if (!entry.host.isConnected) return;
    const target = settings.target;
    entry.box.lang = target;
    entry.box.dir = AITrLanguages.LANGUAGES[target]?.dir || 'auto';
    const key = `${settings.provider}\n${target}\n${entry.text}`;
    if (cache.has(key)) {
      render(entry, '', cache.get(key));
      return;
    }
    if (await alreadyTarget(entry.text, target)) {
      if (entry.host.isConnected) note(entry, t("这一段已经是$1。", [AITrLanguages.label(target)]));
      return;
    }
    render(entry, 'busy', t("正在翻译…"));
    entry.controller = new AbortController();
    try {
      const reply = await Requests.translateBatch({
        type: 'translate-batch', texts: [entry.text], whole: [true], targetId: target, providerId: settings.provider, surface: 'page',
      }, { signal: entry.controller.signal, settings });
      if (!entry.host.isConnected) return;
      if (!reply?.ok) throw Object.assign(new Error(reply?.error || t("翻译失败")), { action: reply?.action || null });
      if (reply.refused?.length) {
        note(entry, t("翻译平台拒绝处理这一段内容（内容审查）。"));
        return;
      }
      const out = String(reply.texts?.[0] || '').trim();
      if (!out) throw new Error(t("翻译失败"));
      remember(key, out);
      render(entry, '', out);
    } catch (error) {
      if (error?.name === 'AbortError' || !entry.host.isConnected) return;
      const actions = [button(t("重试"), () => translate(entry))];
      if (error?.action === 'open-options') {
        actions.push(button(t("打开设置"), () => send({ type: S.isLocal(settings.provider) ? 'open-local-download' : 'open-options' })));
      }
      render(entry, 'error', String(error?.message || error || t("翻译失败")), actions);
    } finally {
      entry.controller = null;
    }
  }

  /** 鼠标位置上的一次轻点：落在译文上就收起它；落在已经翻过的那一段上也收起；否则翻译这一段。返回是否处理了。 */
  function activate(x, y) {
    const element = elementAt(x, y);
    if (!element) return false;
    if (isOurs(element)) {
      const entry = byHost.get(element);
      if (entry) remove(entry);
      return Boolean(entry);
    }
    if (element.closest(SKIP) || element.isContentEditable) return false;
    // 压在文字上就从那个文字节点找；拿不到（网页组件的 shadow root 里、指着空白）时用元素本身，
    // 这时只接受不大的一段，免得指着页面空白处把整块容器当成一段
    const node = textAt(x, y, element);
    const paragraph = H.paragraphAt(node || element, isOurs);
    if (!paragraph?.nodes.length || paragraph.block === document.documentElement || paragraph.block === document.body) return false;
    if (paragraph.block.closest(SKIP) || paragraph.block.isContentEditable) return false;
    if (!node && textOf(paragraph).length > MAX_TEXT) return false;

    const list = (entries.get(paragraph.block) || []).filter((item) => item.host.isConnected);
    entries.set(paragraph.block, list);
    const existing = list.find((item) => item.paragraph.nodes.some((node) => paragraph.nodes.includes(node)));
    if (existing) {
      remove(existing);
      return true;
    }

    const text = textOf(paragraph);
    if (!text || !LETTER.test(text)) return false;
    // 先按浏览器语言给个 lang，翻译时换成设置里的目标语言
    const { host, box } = createHost(AITrLanguages.browserTarget());
    const entry = { paragraph, host, box, text, controller: null, timer: 0 };
    byHost.set(host, entry);
    live.add(entry);
    list.push(entry);
    place(entry);
    if (text.length > MAX_TEXT) {
      note(entry, t("这一块文字太长，请选中要翻译的部分再翻译。"));
      return true;
    }
    translate(entry);
    return true;
  }

  /* ---------------------------------------------------------------- 接线 */

  const options = { capture: true, signal: lifeSignal };
  window.addEventListener('mousemove', (event) => {
    pointer = { x: event.clientX, y: event.clientY };
  }, { ...options, passive: true });
  window.addEventListener('keydown', (event) => {
    tap.down(event, hoverKey);
  }, options);
  window.addEventListener('keyup', (event) => {
    if (!tap.up(event, hoverKey) || !pointer) return;
    // 正在输入框里打字时，单独按一下 Shift 很常见，不当成翻译
    if (hoverKey === 'Shift' && (event.target?.isContentEditable || /^(input|textarea|select)$/.test(event.target?.localName || ''))) return;
    // 处理了就拦下这次松开：Windows 上单独松开 Alt 会把焦点移到浏览器菜单（Firefox 会显示菜单栏）
    if (activate(pointer.x, pointer.y)) event.preventDefault();
  }, options);
  for (const type of ['mousedown', 'wheel']) window.addEventListener(type, () => tap.cancel(), { ...options, passive: true });
  window.addEventListener('blur', () => tap.cancel(), options);

  S.loadSettings().then((settings) => {
    hoverKey = settings.hoverKey;
  }).catch(() => {});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (lifeSignal.aborted || area !== 'local' || !changes.settings) return;
    hoverKey = S.normalize(changes.settings.newValue).hoverKey;
  });

  onRetire(() => {
    tap.cancel();
    for (const entry of [...live]) remove(entry);
  });
})();
