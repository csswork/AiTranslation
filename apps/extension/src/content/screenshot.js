/**
 * 截图翻译：右键「截图翻译」→ service worker 先截下当前可见区域，再把图交给这里。
 *
 * 截图定格铺满窗口，拖动框选区域（默认），也可以一键截取整个窗口。框选完不换窗口，
 * 就在屏幕上原地编辑：选区随时可以拖动、拖边角调整大小；选区旁边浮着工具栏，
 * 可以加矩形边框、圆圈、箭头、直线、画笔等矢量标注，点「翻译」才把选区里的文字识别、
 * 翻译并盖在原位（不点保持原样），「下载」把选区存成 PNG，「✓」复制到剪贴板并关闭。
 *
 * 只在点菜单时注入顶层框架（不常驻），依赖常驻内容脚本里的
 * tiles / regions / text-shapes / image-render / requests / settings / i18n，
 * 以及一起注入的 lib/annotations.js。截图、标注、导出都在本机完成；
 * 只有点「翻译」时才把选区送去识图，与右键翻译图片走同一条链路。
 *
 * 坐标：选区用窗口的 CSS 像素；标注、译文用整张截图的像素（标注不跟着选区走，
 * 选区挪开后只是被裁在外面，和截图工具的习惯一致）。
 */
(() => {
  if (globalThis.AITrScreenshot) return;
  const t = (...args) => AITrI18n.t(...args);
  const A = globalThis.AITrAnnotations;
  const Render = globalThis.AITrImageRender;
  const Tiles = globalThis.AITrTiles;
  const Shapes = globalThis.AITrTextShapes;
  const TextLines = globalThis.AITrTextLines;
  const Regions = globalThis.AITrRegions;
  const Lang = globalThis.AITrLang;
  const { signal: lifeSignal, onRetire } = globalThis.AITrLifecycle;

  /** 送检尺寸上限，与右键翻译图片一致（见 content/image.js）。 */
  const MAX_PIXELS = 4000000;
  const MAX_SIDE = 8000;
  const sendScale = (w, h) => Math.min(1, Math.sqrt(MAX_PIXELS / (w * h)), MAX_SIDE / Math.max(w, h));

  const COLORS = ['#ef4444', '#f59e0b', '#22c55e', '#3b82f6', '#a855f7', '#111111', '#ffffff'];
  /** 线宽：页面上的 CSS 像素，按截图的像素密度换成截图像素，导出的图和当时看到的一样粗。 */
  const WIDTHS = [2, 4, 7];
  /** 框选小于这个尺寸（CSS 像素）当作误点。 */
  const MIN_PICK = 6;
  /** 选区边角、标注调整点的感应范围（CSS 像素）。 */
  const GRAB = 7;
  const GAP = 8;
  const HISTORY_MAX = 100;
  const DIM = 'rgba(8, 10, 16, 0.5)';
  const FRAME = '#818cf8';
  const TOOL_KEYS = { r: 'rect', o: 'ellipse', a: 'arrow', l: 'line', p: 'pen' };
  const RESIZE_CURSORS = {
    nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize',
    n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', a: 'crosshair', b: 'crosshair',
  };

  const ICON = (body) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const RECT_ICON = ICON('<rect x="4" y="5" width="16" height="14" rx="1.5"/>');
  const ELLIPSE_ICON = ICON('<ellipse cx="12" cy="12" rx="8.5" ry="7"/>');
  const ARROW_ICON = ICON('<path d="M5 19L19 5M10 5h9v9"/>');
  const LINE_ICON = ICON('<path d="M5 19L19 5"/>');
  const PEN_ICON = ICON('<path d="M4 20l4.5-1L19 8.5 15.5 5 5 15.5z"/>');
  const UNDO_ICON = ICON('<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>');
  const REDO_ICON = ICON('<path d="M15 14l5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/>');
  const TRASH_ICON = ICON('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>');
  const TRANSLATE_ICON = ICON('<path d="M4 5h8M8 3v2M10 5c0 3.5-2.5 6.5-6 8M6 8.5c1 2 3 3.8 6 4.5"/><path d="M13 21l4-9 4 9M14.5 18h5"/>');
  const SAVE_ICON = ICON('<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>');
  const WINDOW_ICON = ICON('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 8.5h18"/>');
  const CLOSE_ICON = ICON('<path d="M6 6l12 12M18 6L6 18"/>');
  const DONE_ICON = ICON('<path d="M5 12.5l4.5 4.5L19 7"/>');

  const STYLE = `
    [hidden] { display: none !important; }
    * { box-sizing: border-box; }
    .root {
      --accent: #6366f1; --accent-hi: #7c7ff6;
      --text: #e9eaee; --dim: rgba(233, 234, 238, 0.56);
      position: absolute; inset: 0; overflow: hidden;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC",
                   "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      font-size: 14px; line-height: 1.6; letter-spacing: normal; text-align: start; color: var(--text);
    }
    canvas.screen { position: absolute; left: 0; top: 0; display: block; touch-action: none; cursor: crosshair; }
    .float {
      position: absolute; display: flex; align-items: center; gap: 4px;
      background: rgba(22, 24, 29, 0.96); border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 10px;
      box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45); white-space: nowrap; font-size: 12.5px;
    }
    .hint { left: 50%; top: 16px; transform: translateX(-50%); gap: 8px; padding: 6px 6px 6px 14px; }
    .size {
      position: absolute; padding: 1px 7px; border-radius: 6px; pointer-events: none;
      font-size: 11.5px; line-height: 18px; color: #fff; background: rgba(14, 16, 20, 0.82);
      font-variant-numeric: tabular-nums;
    }
    .toolbar { flex-direction: column; align-items: stretch; gap: 0; padding: 0; }
    .toolbar .row { display: flex; align-items: center; gap: 2px; padding: 5px 6px; }
    .toolbar .style { border-top: 1px solid rgba(255, 255, 255, 0.08); gap: 8px; padding: 6px 10px; }
    .sep { width: 1px; height: 18px; flex: none; background: rgba(255, 255, 255, 0.12); margin: 0 4px; }
    button.act {
      all: unset; box-sizing: border-box; cursor: pointer; flex: none;
      display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 30px; padding: 0 10px; border-radius: 7px;
      font-size: 12px; font-weight: 500; color: rgba(233, 234, 238, 0.86); background: rgba(255, 255, 255, 0.07);
      white-space: nowrap; transition: background-color 0.15s, color 0.15s;
    }
    button.act svg { width: 16px; height: 16px; flex: none; }
    button.act:hover { background: rgba(255, 255, 255, 0.14); }
    button.act:disabled { opacity: 0.4; cursor: default; }
    button.act.icon { width: 32px; padding: 0; background: none; }
    button.act.icon:hover { background: rgba(255, 255, 255, 0.1); }
    button.act.icon:disabled { background: none; }
    button.act[aria-pressed="true"] { color: #fff; background: var(--accent); }
    button.act[aria-pressed="true"]:hover { background: var(--accent-hi); }
    button.act.cancel { color: #f87171; }
    button.act.done { color: #4ade80; }
    button.act:focus-visible { outline: 2px solid #818cf8; outline-offset: 1px; }
    select {
      font: inherit; font-size: 12px; height: 30px; max-width: 128px; padding: 0 4px; margin-left: 2px;
      color: var(--text); background: #20232c; border: 1px solid rgba(255, 255, 255, 0.14); border-radius: 7px;
    }
    select:focus-visible { outline: 2px solid #818cf8; outline-offset: 1px; }
    .swatches { display: inline-flex; gap: 5px; }
    .swatches button {
      all: unset; box-sizing: border-box; cursor: pointer; width: 18px; height: 18px; border-radius: 50%;
      border: 2px solid rgba(255, 255, 255, 0.2); background: var(--c);
    }
    .swatches button[aria-pressed="true"] { border-color: #fff; box-shadow: 0 0 0 2px var(--accent); }
    .swatches button:focus-visible { outline: 2px solid #818cf8; outline-offset: 2px; }
    .widths { display: inline-flex; gap: 2px; }
    .widths button.act { width: 28px; height: 26px; }
    .widths .dot { display: block; border-radius: 50%; background: currentColor; }
    .status { gap: 9px; padding: 6px 13px; border-radius: 16px; max-width: min(520px, 90vw); white-space: normal; line-height: 1.4; transform: translateX(-50%); }
    .status.error { border-color: rgba(248, 113, 113, 0.5); }
    .status.error .meta { color: #fecaca; }
    .status .meta { min-width: 0; overflow-wrap: anywhere; }
    .status .spin {
      width: 13px; height: 13px; flex: none; border-radius: 50%;
      border: 2px solid rgba(255, 255, 255, 0.25); border-top-color: #818cf8; animation: turn 0.8s linear infinite;
    }
    @keyframes turn { to { transform: rotate(360deg) } }
    @media (prefers-reduced-motion: reduce) { .status .spin { animation-duration: 2.4s } }
    .status:not(.busy) .spin { display: none; }
  `;

  let ui = null;
  /** 当前这次截图的全部状态；关掉就清空。 */
  let S = null;

  /* --------------------------------------------------------- 外壳 */

  function close() {
    S?.controller?.abort();
    S?.bitmap?.close?.();
    S = null;
    ui?.host.remove();
    ui = null;
  }

  /** data URL → 位图。自己解 base64，不经网络，不受页面 CSP 的 img-src / connect-src 限制。 */
  async function decode(dataUrl) {
    const match = /^data:([^;,]+);base64,(.*)$/s.exec(String(dataUrl || ''));
    if (!match) throw new Error('Invalid screenshot');
    const binary = atob(match[2]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return createImageBitmap(new Blob([bytes], { type: match[1] }));
  }

  async function start(dataUrl) {
    close();
    let bitmap;
    try {
      bitmap = await decode(dataUrl);
    } catch (err) {
      console.warn('[Huaci] Could not read screenshot:', err?.message);
      return;
    }
    const vw = window.innerWidth || bitmap.width;
    const vh = window.innerHeight || bitmap.height;
    S = {
      bitmap, vw, vh, r: bitmap.width / vw, // r：一个 CSS 像素对应几个截图像素
      sel: null, drag: null,
      shapes: [], undo: [], redo: [], selected: null,
      tool: null, color: COLORS[0], widthIndex: 1,
      found: null, translations: new Map(), translation: null, showTranslation: true,
      controller: null, busy: false, vision: false,
    };
    build();
    paint();
    placeUI();
  }

  function build() {
    const host = document.createElement('div');
    host.style.cssText =
      'all: initial; position: fixed !important; inset: 0 !important;' +
      'z-index: 2147483647 !important; display: block !important; color-scheme: dark;';
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = STYLE;
    const box = document.createElement('div');
    box.className = 'root';
    box.innerHTML = `
      <canvas class="screen"></canvas>
      <div class="float hint" role="toolbar" aria-label="截图翻译">
        <span>拖动鼠标框选截图区域</span>
        <span class="sep"></span>
        <button class="act whole" type="button" title="截取整个窗口（Enter）">${WINDOW_ICON}<span>截取整个窗口</span></button>
        <button class="act icon quit" type="button" title="取消（Esc）" aria-label="取消">${CLOSE_ICON}</button>
      </div>
      <div class="size" hidden></div>
      <div class="float status" hidden>
        <span class="spin" aria-hidden="true"></span>
        <span class="meta" aria-live="polite"></span>
      </div>
      <div class="float toolbar" role="toolbar" aria-label="截图翻译" hidden>
        <div class="row">
          <button class="act translate" type="button" title="识别并翻译选区里的文字" aria-pressed="false" hidden>${TRANSLATE_ICON}<span>翻译</span></button>
          <select class="target" title="目标语言" hidden></select>
          <span class="sep vision" hidden></span>
          <button class="act icon tool" type="button" data-tool="rect" title="矩形（R）" aria-label="矩形">${RECT_ICON}</button>
          <button class="act icon tool" type="button" data-tool="ellipse" title="圆圈（O）" aria-label="圆圈">${ELLIPSE_ICON}</button>
          <button class="act icon tool" type="button" data-tool="arrow" title="箭头（A）" aria-label="箭头">${ARROW_ICON}</button>
          <button class="act icon tool" type="button" data-tool="line" title="直线（L）" aria-label="直线">${LINE_ICON}</button>
          <button class="act icon tool" type="button" data-tool="pen" title="画笔（P）" aria-label="画笔">${PEN_ICON}</button>
          <span class="sep"></span>
          <button class="act icon undo" type="button" title="撤销（Ctrl+Z）" aria-label="撤销">${UNDO_ICON}</button>
          <button class="act icon redo" type="button" title="重做（Ctrl+Shift+Z）" aria-label="重做">${REDO_ICON}</button>
          <button class="act icon remove" type="button" title="删除选中的标注（Delete）" aria-label="删除选中的标注">${TRASH_ICON}</button>
          <span class="sep"></span>
          <button class="act icon save" type="button" title="下载这张截图" aria-label="下载这张截图">${SAVE_ICON}</button>
          <button class="act icon cancel" type="button" title="退出截图（Esc）" aria-label="退出截图">${CLOSE_ICON}</button>
          <button class="act icon done" type="button" title="复制到剪贴板并关闭（Enter）" aria-label="复制到剪贴板并关闭">${DONE_ICON}</button>
        </div>
        <div class="row style" hidden>
          <div class="swatches" role="group" aria-label="颜色"></div>
          <span class="sep"></span>
          <div class="widths" role="group" aria-label="粗细">
            <button class="act icon" type="button" data-width="0" title="细" aria-label="细"><span class="dot"></span></button>
            <button class="act icon" type="button" data-width="1" title="中" aria-label="中"><span class="dot"></span></button>
            <button class="act icon" type="button" data-width="2" title="粗" aria-label="粗"><span class="dot"></span></button>
          </div>
        </div>
      </div>`;
    root.append(style, box);
    AITrI18n.localize(root);
    // 截图开着时滚轮不滚动下面的页面（截图是定格的，页面滚了也对不上）
    host.addEventListener('wheel', (event) => event.preventDefault(), { passive: false });
    const q = (sel) => box.querySelector(sel);
    ui = {
      host, root,
      canvas: q('canvas.screen'), hint: q('.hint'), size: q('.size'),
      status: q('.status'), meta: q('.status .meta'), noteTimer: 0,
      toolbar: q('.toolbar'), styleRow: q('.style'),
      translate: q('.translate'), target: q('.target'), visionSep: q('.sep.vision'),
      tools: [...box.querySelectorAll('button.tool')],
      undo: q('.undo'), redo: q('.redo'), remove: q('.remove'), save: q('.save'),
      swatches: q('.swatches'), widths: [...box.querySelectorAll('.widths button')],
    };
    const dpr = window.devicePixelRatio || 1;
    ui.canvas.style.width = `${S.vw}px`;
    ui.canvas.style.height = `${S.vh}px`;
    ui.canvas.width = Math.round(S.vw * dpr);
    ui.canvas.height = Math.round(S.vh * dpr);

    ui.widths.forEach((button, i) => {
      const dot = button.querySelector('.dot');
      dot.style.width = dot.style.height = `${[4, 7, 11][i]}px`;
      button.addEventListener('click', () => setWidth(i));
    });
    ui.swatches.replaceChildren(...COLORS.map((color) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.color = color;
      button.style.setProperty('--c', color);
      button.title = color;
      button.setAttribute('aria-label', color);
      button.addEventListener('click', () => setColor(color));
      return button;
    }));
    q('.whole').addEventListener('click', selectWhole);
    q('.quit').addEventListener('click', close);
    q('.cancel').addEventListener('click', close);
    q('.done').addEventListener('click', copyAndClose);
    ui.save.addEventListener('click', download);
    ui.undo.addEventListener('click', undo);
    ui.redo.addEventListener('click', redo);
    ui.remove.addEventListener('click', removeSelected);
    ui.tools.forEach((button) => button.addEventListener('click', () => setTool(S.tool === button.dataset.tool ? null : button.dataset.tool)));
    ui.translate.addEventListener('click', onTranslateClick);
    ui.target.addEventListener('change', () => {
      // 已经翻译过：换语言直接按新语言再翻（文字范围不用重新识别）
      if (S.translation) translate();
    });
    bindCanvas();
    (document.body || document.documentElement).appendChild(host);
    setupTranslation();
  }

  /** 只有能识图的平台才显示「翻译」和目标语言（传统翻译接口、本机翻译识别不了图片）。 */
  async function setupTranslation() {
    const settings = await AITrSettings.loadSettings();
    if (!S || !ui) return;
    S.vision = AITrSettings.supportsVision(settings.provider);
    ui.target.replaceChildren(...AITrSettings.targetList().map((item) => {
      const option = document.createElement('option');
      option.value = item.id;
      option.textContent = item.label;
      option.selected = item.id === settings.target;
      return option;
    }));
    for (const node of [ui.translate, ui.target, ui.visionSep]) node.hidden = !S.vision;
    placeUI();
  }

  /* --------------------------------------------------------- 选区 */

  /** 选区当作一个矩形「形状」，借用标注的调整点和改大小逻辑（单位是 CSS 像素）。 */
  const selShape = (sel) => ({ type: 'rect', width: 0, x1: sel.x, y1: sel.y, x2: sel.x + sel.w, y2: sel.y + sel.h });

  function clampSel(sel) {
    const w = Math.min(Math.max(sel.w, 1), S.vw);
    const h = Math.min(Math.max(sel.h, 1), S.vh);
    return { x: Math.min(Math.max(sel.x, 0), S.vw - w), y: Math.min(Math.max(sel.y, 0), S.vh - h), w, h };
  }

  /** 选区在截图上的像素范围（取整）。 */
  function region() {
    const { r, bitmap, sel } = S;
    const x = Math.max(0, Math.round(sel.x * r));
    const y = Math.max(0, Math.round(sel.y * r));
    return {
      x, y,
      w: Math.max(1, Math.min(bitmap.width - x, Math.round(sel.w * r))),
      h: Math.max(1, Math.min(bitmap.height - y, Math.round(sel.h * r))),
    };
  }
  const regionKey = (reg) => `${reg.x},${reg.y},${reg.w},${reg.h}`;

  /** 选区动过：译文对应的是旧范围，收起来（换回原来的范围时，再点「翻译」直接用缓存）。 */
  function selectionChanged() {
    if (!S.translation) return;
    if (S.translation.key !== regionKey(region())) {
      S.translation = null;
      S.controller?.abort();
      say('');
    }
  }

  function selectWhole() {
    S.sel = { x: 0, y: 0, w: S.vw, h: S.vh };
    selectionChanged();
    paint();
    placeUI();
  }

  /* --------------------------------------------------------- 绘制 */

  function current() {
    return S.shapes.find((shape) => shape.id === S.selected) || null;
  }

  function paint() {
    if (!S || !ui) return;
    const { canvas } = ui;
    const ctx = canvas.getContext('2d');
    const W = canvas.width;
    const H = canvas.height;
    const c = W / S.vw; // 每个 CSS 像素的画布像素
    const k = W / S.bitmap.width; // 每个截图像素的画布像素
    const dpr = window.devicePixelRatio || 1;
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(S.bitmap, 0, 0, W, H);
    ctx.fillStyle = DIM;
    ctx.fillRect(0, 0, W, H);
    const sel = S.sel;
    if (!sel) return;
    const sx = sel.x * c;
    const sy = sel.y * c;
    const sw = sel.w * c;
    const sh = sel.h * c;
    ctx.save();
    ctx.beginPath();
    ctx.rect(sx, sy, sw, sh);
    ctx.clip();
    ctx.drawImage(S.bitmap, 0, 0, W, H);
    if (S.translation && S.showTranslation) {
      const reg = S.translation.region;
      ctx.drawImage(S.translation.overlay, reg.x * k, reg.y * k, reg.w * k, reg.h * k);
    }
    ctx.scale(k, k);
    for (const shape of S.shapes) A.draw(ctx, shape);
    if (S.drag?.mode === 'draw') A.draw(ctx, S.drag.shape);
    ctx.restore();

    // 选区边框与八个调整点
    ctx.save();
    ctx.strokeStyle = FRAME;
    ctx.lineWidth = 1.5 * dpr;
    ctx.strokeRect(sx, sy, sw, sh);
    const hr = 3.5 * dpr;
    ctx.fillStyle = FRAME;
    for (const handle of A.handles(selShape(sel))) ctx.fillRect(handle.x * c - hr, handle.y * c - hr, hr * 2, hr * 2);
    ctx.restore();

    // 选中的标注：调整点（画笔没有调整点，画虚线外框）
    const selected = current();
    if (!selected) return;
    ctx.save();
    const b = A.bounds(selected);
    if (selected.type === 'pen') {
      const pad = (selected.width / 2) * k + 4 * dpr;
      ctx.lineWidth = dpr;
      ctx.setLineDash([4 * dpr, 3 * dpr]);
      ctx.strokeStyle = '#ffffff';
      ctx.strokeRect(b.x * k - pad, b.y * k - pad, b.w * k + pad * 2, b.h * k + pad * 2);
      ctx.setLineDash([]);
    }
    const r = 4 * dpr;
    for (const handle of A.handles(selected)) {
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = '#6366f1';
      ctx.lineWidth = 1.5 * dpr;
      ctx.beginPath();
      ctx.rect(handle.x * k - r, handle.y * k - r, r * 2, r * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  /** 摆放提示条、尺寸、工具栏和状态条；拖动选区时工具栏先藏起来。 */
  function placeUI() {
    if (!S || !ui) return;
    const sel = S.sel;
    const sizing = ['new-sel', 'sel-move', 'sel-resize'].includes(S.drag?.mode);
    ui.hint.hidden = Boolean(sel) || Boolean(S.drag);
    ui.size.hidden = !sel;
    ui.toolbar.hidden = !sel || sizing;
    syncControls();
    if (!sel) { ui.status.hidden = true; return; }
    const reg = region();
    ui.size.textContent = `${reg.w} × ${reg.h}`;
    ui.size.style.left = `${Math.min(sel.x, S.vw - 90)}px`;
    ui.size.style.top = `${sel.y > 26 ? sel.y - 24 : sel.y + 4}px`;
    if (!ui.toolbar.hidden) {
      const tw = ui.toolbar.offsetWidth;
      const th = ui.toolbar.offsetHeight;
      const left = Math.max(GAP, Math.min(sel.x + sel.w - tw, S.vw - tw - GAP));
      let top = sel.y + sel.h + GAP; // 默认在选区下方、右对齐
      if (top + th > S.vh - GAP) top = sel.y - th - GAP; // 下面放不下放上面
      if (top < GAP) top = Math.max(GAP, sel.y + sel.h - th - GAP); // 都放不下（整个窗口）放在选区里
      ui.toolbar.style.left = `${left}px`;
      ui.toolbar.style.top = `${top}px`;
    }
    ui.status.style.left = `${sel.x + sel.w / 2}px`;
    ui.status.style.top = `${sel.y + 10}px`;
  }

  function syncControls() {
    if (!S || !ui) return;
    ui.tools.forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.tool === S.tool)));
    ui.widths.forEach((button, i) => button.setAttribute('aria-pressed', String(i === S.widthIndex)));
    [...ui.swatches.children].forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.color === S.color)));
    ui.undo.disabled = !S.undo.length;
    ui.redo.disabled = !S.redo.length;
    ui.remove.disabled = !current();
    // 颜色和粗细：选了画图工具或选中了标注才出现
    const wasHidden = ui.styleRow.hidden;
    ui.styleRow.hidden = !S.tool && !current();
    ui.translate.disabled = S.busy;
    ui.target.disabled = S.busy;
    ui.translate.setAttribute('aria-pressed', String(Boolean(S.translation && S.showTranslation)));
    if (wasHidden !== ui.styleRow.hidden && !ui.toolbar.hidden) requestAnimationFrame(placeUI);
  }

  /* ------------------------------------------------------- 标注与历史 */

  /** 改动前调用：记下改动前的标注，供撤销。形状对象不原地改，所以浅拷贝数组就够。 */
  function record(before = S.shapes.slice()) {
    S.undo.push(before);
    if (S.undo.length > HISTORY_MAX) S.undo.shift();
    S.redo = [];
  }

  function undo() {
    if (!S?.undo.length) return;
    S.redo.push(S.shapes);
    S.shapes = S.undo.pop();
    if (!current()) S.selected = null;
    syncControls();
    paint();
  }

  function redo() {
    if (!S?.redo.length) return;
    S.undo.push(S.shapes);
    S.shapes = S.redo.pop();
    if (!current()) S.selected = null;
    syncControls();
    paint();
  }

  function removeSelected() {
    if (!S || !current()) return false;
    record();
    S.shapes = S.shapes.filter((shape) => shape.id !== S.selected);
    S.selected = null;
    syncControls();
    paint();
    return true;
  }

  function replaceShape(next) {
    S.shapes = S.shapes.map((shape) => (shape.id === next.id ? next : shape));
  }

  function setTool(tool) {
    S.tool = tool;
    syncControls();
  }

  /** 选中了标注时，换颜色、粗细同时改它。 */
  function setColor(color) {
    S.color = color;
    const selected = current();
    if (selected && selected.color !== color) { record(); replaceShape({ ...selected, color }); paint(); }
    syncControls();
  }

  function setWidth(index) {
    S.widthIndex = index;
    const selected = current();
    const width = WIDTHS[index] * S.r;
    if (selected && selected.width !== width) { record(); replaceShape({ ...selected, width }); paint(); }
    syncControls();
  }

  /* --------------------------------------------------------- 鼠标 */

  const inside = (sel, [x, y]) => Boolean(sel) && x >= sel.x && x <= sel.x + sel.w && y >= sel.y && y <= sel.y + sel.h;

  /**
   * 按下时做什么，按优先级：选中标注的调整点 → 还没有选区就新框一个 → 选区的边角 →
   * 选了画图工具且在选区里就画 → 点中标注就选中、拖动 → 在选区里拖动选区 →
   * 选区外面：还没有标注和译文时重新框选。
   */
  function intent(css) {
    const img = [css[0] * S.r, css[1] * S.r];
    const tol = GRAB * S.r;
    const selected = current();
    const shapeKey = selected && A.handleAt(selected, img, tol);
    if (shapeKey) return { mode: 'resize', key: shapeKey, origin: selected };
    if (!S.sel) return { mode: 'new-sel' };
    const selKey = A.handleAt(selShape(S.sel), css, GRAB);
    if (selKey) return { mode: 'sel-resize', key: selKey };
    if (S.tool && inside(S.sel, css)) return { mode: 'draw' };
    const hit = inside(S.sel, css) ? A.hitTop(S.shapes, img, GRAB * S.r * 0.85) : null;
    if (hit) return { mode: 'move', origin: hit };
    if (inside(S.sel, css)) return { mode: 'sel-move' };
    if (!S.shapes.length && !S.translation && !S.busy) return { mode: 'new-sel' };
    return null;
  }

  function cursorFor(action) {
    if (!action) return 'default';
    if (action.mode === 'resize' || action.mode === 'sel-resize') return RESIZE_CURSORS[action.key];
    if (action.mode === 'move' || action.mode === 'sel-move') return 'move';
    return 'crosshair';
  }

  function bindCanvas() {
    const { canvas } = ui;
    const point = (event) => {
      const box = canvas.getBoundingClientRect();
      return [
        Math.max(0, Math.min(S.vw, event.clientX - box.left)),
        Math.max(0, Math.min(S.vh, event.clientY - box.top)),
      ];
    };

    canvas.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || !S) return;
      const css = point(event);
      const img = [css[0] * S.r, css[1] * S.r];
      const action = intent(css);
      if (!action) { S.selected = null; syncControls(); paint(); return; }
      const before = S.shapes.slice();
      if (action.mode === 'new-sel') {
        S.sel = null;
        S.selected = null;
        S.drag = { mode: 'new-sel', anchor: css };
      } else if (action.mode === 'sel-resize' || action.mode === 'sel-move') {
        S.drag = { mode: action.mode, key: action.key, start: css, origin: S.sel };
      } else if (action.mode === 'draw') {
        S.selected = null;
        S.drag = { mode: 'draw', shape: A.create(S.tool, img, { color: S.color, width: WIDTHS[S.widthIndex] * S.r }) };
      } else {
        S.selected = action.origin.id;
        S.drag = { ...action, start: img, before, changed: false };
      }
      canvas.setPointerCapture(event.pointerId);
      placeUI();
      paint();
    });

    canvas.addEventListener('pointermove', (event) => {
      if (!S) return;
      const css = point(event);
      const drag = S.drag;
      if (!drag) { canvas.style.cursor = cursorFor(intent(css)); return; }
      const img = [css[0] * S.r, css[1] * S.r];
      if (drag.mode === 'new-sel') {
        const [ax, ay] = drag.anchor;
        S.sel = { x: Math.min(ax, css[0]), y: Math.min(ay, css[1]), w: Math.abs(css[0] - ax), h: Math.abs(css[1] - ay) };
        placeUI();
      } else if (drag.mode === 'sel-move') {
        S.sel = clampSel({ ...drag.origin, x: drag.origin.x + css[0] - drag.start[0], y: drag.origin.y + css[1] - drag.start[1] });
        placeUI();
      } else if (drag.mode === 'sel-resize') {
        const b = A.bounds(A.resize(selShape(drag.origin), drag.key, css, { shift: event.shiftKey }));
        S.sel = clampSel({ x: b.x, y: b.y, w: Math.max(b.w, MIN_PICK), h: Math.max(b.h, MIN_PICK) });
        placeUI();
      } else if (drag.mode === 'draw') {
        drag.shape = A.extend(drag.shape, img, { shift: event.shiftKey, minStep: S.r * 2 });
      } else if (drag.mode === 'move') {
        replaceShape(A.move(drag.origin, img[0] - drag.start[0], img[1] - drag.start[1]));
        drag.changed = true;
      } else if (drag.mode === 'resize') {
        replaceShape(A.resize(drag.origin, drag.key, img, { shift: event.shiftKey }));
        drag.changed = true;
      }
      paint();
    });

    const finish = () => {
      const drag = S?.drag;
      if (!drag) return;
      S.drag = null;
      if (drag.mode === 'new-sel') {
        // 只是点了一下：不算框选
        if (!S.sel || S.sel.w < MIN_PICK || S.sel.h < MIN_PICK) S.sel = null;
        else selectionChanged();
      } else if (drag.mode === 'sel-move' || drag.mode === 'sel-resize') {
        selectionChanged();
      } else if (drag.mode === 'draw') {
        if (!A.isTiny(drag.shape, GRAB * S.r * 0.6)) {
          record();
          S.shapes = [...S.shapes, drag.shape];
          S.selected = drag.shape.id; // 画完先选中，可以马上调整
        }
      } else if (drag.changed) {
        record(drag.before);
      }
      placeUI();
      paint();
    };
    canvas.addEventListener('pointerup', finish);
    canvas.addEventListener('pointercancel', finish);
    // 双击选区：复制并关闭，和常见截图工具一样
    canvas.addEventListener('dblclick', (event) => {
      if (S?.sel && !S.tool && inside(S.sel, point(event)) && !current()) copyAndClose();
    });
  }

  /* --------------------------------------------------------- 翻译 */

  /** 状态条（浮在选区顶部）。kind：busy 进行中、error 出错、note 几秒后自己消失。空字符串收起。 */
  function say(text, kind = '') {
    if (!ui) return;
    clearTimeout(ui.noteTimer);
    const message = String(text || '');
    ui.meta.textContent = message;
    ui.status.hidden = !message || !S?.sel;
    ui.status.classList.toggle('busy', kind === 'busy');
    ui.status.classList.toggle('error', kind === 'error');
    if (message && kind === 'note') ui.noteTimer = setTimeout(() => say(''), 5000);
  }

  function setBusy(on) {
    S.busy = on;
    syncControls();
  }

  /** 选区裁成一张原分辨率的画布。 */
  function cropRegion(reg) {
    const canvas = document.createElement('canvas');
    canvas.width = reg.w;
    canvas.height = reg.h;
    canvas.getContext('2d').drawImage(S.bitmap, reg.x, reg.y, reg.w, reg.h, 0, 0, reg.w, reg.h);
    return canvas;
  }

  /**
   * 找出选区里的文字块并按笔画勾成形状（与右键翻译图片的自动识别同一套：
   * 补白成正方形送检、长图切块、text-shapes 勾形状）。
   */
  async function detect(crop, settings, signal) {
    const natural = { w: crop.width, h: crop.height };
    const scale = sendScale(natural.w, natural.h);
    const sw = Math.max(1, Math.round(natural.w * scale));
    const sh = Math.max(1, Math.round(natural.h * scale));
    const canvas = document.createElement('canvas');
    canvas.width = sw;
    canvas.height = sh;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(crop, 0, 0, sw, sh);
    const { parts, plan } = Tiles.squareParts(canvas, sw, sh);
    // 每行文字的位置由本机检测给出，与识图同时进行；检测不了、读不全时 placeShapes 退回按笔画勾形状（见 lib/text-lines.js）
    const locating = TextLines.find({
      grabbed: { parts, plan, fullHeight: sh, width: sw, height: sh, natural, source: crop },
      providerId: settings.provider, surface: 'screenshot',
      request: (message) => AITrRequests.request(message, { signal }),
    });
    const perTile = [];
    for (let i = 0; i < parts.length; i += 1) {
      say(parts.length > 1 ? t('正在找出文字范围 $1/$2…', [i + 1, parts.length]) : t('正在找出图中的文字范围…'), 'busy');
      const reply = await AITrRequests.request({
        type: 'read-image', purpose: settings.imageSfx ? 'regions-sfx' : 'regions', surface: 'screenshot',
        image: parts[i].image, imageSize: parts[i].size, providerId: settings.provider,
      }, { signal });
      if (!reply?.ok) throw new Error(reply?.error || t('识别失败'));
      perTile.push(Tiles.fromSquare(reply.blocks, parts[i].frame));
    }
    const blocks = Tiles.mergeBlocks(perTile, plan, sh);
    // 只有数字和符号的块（时间、页码、百分比）不用翻译，也不勾形状、不覆盖
    const words = blocks.filter((b) => Lang.shouldOffer(b.text));
    const located = words.length ? await TextLines.late(locating) : null;
    const found = Shapes.placeShapes(ctx, sw, sh, words, located, natural);
    return { shapes: found.shapes, ctx, width: sw, height: sh, natural };
  }

  /** 「翻译」按钮：没翻译过就翻译；翻译过就在译文和原图之间切换。 */
  function onTranslateClick() {
    if (!S?.sel) return;
    if (S.translation) {
      S.showTranslation = !S.showTranslation;
      syncControls();
      paint();
      return;
    }
    translate();
  }

  /** 识别一次选区的文字范围，按目标语言翻译，译文按形状画在一张透明图层上，盖在选区原位。 */
  async function translate() {
    if (!S?.sel || S.busy) return;
    const targetId = ui.target.value;
    const reg = region();
    const key = regionKey(reg);
    const cached = S.translations.get(`${key}|${targetId}`);
    if (cached) {
      S.translation = cached;
      S.showTranslation = true;
      syncControls();
      paint();
      return;
    }
    S.controller?.abort();
    const controller = new AbortController();
    S.controller = controller;
    const { signal } = controller;
    const session = S;
    setBusy(true);
    try {
      const settings = await AITrSettings.loadSettings();
      if (S.found?.key !== key) {
        S.found = null;
        const found = await detect(cropRegion(reg), settings, signal);
        if (S !== session || signal.aborted) return;
        S.found = { ...found, key };
      }
      const found = S.found;
      if (!found.shapes.length) { say(t('图中没有识别到文字'), 'note'); return; }
      const worth = found.shapes
        .map((shape) => ({ ...shape, source: Regions.flatten(shape.text) }))
        .filter((shape) => shape.source && Lang.shouldOffer(shape.source));
      if (!worth.length) { say(t('图中没有需要翻译的文字'), 'note'); return; }
      say(t('正在翻译 $1 段…', [worth.length]), 'busy');
      const reply = await AITrRequests.request({
        type: 'translate-batch', texts: worth.map((shape) => shape.source),
        targetId, providerId: settings.provider, surface: 'screenshot',
      }, { signal });
      if (S !== session || signal.aborted) return;
      if (!reply?.ok) throw new Error(reply?.error || t('翻译失败'));
      const { ctx, width, height, natural } = found;
      const items = worth
        .map((shape, i) => ({ ...shape, translation: String(reply.texts[i] || '').trim() }))
        .filter((shape) => shape.translation && shape.translation !== shape.source.trim())
        .map((shape) => {
          const rect = { x: shape.bounds.x * width, y: shape.bounds.y * height, w: shape.bounds.w * width, h: shape.bounds.h * height };
          return {
            ...shape,
            sample: Render.sampleAt(ctx, rect, width, height),
            gradient: shape.sfx ? null : Render.gradientAt(ctx, rect, width, height, shape.background),
          };
        });
      if (!items.length) { say(t('图中没有需要翻译的文字'), 'note'); return; }
      const laid = Render.layoutShapes(items, natural, targetId);
      const overlay = document.createElement('canvas');
      overlay.width = reg.w;
      overlay.height = reg.h;
      Render.drawShapes(overlay.getContext('2d'), laid, 1, { fill: 'auto' });
      const translation = { key, region: reg, targetId, overlay };
      S.translations.set(`${key}|${targetId}`, translation);
      // 翻译途中选区又动了：结果留在缓存里，不盖到新范围上
      if (regionKey(region()) === key) {
        S.translation = translation;
        S.showTranslation = true;
      }
      say('');
      paint();
    } catch (err) {
      if (S === session && !signal.aborted && err?.name !== 'AbortError') say(String(err?.message || err), 'error');
    } finally {
      if (S === session) setBusy(false);
    }
  }

  /* --------------------------------------------------------- 导出 */

  function stamp() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  }

  /** 按截图原分辨率合成选区：截图（看译文时带译文）+ 标注，PNG。 */
  async function compose() {
    const reg = region();
    const size = Render.exportSize(reg.w, reg.h);
    const k = size.width / reg.w;
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(S.bitmap, reg.x, reg.y, reg.w, reg.h, 0, 0, size.width, size.height);
    const translated = Boolean(S.translation && S.showTranslation);
    if (translated) ctx.drawImage(S.translation.overlay, 0, 0, size.width, size.height);
    ctx.save();
    ctx.scale(k, k);
    ctx.translate(-reg.x, -reg.y);
    for (const shape of S.shapes) A.draw(ctx, shape);
    ctx.restore();
    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob((result) => (result ? resolve(result) : reject(new Error('toBlob'))), 'image/png');
    });
    return { blob, targetId: translated ? S.translation.targetId : '' };
  }

  /** 下载：用 <a download> 加 Blob，不申请 downloads 权限。下载后截图保持打开，可以接着改。 */
  async function download() {
    if (!S?.sel) return;
    ui.save.disabled = true;
    try {
      const { blob, targetId } = await compose();
      Render.download(blob, `screenshot-${stamp()}${targetId ? `-${targetId}` : ''}.png`);
      say(t('已下载'), 'note');
    } catch {
      say(t('生成图片失败'), 'error');
    } finally {
      if (ui) ui.save.disabled = false;
    }
  }

  /** ✓：复制到剪贴板并关闭；复制失败时留着截图并说明。 */
  async function copyAndClose() {
    if (!S?.sel) return;
    try {
      const { blob } = await compose();
      await Render.copy(blob);
      close();
    } catch {
      say(t('复制失败，可以点「下载」保存'), 'error');
    }
  }

  /* --------------------------------------------------------- 键盘 */

  function onKey(event) {
    if (!ui || !S) return;
    // 截图开着时按键不交给页面（页面自己的快捷键会被误触发）
    event.stopPropagation();
    if (event.type !== 'keydown') return;
    // 影子根是 closed，页面层面的 composedPath 看不到里面；焦点在哪按自己的根判断
    const tag = ui.root.activeElement?.tagName || '';
    if (/^(SELECT|INPUT|TEXTAREA)$/.test(tag) && event.key !== 'Escape') return;
    const mod = event.metaKey || event.ctrlKey;
    const handled = () => event.preventDefault();
    if (event.key === 'Escape') {
      handled();
      // 一层层退：取消拖动 → 取消选中的标注 → 收起画图工具 → 退出截图
      if (S.drag) { S.drag = null; paint(); placeUI(); }
      else if (S.selected) { S.selected = null; syncControls(); paint(); }
      else if (S.tool) setTool(null);
      else close();
      return;
    }
    if (event.key === 'Enter') {
      if (/^(BUTTON)$/.test(tag)) return; // 焦点在按钮上时 Enter 按那个按钮
      handled();
      if (S.sel) copyAndClose(); else selectWhole();
      return;
    }
    if (!S.sel) return;
    if ((event.key === 'Delete' || event.key === 'Backspace') && removeSelected()) { handled(); return; }
    if (mod && event.key.toLowerCase() === 'z') { handled(); if (event.shiftKey) redo(); else undo(); return; }
    if (mod && event.key.toLowerCase() === 'y') { handled(); redo(); return; }
    if (mod && event.key.toLowerCase() === 's') { handled(); download(); return; }
    if (mod && event.key.toLowerCase() === 'c') { handled(); copyAndClose(); return; }
    const tool = !mod && !event.altKey && TOOL_KEYS[event.key.toLowerCase()];
    if (tool) { handled(); setTool(S.tool === tool ? null : tool); }
  }

  for (const type of ['keydown', 'keyup', 'keypress']) window.addEventListener(type, onKey, { capture: true, signal: lifeSignal });
  // 窗口大小变了，定格的截图和页面就对不上了：直接退出
  window.addEventListener('resize', () => { if (S) close(); }, { signal: lifeSignal });

  onRetire(close);

  globalThis.AITrScreenshot = { start, close };
})();
