/**
 * 整份 PDF 翻译页。
 *
 *   来源：内置 PDF 阅读器里右键「翻译整个 PDF」打开本页（?tab=标签页），
 *         字节向那个标签页的 src/content/pdf.js 要；也可以直接选择或拖入文件。
 *   解析：pdf.js（src/vendor/pdfjs）在本机渲染页面、提取带坐标的文字；
 *         src/lib/pdf-layout.js 把文字片段拼成段落块。
 *   翻译：按页、按批调用当前平台（含点数翻译），译文盖回原位，可与原文并排对照。
 *   下载：用浏览器打印成 PDF（译文是矢量文字，可选中、可搜索）。
 *   记录：打开的文件连同译文存进本机的翻译记录（lib/pdf-library.js），左侧列表可以再打开、删除；
 *         同一个文件（pdf.js 指纹相同）再拖进来时接着用存下的译文，不重新翻译。地址里的 ?id= 打开那一条。
 *         无痕窗口里打开的不记。
 *
 * 和翻译面板一样直接在本页调接口，不经过 service worker。
 * 只有提取出的文字会发给翻译平台；文件本身不上传。
 */
(async () => {
  await AITrI18n.ready;
  const t = (...args) => AITrI18n.t(...args);
  const S = globalThis.AITrSettings;
  const P = globalThis.AITrProviders;
  const Layout = globalThis.AITrPdfLayout;

  const VENDOR = chrome.runtime.getURL('src/vendor/pdfjs/');
  const PORT_NAME = 'ai-pdf-source';
  /** 渲染倍率：屏幕看得清，打印也不糊；再按总像素封顶，免得大幅面页面吃光内存。 */
  const RENDER_SCALE = 2;
  const MAX_PIXELS = 5_000_000;
  /** 同时翻译几页。 */
  const CONCURRENCY = 2;
  /** 译文放不下时最多缩到原字号的多少。 */
  const MIN_FONT_RATIO = 0.45;

  const $ = (id) => document.getElementById(id);
  const el = {
    name: $('name'), status: $('status'), progressWrap: $('progressWrap'), progress: $('progress'),
    target: $('target'), provider: $('provider'), run: $('run'), download: $('download'), settings: $('settings'),
    error: $('error'), errorText: $('errorText'),
    empty: $('empty'), drop: $('drop'), file: $('file'), emptyNote: $('emptyNote'),
    pages: $('pages'), pageSize: $('pageSize'),
    bar: $('bar'), schemeButton: $('schemeButton'), list: $('list'), listEmpty: $('listEmpty'), total: $('total'),
  };
  const Library = globalThis.AITrPdfLibrary;
  /** 撤销删除的那一行留多久。 */
  const UNDO_MS = 6000;
  const label = (id) => AITrLanguages.label(id);
  const baseTitle = document.title;

  let pdfjs = null;
  let doc = null;
  let fileName = '';
  let pages = [];
  let settings = S.normalize(null);
  let target = settings.target;
  let mode = 'compare';
  let runController = null;
  let started = false;
  let renderChain = Promise.resolve();
  let observer = null;
  let loadToken = 0;
  let loadingTask = null;
  /** 当前文件对应的翻译记录（无痕窗口里为 null），以及记录里存下的译文和翻好的页。 */
  let entry = null;
  let savedOuts = {};
  let savedDone = new Set();
  let persistTimer = 0;

  /* ---------------------------------------------------------------- 状态 */

  function setStatus(text) {
    el.status.textContent = text || '';
  }

  function setProgress(ratio) {
    el.progressWrap.hidden = ratio == null;
    if (ratio != null) el.progress.style.width = `${Math.round(Math.max(0, Math.min(1, ratio)) * 100)}%`;
  }

  function showError(message, action) {
    el.error.hidden = false;
    el.errorText.textContent = message || t("翻译失败");
    el.error.querySelectorAll('button').forEach((node) => node.remove());
    if (action === 'open-options') {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn ghost small';
      button.textContent = t("打开设置");
      button.addEventListener('click', () => chrome.runtime.openOptionsPage());
      el.error.appendChild(button);
    }
  }

  function hideError() {
    el.error.hidden = true;
  }

  const doneCount = () => pages.filter((page) => page.status === 'done').length;

  function renderProgress() {
    if (!doc) return;
    const done = doneCount();
    if (runController) {
      setStatus(t("正在翻译：$1/$2 页", [done, pages.length]));
      setProgress(done / pages.length);
    } else if (done === pages.length) {
      setStatus(t("已翻译全部 $1 页 · $2", [pages.length, label(target)]));
      setProgress(null);
    } else if (started) {
      setStatus(t("已停止：$1/$2 页已翻译", [done, pages.length]));
      setProgress(done / pages.length);
    } else {
      setStatus(t("共 $1 页", [pages.length]));
      setProgress(null);
    }
  }

  function renderButtons() {
    const busy = Boolean(runController);
    el.run.disabled = !doc || (!busy && doneCount() === pages.length); // 全部翻完就没什么可开始的
    el.run.textContent = busy ? t("停止") : started && doneCount() < pages.length ? t("继续翻译") : t("开始翻译");
    el.download.disabled = !doc;
  }

  /* ---------------------------------------------------------------- 读取 */

  function decodeBase64(data) {
    const binary = atob(data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  /** 向打开这份 PDF 的标签页要字节（同源取，带着站点 Cookie）。 */
  function fromTab(tabId) {
    return new Promise((resolve, reject) => {
      let port;
      try {
        port = chrome.tabs.connect(tabId, { name: PORT_NAME, frameId: 0 });
      } catch (err) {
        reject(err);
        return;
      }
      const parts = [];
      let meta = null;
      let received = 0;
      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        try { port.disconnect(); } catch { /* 已断开 */ }
        fn(value);
      };
      port.onMessage.addListener((message) => {
        if (message?.type === 'meta') {
          meta = message;
        } else if (message?.type === 'chunk') {
          const bytes = decodeBase64(message.data);
          parts.push(bytes);
          received += bytes.length;
          if (meta?.size) setStatus(t("正在读取 PDF… $1%", [Math.round((received / meta.size) * 100)]));
        } else if (message?.type === 'done') {
          const bytes = new Uint8Array(received);
          let at = 0;
          for (const part of parts) { bytes.set(part, at); at += part.length; }
          finish(resolve, { bytes, name: meta?.name || '', url: meta?.url || '' });
        } else if (message?.type === 'error') {
          const err = new Error(message.message || message.code);
          Object.assign(err, { code: message.code, url: message.url, fileName: message.name, size: message.size });
          finish(reject, err);
        }
      });
      port.onDisconnect.addListener(() => {
        void chrome.runtime.lastError; // 标签页已关闭或没有内容脚本
        finish(reject, Object.assign(new Error('disconnected'), { code: 'disconnected' }));
      });
      port.postMessage({ type: 'get' });
    });
  }

  /** 内容脚本取不到时（file:// 等）由本页自己再试一次。 */
  async function fromUrl(url) {
    if (url.startsWith('file:')) {
      // fetch 不支持 file:，扩展页面在用户允许「访问文件网址」后可以用 XHR 读取
      return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('GET', url);
        xhr.responseType = 'arraybuffer';
        xhr.onload = () => (xhr.response?.byteLength ? resolve(new Uint8Array(xhr.response)) : reject(new Error('empty')));
        xhr.onerror = () => reject(new Error('file'));
        xhr.send();
      });
    }
    const response = await fetch(url, { credentials: 'include' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  }

  function nameFromUrl(url) {
    try {
      return decodeURIComponent(new URL(url).pathname.split('/').pop() || '') || 'document.pdf';
    } catch {
      return 'document.pdf';
    }
  }

  function showEmpty(note) {
    el.empty.hidden = false;
    el.emptyNote.textContent = note || t("文件只在本机解析，只有提取出的文字会发给你选择的翻译平台。");
  }

  /* ---------------------------------------------------------------- 解析 */

  async function loadPdfjs() {
    if (pdfjs) return pdfjs;
    pdfjs = await import(`${VENDOR}pdf.mjs`);
    // worker 入口先载入 compat.js，再载入原样的 pdf.worker.mjs。
    pdfjs.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('src/pdf/worker.mjs');
    return pdfjs;
  }

  function reset() {
    flushPersist();
    entry = null;
    savedOuts = {};
    savedDone = new Set();
    runController?.abort();
    runController = null;
    started = false;
    observer?.disconnect();
    for (const page of pages) if (page.image) URL.revokeObjectURL(page.image);
    pages = [];
    el.pages.replaceChildren();
    renderChain = Promise.resolve();
    doc = null;
    // 文档对象没有 destroy，要销毁载入它的任务（释放 worker 和内存）
    const task = loadingTask;
    loadingTask = null;
    task?.destroy().catch(() => {});
  }

  /**
   * 打开一份 PDF。entryId：从翻译记录打开；srcUrl：原网址（记下来，列表里不显示）；record：false 时不记（无痕窗口）。
   */
  async function open(bytes, name, { entryId = '', srcUrl = '', record = true } = {}) {
    const token = ++loadToken;
    reset();
    // pdf.js 会把字节交给 worker（原数组随之失效），先复制一份留给翻译记录
    const blob = record ? new Blob([bytes], { type: 'application/pdf' }) : null;
    hideError();
    el.empty.hidden = true;
    fileName = name || 'document.pdf';
    el.name.textContent = fileName;
    document.title = `${fileName} · ${t("翻译 PDF")}`;
    setStatus(t("正在解析 PDF…"));
    renderButtons();
    let loaded;
    try {
      const lib = await loadPdfjs();
      const task = lib.getDocument({
        data: bytes,
        cMapUrl: `${VENDOR}cmaps/`,
        cMapPacked: true,
        standardFontDataUrl: `${VENDOR}standard_fonts/`,
        useWasm: false,
        isEvalSupported: false,
        enableXfa: false,
      });
      loadingTask = task;
      loaded = await task.promise;
    } catch (err) {
      if (token !== loadToken) return;
      setStatus('');
      showEmpty();
      showError(err?.name === 'PasswordException'
        ? t("这个 PDF 有密码保护，暂不支持翻译。")
        : t("无法打开这个文件：$1", [String(err?.message || err)]));
      return;
    }
    if (token !== loadToken) return; // 后来的文件已经接手，载入任务由 reset 销毁
    doc = loaded;
    if (record) await attachEntry({ entryId, blob, name: fileName, srcUrl, token });
    if (token !== loadToken) return;

    for (let num = 1; num <= doc.numPages; num++) {
      const proxy = await doc.getPage(num);
      if (token !== loadToken) return;
      const viewport = proxy.getViewport({ scale: 1 });
      pages.push(createPage(num, viewport.width, viewport.height));
    }
    observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) queueRender(pages[Number(entry.target.dataset.index)]);
      }
    }, { rootMargin: '1200px 0px' });
    for (const page of pages) observer.observe(page.row);
    renderProgress();
    renderButtons();
    runAll();
  }

  function createPage(num, width, height) {
    const row = document.createElement('div');
    row.className = 'row';
    row.dataset.index = String(num - 1);
    row.style.setProperty('--ratio', `${width} / ${height}`);
    const sheet = (kind, tag) => {
      const node = document.createElement('div');
      node.className = `sheet ${kind}`;
      const img = document.createElement('img');
      img.alt = '';
      img.decoding = 'async';
      const badge = document.createElement('span');
      badge.className = 'tag';
      badge.textContent = `${tag} · ${num}`;
      node.append(img);
      if (kind === 'translated') {
        const overlay = document.createElement('div');
        overlay.className = 'overlay';
        node.append(overlay);
      }
      node.append(badge);
      return node;
    };
    const original = sheet('original', t("原文"));
    const translated = sheet('translated', t("译文"));
    row.append(original, translated);
    el.pages.append(row);
    return {
      num, width, height, row, original, translated,
      overlay: translated.querySelector('.overlay'),
      blocks: null, status: 'pending', image: null, rendering: null, fitted: true,
    };
  }

  /** 提取文字并拼成段落块。坐标换算到「左上角为原点」的页面像素（缩放 1）。 */
  async function ensureBlocks(page) {
    if (page.blocks) return page.blocks;
    page.blocksTask ||= (async () => {
      const proxy = await doc.getPage(page.num);
      const viewport = proxy.getViewport({ scale: 1 });
      const content = await proxy.getTextContent();
      const items = content.items.map((item) => {
        if (typeof item.str !== 'string') return null; // 标记内容，不是文字
        const tx = pdfjs.Util.transform(viewport.transform, item.transform);
        return {
          str: item.str,
          x: tx[4],
          y: tx[5],
          w: item.width,
          size: Math.hypot(tx[2], tx[3]),
          hasEOL: item.hasEOL,
          font: item.fontName,
          // 竖排、旋转的文字不翻译，原样保留
          rotated: tx[0] <= 0 || Math.abs(tx[1]) > Math.abs(tx[0]) * 0.05,
        };
      });
      page.blocks = Layout.buildBlocks(items);
      restoreBlocks(page);
      return page.blocks;
    })();
    return page.blocksTask;
  }

  /* ---------------------------------------------------------------- 渲染 */

  function queueRender(page) {
    if (!page || page.image || page.rendering) return page?.rendering;
    page.rendering = renderChain = renderChain.then(() => renderPage(page)).catch(() => {
      page.rendering = null; // 下次进入视野再试
    });
    return page.rendering;
  }

  async function renderPage(page) {
    if (!doc || page.image) return;
    const proxy = await doc.getPage(page.num);
    const scale = Math.min(RENDER_SCALE, Math.sqrt(MAX_PIXELS / (page.width * page.height)));
    const viewport = proxy.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    await proxy.render({ canvasContext: context, canvas, viewport }).promise;
    const blocks = await ensureBlocks(page);
    sampleColors(blocks, context, scale, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
    canvas.width = 0;
    canvas.height = 0;
    if (!blob || !doc) return;
    page.image = URL.createObjectURL(blob);
    for (const img of page.row.querySelectorAll('img')) img.src = page.image;
    paint(page);
  }

  /**
   * 给每个译文块取底色和字色：底色取块内出现最多的颜色（文字笔画只占少数像素，
   * 也不会被贴边的表格线带偏），字色取与底色差别最大的像素；
   * 差别太小（浅色字、图片上的字）就按底色亮度选黑或白。
   */
  function sampleColors(blocks, context, scale, width, height) {
    for (const block of blocks) {
      if (!block.translatable) continue;
      const x0 = Math.max(0, Math.floor(block.left * scale));
      const y0 = Math.max(0, Math.floor(block.top * scale));
      const x1 = Math.min(width, Math.ceil((block.left + block.width) * scale));
      const y1 = Math.min(height, Math.ceil((block.top + block.height) * scale));
      const w = x1 - x0;
      const h = y1 - y0;
      if (w < 2 || h < 2) continue;
      const data = context.getImageData(x0, y0, w, h).data;
      const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 2500)));
      const counts = new Map();
      const samples = [];
      for (let y = 0; y < h; y += step) {
        for (let x = 0; x < w; x += step) {
          const i = (y * w + x) * 4;
          const p = [data[i], data[i + 1], data[i + 2]];
          samples.push(p);
          // 按 16 级量化后计数，抗锯齿的过渡色不会分散众数
          const key = (p[0] >> 4) << 8 | (p[1] >> 4) << 4 | (p[2] >> 4);
          const entry = counts.get(key);
          if (entry) { entry.n++; entry.sum[0] += p[0]; entry.sum[1] += p[1]; entry.sum[2] += p[2]; }
          else counts.set(key, { n: 1, sum: [...p] });
        }
      }
      let top = null;
      for (const entry of counts.values()) if (!top || entry.n > top.n) top = entry;
      const bg = top.sum.map((v) => Math.round(v / top.n));
      let fg = null;
      let best = 0;
      for (const p of samples) {
        const d = Math.abs(p[0] - bg[0]) + Math.abs(p[1] - bg[1]) + Math.abs(p[2] - bg[2]);
        if (d > best) { best = d; fg = p; }
      }
      const light = 0.299 * bg[0] + 0.587 * bg[1] + 0.114 * bg[2] > 140;
      if (!fg || best < 120) fg = light ? [17, 17, 17] : [250, 250, 250];
      block.bg = `rgb(${bg.join(',')})`;
      block.fg = `rgb(${fg.join(',')})`;
    }
  }

  /** 把译文块盖到译文页上；这一页正在翻译时，还没回来的段落先放扫光占位。 */
  function paint(page) {
    if (!page.blocks) return;
    const dir = AITrLanguages.LANGUAGES[target]?.dir || 'ltr';
    const pct = (value, total) => `${(value / total) * 100}%`;
    const waiting = page.status === 'busy';
    const shown = page.blocks.filter((block) => block.translated || (waiting && block.translatable));
    page.overlay.replaceChildren(...shown.map((block, index) => {
      const node = document.createElement('div');
      node.className = block.translated ? 'blk' : 'blk wait';
      node.style.left = pct(block.left, page.width);
      node.style.top = pct(block.top, page.height);
      node.style.width = pct(block.width, page.width);
      node.style.height = pct(block.height, page.height);
      node.style.backgroundColor = block.bg || '#fff';
      if (!block.translated) {
        // 相邻占位错开起步，扫光像波浪一样往下走
        node.style.animationDelay = `${(index % 10) * 0.09}s`;
        return node;
      }
      node.style.color = block.fg || '#111';
      node.dataset.size = String((block.size / page.width) * 100);
      node.style.fontSize = `${node.dataset.size}cqw`;
      node.dir = dir;
      node.lang = target;
      // 每个译文块是一个可以点词换说法的单元（lib/word-picker.js）
      block.unit = { node, text: block.text, out: block.translated, machine: block.machine || block.translated, block, page };
      picker.paint(block.unit);
      return node;
    }));
    page.fitted = false;
    fit(page);
  }

  /** 换了说法的块：从原字号重新缩放到放得下。 */
  function refit(node) {
    const base = Number(node.dataset.size);
    let size = base;
    node.style.fontSize = `${size}cqw`;
    while (node.scrollHeight > node.clientHeight + 1 && size > base * MIN_FONT_RATIO) {
      size *= 0.9;
      node.style.fontSize = `${size}cqw`;
    }
  }

  // 点译文里的词换说法，换过的记成用词偏好（lib/terms.js）
  const picker = AITrWordPicker.create({
    root: document,
    mount: document.body,
    units: () => pages.flatMap((page) => (page.blocks || []).map((block) => block.unit).filter((item) => item?.node.isConnected)),
    target: () => target,
    cacheKey: () => settings.provider,
    enabled: () => S.supportsAlternatives(settings.provider),
    request: (args) => P.alternatives({
      ...args, settings: S.normalize({ ...settings, target }), targetId: target, noteId: AITrI18n.locale(),
    }),
    remember: (entry) => AITrTerms.remember(entry),
    forget: (entry) => AITrTerms.forget(entry.id),
    onChange: (changed) => {
      changed.block.translated = changed.out;
      refit(changed.node);
      schedulePersist();
    },
  });

  /** 译文比原文长时逐步缩小字号，直到放进原文的位置。字号按页宽比例，缩放、打印都不用重算。 */
  function fit(page) {
    if (page.fitted || !page.translated.offsetWidth) return; // 当前视图看不到译文页，切过去时再排
    for (const node of page.overlay.children) {
      const base = Number(node.dataset.size);
      let size = base;
      while (node.scrollHeight > node.clientHeight + 1 && size > base * MIN_FONT_RATIO) {
        size *= 0.9;
        node.style.fontSize = `${size}cqw`;
      }
    }
    page.fitted = true;
  }

  /* ---------------------------------------------------------------- 翻译 */

  async function translatePage(page, signal, requestSettings) {
    page.status = 'busy';
    page.translated.classList.add('busy');
    try {
      const blocks = await ensureBlocks(page);
      paint(page); // 先铺上等待占位
      for (const group of Layout.batches(blocks)) {
        if (group.every((index) => blocks[index].translated)) continue; // 上次停下前已经翻好
        const texts = group.map((index) => blocks[index].text);
        const result = await P.translateBatch({ texts, settings: requestSettings, targetId: target, surface: 'pdf', signal });
        if (signal.aborted) return;
        if (!Array.isArray(result) || result.length !== texts.length) {
          throw new Error(t("翻译结果的段数不对，重试或换个模型试试"));
        }
        group.forEach((index, k) => {
          blocks[index].translated = String(result[k] ?? '').trim() || blocks[index].text;
          blocks[index].machine = blocks[index].translated;
        });
        paint(page);
        schedulePersist();
      }
      page.status = 'done';
      schedulePersist();
    } catch (err) {
      page.status = 'pending';
      throw err;
    } finally {
      page.translated.classList.remove('busy');
      paint(page); // 收掉剩下的占位
    }
  }

  async function runAll() {
    if (!doc || runController) return;
    const controller = new AbortController();
    runController = controller;
    started = true;
    hideError();
    renderButtons();
    renderProgress();
    const requestSettings = S.normalize({ ...settings, target });
    // 从当前看到的页开始往后翻，再回头翻前面的
    const first = pages.findIndex((page) => page.row.getBoundingClientRect().bottom > 80);
    const order = first > 0 ? [...pages.slice(first), ...pages.slice(0, first)] : [...pages];
    const queue = order.filter((page) => page.status !== 'done');
    let failure = null;
    const worker = async () => {
      while (queue.length && !controller.signal.aborted && !failure) {
        const page = queue.shift();
        try {
          await translatePage(page, controller.signal, requestSettings);
        } catch (err) {
          if (controller.signal.aborted || err?.name === 'AbortError') return;
          // 任何一页失败都整体停下：缺 Key、点数不足会每页都失败，不能一直重试。已翻好的页保留
          failure = err;
        }
        if (runController === controller) renderProgress();
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    if (runController !== controller) return;
    runController = null;
    if (failure) {
      showError(String(failure?.message || failure) || t("翻译失败"), failure?.action);
    } else if (!controller.signal.aborted && pages.every((page) => page.blocks && !page.blocks.some((b) => b.translatable))) {
      showError(t("这个 PDF 里没有可提取的文字（可能是扫描件），暂不支持翻译。"));
    }
    renderProgress();
    renderButtons();
  }

  function stop() {
    runController?.abort();
    runController = null;
    for (const page of pages) {
      if (page.status !== 'busy') continue;
      page.status = 'pending';
      page.translated.classList.remove('busy');
      paint(page);
    }
    renderProgress();
    renderButtons();
  }

  /** 换了目标语言或平台：清掉已有译文，重新翻译。 */
  function restart() {
    if (!doc) return;
    const wasStarted = started;
    stop();
    picker.reset();
    for (const page of pages) {
      page.status = 'pending';
      for (const block of page.blocks || []) {
        delete block.translated;
        delete block.machine;
        delete block.unit;
      }
      page.overlay.replaceChildren();
    }
    started = false;
    savedOuts = {};
    savedDone = new Set();
    schedulePersist();
    if (wasStarted) runAll();
    else { renderProgress(); renderButtons(); }
  }

  /* ---------------------------------------------------------------- 翻译记录 */

  /** 打开文件后找到（或新建）它的翻译记录：同一个文件接着用存下的译文和目标语言。 */
  async function attachEntry({ entryId, blob, name, srcUrl, token }) {
    const fingerprint = String(doc.fingerprints?.[0] || '');
    let found = null;
    try {
      found = entryId ? await Library.get(entryId) : await Library.findByFingerprint(fingerprint);
    } catch {
      found = null;
    }
    if (token !== loadToken) return;
    const now = Date.now();
    if (found) {
      entry = found;
      savedOuts = found.outs && typeof found.outs === 'object' ? found.outs : {};
      savedDone = new Set(Array.isArray(found.donePages) ? found.donePages : []);
      if (S.TARGETS[found.target] && found.target !== target) {
        target = found.target;
        await renderTargetOptions();
      }
      Library.update(found.id, { updatedAt: now, name: found.name || name }).catch(() => {});
    } else {
      entry = {
        id: crypto.randomUUID(), fingerprint, name, srcUrl: /^https?:/i.test(srcUrl) ? srcUrl : '', size: blob?.size || 0,
        pageCount: doc.numPages, done: 0, donePages: [], target, provider: settings.provider, createdAt: now, updatedAt: now, outs: {},
      };
      try {
        await Library.create(entry, blob);
      } catch {
        entry = null; // 存不下（空间不够等）：照常翻译，只是不留记录
      }
    }
    if (entry && token === loadToken) history.replaceState(null, '', `?id=${encodeURIComponent(entry.id)}`);
    renderList();
  }

  /** 页面的段落块拼好后，把记录里原文对得上的译文填回去。 */
  function restoreBlocks(page) {
    const saved = savedOuts[page.num - 1];
    if (!Array.isArray(saved)) return;
    page.blocks.forEach((block, i) => {
      const item = saved[i];
      if (!block.translatable || !Array.isArray(item) || item[0] !== block.text || !item[1]) return;
      block.translated = String(item[1]);
      block.machine = String(item[2] || item[1]);
    });
  }

  /** 现在的译文与进度：拼过段落的页按页面上的，没拼过的沿用记录里的。 */
  function snapshot() {
    const outs = { ...savedOuts };
    const done = new Set(savedDone);
    for (const page of pages) {
      const index = page.num - 1;
      if (page.blocks) {
        const list = page.blocks.map((block) => (block.translated ? [block.text, block.translated, block.machine || block.translated] : null));
        if (list.some(Boolean)) outs[index] = list;
        else delete outs[index];
      }
      if (page.status === 'done') done.add(index);
      else if (page.blocks) done.delete(index);
    }
    const donePages = [...done].sort((a, b) => a - b);
    return { outs, donePages, done: donePages.length, target, provider: settings.provider, updatedAt: Date.now() };
  }

  function flushPersist() {
    clearTimeout(persistTimer);
    persistTimer = 0;
    if (!entry || !doc) return;
    const id = entry.id;
    const patch = snapshot();
    Library.update(id, patch).then((ok) => { if (ok) renderList(); }).catch(() => {});
  }

  function schedulePersist() {
    if (!entry) return;
    clearTimeout(persistTimer);
    persistTimer = setTimeout(flushPersist, 800);
  }

  let undoTimer = 0;
  const when = (time) => new Date(time).toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

  async function renderList() {
    const items = await Library.list().catch(() => []);
    clearTimeout(undoTimer);
    el.listEmpty.hidden = items.length > 0;
    el.total.textContent = items.length ? t("$1 个", [items.length]) : '';
    el.list.replaceChildren(...items.map((item) => {
      const li = document.createElement('li');
      li.className = `item${item.id === entry?.id ? ' current' : ''}`;
      li.dataset.id = item.id;
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'item-open';
      if (item.id === entry?.id) open.setAttribute('aria-current', 'true');
      const title = document.createElement('span');
      title.className = 'item-title';
      title.dir = 'auto';
      title.textContent = item.name || 'document.pdf';
      const meta = document.createElement('span');
      meta.className = 'item-meta';
      const progress = item.done >= item.pageCount ? t("$1 页", [item.pageCount]) : t("已翻译 $1/$2 页", [item.done || 0, item.pageCount]);
      meta.textContent = [progress, AITrLanguages.LANGUAGES[item.target] ? label(item.target) : '', when(item.updatedAt)].filter(Boolean).join(' · ');
      open.append(title, meta);
      open.addEventListener('click', () => {
        if (item.id === entry?.id) return;
        history.pushState(null, '', `?id=${encodeURIComponent(item.id)}`);
        openEntry(item.id);
      });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'item-del';
      remove.textContent = '×';
      remove.title = t("删除");
      remove.setAttribute('aria-label', t("删除「$1」", [item.name || 'document.pdf']));
      remove.addEventListener('click', () => removeEntry(item, li));
      li.append(open, remove);
      return li;
    }));
  }

  /** 从翻译记录打开：文件也存在记录里，不用再去原网址取。 */
  async function openEntry(id) {
    hideError();
    let record = null;
    let blob = null;
    try {
      [record, blob] = await Promise.all([Library.get(id), Library.getFile(id)]);
    } catch {
      record = null;
    }
    if (!record || !blob) {
      reset();
      el.name.textContent = t("翻译 PDF");
      setStatus('');
      renderButtons();
      showEmpty();
      showError(t("找不到这份 PDF 的记录，可能已经删除。"));
      history.replaceState(null, '', location.pathname);
      renderList();
      return;
    }
    await open(new Uint8Array(await blob.arrayBuffer()), record.name, { entryId: id });
  }

  /** 删除后在原位置留一行「撤销」；删的是正在看的那份就收起页面，撤销时再打开。 */
  async function removeEntry(item, row) {
    const pos = [...el.list.children].indexOf(row);
    const wasCurrent = item.id === entry?.id;
    if (wasCurrent) flushPersist();
    let record = null;
    let blob = null;
    try {
      [record, blob] = await Promise.all([Library.get(item.id), Library.getFile(item.id)]);
      await Library.remove(item.id);
    } catch {
      return;
    }
    if (wasCurrent) {
      entry = null; // 先断开，reset 时不再写回
      loadToken++;
      reset();
      el.name.textContent = t("翻译 PDF");
      document.title = baseTitle;
      setStatus('');
      setProgress(null);
      renderButtons();
      showEmpty();
      history.replaceState(null, '', location.pathname);
    }
    await renderList();
    const undo = document.createElement('li');
    undo.className = 'item undo';
    const text = document.createElement('span');
    text.className = 'item-meta';
    text.textContent = t("已删除「$1」", [item.name || 'document.pdf']);
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'link';
    back.textContent = t("撤销");
    back.addEventListener('click', async () => {
      clearTimeout(undoTimer);
      if (record) await Library.restore(record, blob).catch(() => {});
      if (wasCurrent && record) {
        history.replaceState(null, '', `?id=${encodeURIComponent(record.id)}`);
        await openEntry(record.id);
      } else {
        renderList();
      }
    });
    undo.append(text, back);
    el.list.insertBefore(undo, el.list.children[pos] || null);
    el.listEmpty.hidden = true;
    undoTimer = setTimeout(renderList, UNDO_MS);
  }

  /* ---------------------------------------------------------------- 视图 */

  function setMode(next) {
    mode = next;
    document.body.classList.remove('mode-compare', 'mode-translated', 'mode-original');
    document.body.classList.add(`mode-${mode}`);
    for (const button of document.querySelectorAll('.seg button')) {
      button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
    }
    for (const page of pages) fit(page);
  }

  /* ---------------------------------------------------------------- 下载 */

  /**
   * 用打印另存为 PDF：译文是真正的文字（可选中、可搜索），中日韩等字体由系统提供，
   * 不需要把字体文件打包进扩展。导出的内容跟随当前视图（对照 / 译文 / 原文）。
   */
  async function download() {
    if (!doc) return;
    const missing = pages.length - doneCount();
    if (mode !== 'original' && missing > 0
      && !confirm(t("还有 $1 页没有翻译完，这些页会按原文导出。继续吗？", [missing]))) return;
    el.download.disabled = true;
    try {
      for (let i = 0; i < pages.length; i++) {
        setStatus(t("正在准备导出：$1/$2 页", [i + 1, pages.length]));
        setProgress((i + 1) / pages.length);
        await queueRender(pages[i]);
      }
      await Promise.all(pages.flatMap((page) => [...page.row.querySelectorAll('img')])
        .filter((img) => img.src).map((img) => img.decode().catch(() => {})));
      for (const page of pages) fit(page);
      const first = pages[0];
      const width = mode === 'compare' ? first.width * 2 : first.width;
      el.pageSize.textContent = `@page { size: ${width}pt ${first.height}pt; margin: 0; }`;
      const base = fileName.replace(/\.pdf$/i, '');
      const title = document.title;
      document.title = mode === 'original' ? base : `${base} (${label(target)})`;
      renderProgress();
      // 打印窗口用标题作默认文件名；关掉后再换回来
      window.addEventListener('afterprint', () => { document.title = title; }, { once: true });
      window.print();
    } finally {
      renderProgress();
      renderButtons();
    }
  }

  /* ---------------------------------------------------------------- 控件 */

  /** 本机翻译时只列已下载的目标语言（见 lib/local.js），末尾可以去下载更多。 */
  async function renderTargetOptions() {
    const list = await AITrLocal.limit(S.targetList(), { providerId: settings.provider, keep: target });
    el.target.replaceChildren(...list.map((item) => {
      const option = document.createElement('option');
      option.value = item.id;
      option.textContent = label(item.id);
      return option;
    }));
    AITrLocal.addMoreOption(el.target, settings.provider);
    el.target.value = target;
  }

  function renderProviderOptions() {
    el.provider.replaceChildren(...S.providerList(settings.provider).map((item) => {
      const option = document.createElement('option');
      option.value = item.id;
      option.textContent = item.label;
      return option;
    }));
    el.provider.value = settings.provider;
  }

  el.run.addEventListener('click', () => (runController ? stop() : runAll()));
  el.download.addEventListener('click', download);
  el.settings?.addEventListener('click', () => chrome.runtime.openOptionsPage());
  const schemeLabel = (scheme) => ({ system: t("外观：跟随系统"), light: t("外观：浅色"), dark: t("外观：深色") }[scheme]);
  const renderScheme = AITrLook.bindButton(el.schemeButton, schemeLabel);
  // 顶栏有多高：左侧列表贴在它下面（顶栏在窄屏会换行）
  AITrLook.observeBar(el.bar);
  // 关掉页面前把还没写进记录的译文写进去
  addEventListener('pagehide', flushPersist);
  addEventListener('popstate', () => {
    const id = new URLSearchParams(location.search).get('id') || '';
    if (id && id !== entry?.id) openEntry(id);
  });
  el.target.addEventListener('change', () => {
    if (AITrLocal.pickedMore(el.target, target)) return;
    target = el.target.value;
    restart();
  });
  el.provider.addEventListener('change', async () => {
    settings = await S.patchSettings({ provider: el.provider.value });
    renderTargetOptions();
    restart();
  });
  for (const button of document.querySelectorAll('.seg button')) {
    button.addEventListener('click', () => setMode(button.dataset.mode));
  }

  async function openFile(file) {
    if (!file) return;
    if (file.type && file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) {
      showError(t("请选择 PDF 文件。"));
      return;
    }
    el.file.value = ''; // 同一个文件再选一次也触发 change
    open(new Uint8Array(await file.arrayBuffer()), file.name);
  }
  el.file.addEventListener('change', () => openFile(el.file.files?.[0]));
  // 整页都能拖入：已经打开一份时也可以直接换
  window.addEventListener('dragover', (event) => {
    if (![...(event.dataTransfer?.types || [])].includes('Files')) return;
    event.preventDefault();
    el.drop.classList.add('over');
  });
  window.addEventListener('dragleave', (event) => {
    if (!event.relatedTarget) el.drop.classList.remove('over');
  });
  window.addEventListener('drop', (event) => {
    if (!event.dataTransfer?.files?.length) return;
    event.preventDefault();
    el.drop.classList.remove('over');
    openFile(event.dataTransfer.files[0]);
  });

  AITrI18n.onChange(() => {
    renderScheme();
    renderList();
    renderTargetOptions();
    renderProviderOptions();
    renderProgress();
    renderButtons();
  });

  /* -------------------------------------------------------------- 初始化 */

  settings = await S.loadSettings();
  target = settings.target;
  renderTargetOptions();
  renderProviderOptions();
  renderButtons();

  renderList();
  const params = new URLSearchParams(location.search);
  const entryParam = params.get('id') || '';
  if (/^[\w-]{8,64}$/.test(entryParam) && !params.has('tab')) {
    await openEntry(entryParam);
    return;
  }
  const tabId = params.has('tab') ? Number(params.get('tab')) : -1;
  // 从无痕窗口里的 PDF 打开：不留翻译记录
  let record = true;
  if (Number.isInteger(tabId) && tabId >= 0) {
    record = !(await chrome.tabs.get(tabId).then((tab) => tab.incognito, () => false));
  }
  let source = params.get('src') || '';
  let name = '';
  let bytes = null;
  let failure = null;
  if (Number.isInteger(tabId) && tabId >= 0) {
    setStatus(t("正在读取 PDF…"));
    try {
      const result = await fromTab(tabId);
      ({ bytes, name } = result);
      source = result.url || source;
    } catch (err) {
      failure = err;
      source = err.url || source;
      name = err.fileName || '';
    }
  }
  if (!bytes && source && failure?.code !== 'too_large') {
    try {
      bytes = await fromUrl(source);
    } catch {
      /* 留给下面的提示 */
    }
  }
  if (bytes) {
    // 记下来源，刷新本页时还能再读一次
    // 不记的时候（无痕）记下来源，刷新本页时还能再读一次；记了的由 open 换成 ?id=
    if (source) history.replaceState(null, '', `?${new URLSearchParams({ ...(tabId >= 0 ? { tab: tabId } : {}), src: source })}`);
    open(bytes, name || nameFromUrl(source), { srcUrl: source, record });
  } else {
    setStatus('');
    if (failure?.code === 'too_large') {
      showError(t("这个 PDF 太大（$1 MB），请拆分后再翻译。", [Math.round(failure.size / 1048576)]));
    } else if (source || tabId >= 0) {
      showError(t("读不到这个 PDF 的内容。可以先下载，再拖到这里翻译。"));
    }
    showEmpty();
  }
})();
