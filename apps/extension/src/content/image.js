/**
 * 页面内图片翻译：右键图片 →「翻译图片」→ 图上盖遮罩转圈 →
 * 完成后弹出大窗口，译文按识别到的位置盖在图上。
 * 弹窗里可以框选若干区域只翻译这些位置，选背景色，并把结果下载或复制成新图片。
 *
 * 独立于 content.js（划词）和 elements.js（元素翻译）：自己的事件、
 * 自己的 shadow 宿主，互不引用。
 */
(() => {
  const t = (...args) => AITrI18n.t(...args);
  if (window.__aiTranslationImageLoaded) return;
  window.__aiTranslationImageLoaded = true;

  /**
   * 送检尺寸限制。按「总像素」而不是「最长边」来限——
   * 长图按最长边缩会把宽度压没，文字就糊了。
   * 例：700×4400 的长图，按最长边 2048 会缩成 326×2048（宽度只剩 326），
   * 按总像素则 3.08M < 4M，完全不用缩。
   * 单边上限取 8000，贴着接口 8192 的硬限制留点余量。
   */
  const MAX_PIXELS = 4000000;
  const MAX_SIDE = 8000;
  const Lang = globalThis.AITrLang;
  const Tiles = globalThis.AITrTiles;
  const Regions = globalThis.AITrRegions;
  const Render = globalThis.AITrImageRender;
  const Shapes = globalThis.AITrTextShapes;
  const TextLines = globalThis.AITrTextLines;
  const Editor = globalThis.AITrShapeEditor;
  const Picker = globalThis.AITrRegionPicker;
  // 扩展更新后旧脚本要撤掉自己（见 lifecycle.js）：页面级监听都带上这个 signal
  const { signal, onRetire } = globalThis.AITrLifecycle;

  /** 返回不超过上述限制的缩放系数（不放大）。 */
  function sendScale(w, h) {
    return Math.min(1, Math.sqrt(MAX_PIXELS / (w * h)), MAX_SIDE / Math.max(w, h));
  }
  const FONT_MAX = 16;
  const FONT_MIN = 8;

  /* --------------------------------------------------------- 取图 */

  function findImage(srcUrl) {
    if (!srcUrl) return null;
    const list = [...document.querySelectorAll('img')];
    return (
      list.find((img) => img.currentSrc === srcUrl) ||
      list.find((img) => img.src === srcUrl) ||
      null
    );
  }

  /** 把 <img> 画进 canvas 取 data URL；跨域被污染时返回 null。 */
  function toDataUrl(source, width, height) {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      canvas.getContext('2d').drawImage(source, 0, 0, width, height);
      return canvas.toDataURL('image/jpeg', 0.9);
    } catch {
      return null; // 画布被跨域图片污染，读不出像素
    }
  }

  const reloadWithCors = (src) =>
    new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = src;
    });

  /**
   * 图没有 CORS 头时请 service worker 取回字节，在本机解码成位图（不经网络、不受页面 CSP 影响，
   * 画进画布也不会被污染）。取不到返回 null。
   */
  async function fetchViaExtension(src) {
    if (!/^https?:/i.test(src)) return null;
    try {
      const reply = await chrome.runtime.sendMessage({ type: 'fetch-image', url: src });
      if (!reply?.ok) return null;
      const binary = atob(reply.data);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return await createImageBitmap(new Blob([bytes], { type: reply.type }));
    } catch {
      return null;
    }
  }

  /** 把图画进一块送检尺寸的画布；画布被跨域污染、读不出像素时返回 null。 */
  function drawReadable(source, sw, sh) {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = sw;
      canvas.height = sh;
      // 这块画布之后要逐框取相近色（多次 getImageData），第一次取上下文时就要声明，
      // 否则 Chrome 会提示 GPU 画布反复读回很慢
      canvas.getContext('2d', { willReadFrequently: true }).drawImage(source, 0, 0, sw, sh);
      // 探测画布有没有被跨域图片污染。读一个像素就够，
      // 用 toDataURL 试探会把整张大图白编码一遍。
      canvas.getContext('2d').getImageData(0, 0, 1, 1);
      return canvas;
    } catch {
      return null;
    }
  }

  /**
   * 拿到可以送检的图。四级回退：
   * 直接读像素 → 带 CORS 重新加载后读 → 由扩展取回图片字节在本机解码 → 都不行就把网址交给接口自己取。
   */
  async function grabImage(img) {
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    if (!w || !h) return null;

    const scale = sendScale(w, h);
    const sw = Math.round(w * scale);
    const sh = Math.round(h * scale);
    // 坐标是相对值，显示一律用原图——送检那份缩过，清晰度不如原图
    const url = img.currentSrc || img.src;
    const natural = { w, h };

    // 先把图画进画布：既是缩放，也是后面切块和扫描墨水的基础
    // source：能画进画布、又没被跨域污染的那份原图：框选裁图和导出新图都要用原始分辨率
    let source = img;
    let canvas = drawReadable(img, sw, sh);
    if (!canvas) {
      source = await reloadWithCors(url);
      canvas = source && drawReadable(source, sw, sh);
    }
    if (!canvas) {
      // 9GAG 等图床不给 CORS 头，模型服务器按网址也常取不到：由扩展取回字节
      source = await fetchViaExtension(url);
      canvas = source && drawReadable(source, sw, sh);
    }

    // 读不到像素，只能整张交给接口按网址取图（长图也就没法分块了）
    if (!canvas) {
      return {
        parts: [{ image: url, size: { width: w, height: h } }],
        plan: [{ top: 0, height: h }],
        fullHeight: h,
        display: url,
        natural,
        byUrl: true,
      };
    }

    const ctx = canvas.getContext('2d');
    // 送检那份画布顺便用来给预览取相近背景色、按像素校正遮盖位置
    const pixels = { source, ctx, width: sw, height: sh };
    // 每块补白成正方形送检（长图先切块），坐标识别回来后再换算
    const { parts, plan } = Tiles.squareParts(canvas, sw, sh);
    return {
      parts,
      plan,
      fullHeight: sh,
      display: url,
      natural,
      tiled: plan.length > 1,
      ...pixels,
    };
  }

  /* ------------------------------------------------------- 加载遮罩 */

  const MASK_STYLE = `
    .mask {
      position: absolute; inset: 0;
      display: flex; align-items: center; justify-content: center; gap: 8px;
      padding: 10px; text-align: center;
      background: rgba(15, 23, 42, 0.55);
      color: #fff; border-radius: inherit;
      font: 500 13px/1.45 -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
    }
    .spin {
      width: 15px; height: 15px; flex: none;
      border: 2px solid rgba(255, 255, 255, 0.35);
      border-top-color: #fff; border-radius: 50%;
      animation: spin 0.8s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg) } }
    @media (prefers-reduced-motion: reduce) { .spin { animation-duration: 2s } }`;

  let mask = null;
  let maskTarget = null;

  function showMask(img, text) {
    hideMask();
    const host = document.createElement('div');
    host.style.cssText =
      'all: initial; position: fixed !important; z-index: 2147483646 !important;' +
      'pointer-events: none !important;';
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = MASK_STYLE;
    const box = document.createElement('div');
    box.className = 'mask';
    const spin = document.createElement('div');
    spin.className = 'spin';
    const label = document.createElement('span');
    label.textContent = text;
    box.append(spin, label);
    root.append(style, box);
    (document.body || document.documentElement).appendChild(host);

    mask = { host, label };
    maskTarget = img;
    positionMask();
  }

  function positionMask() {
    if (!mask || !maskTarget?.isConnected) return;
    const rect = maskTarget.getBoundingClientRect();
    mask.host.style.top = `${rect.top}px`;
    mask.host.style.left = `${rect.left}px`;
    mask.host.style.width = `${rect.width}px`;
    mask.host.style.height = `${rect.height}px`;
  }

  function hideMask() {
    mask?.host.remove();
    mask = null;
    maskTarget = null;
  }

  window.addEventListener('scroll', positionMask, { capture: true, passive: true, signal });
  window.addEventListener('resize', positionMask, { signal });

  /* ----------------------------------------------------------- 弹窗 */

  const PANEL_STYLE = `
    /* 按钮用了 all: unset，会把 hidden 的隐藏效果也重置掉 */
    [hidden] { display: none !important; }
    .backdrop {
      position: absolute; inset: 0;
      background: rgba(10, 13, 20, 0.72);
      pointer-events: auto;
    }
    .panel {
      /* 界面的强调色用品牌紫；图上的选区、形状仍是橙色（在各种图片上都看得清） */
      --accent: #6366f1; --accent-hi: #7c7ff6; --accent-soft: rgba(129, 140, 248, 0.16);
      --text: #e9eaee; --dim: rgba(233, 234, 238, 0.56); --line: rgba(255, 255, 255, 0.08);
      position: absolute; left: 50%; top: 50%;
      transform: translate(-50%, -50%);
      box-sizing: border-box;
      display: flex; flex-direction: column;
      max-width: 94vw; max-height: 94vh;
      /* 竖长的图显示得窄，面板跟着变窄会把工具栏挤成两行；给个下限，图在中间 */
      min-width: min(94vw, 660px);
      pointer-events: auto;
      background: #16181d; color: var(--text);
      border-radius: 14px; overflow: hidden;
      border: 1px solid rgba(255, 255, 255, 0.1);
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.55);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC",
                   "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      font-size: 14px; line-height: 1.6; letter-spacing: normal; text-align: start;
      animation: pop 0.16s cubic-bezier(0.2, 0.9, 0.3, 1.1);
    }
    /* 打开时程序把焦点放到面板上（让 Esc 生效），面板本身不需要焦点框；里面的控件各有自己的 */
    .panel:focus, .panel:focus-visible { outline: none; }
    @keyframes pop { from { opacity: 0 } }
    @media (prefers-reduced-motion: reduce) { .panel { animation: none } }

    /* 三层：顶部说明「现在看的是什么」（哪张图、译文还是原图、处在哪个模式）；
       中间是图，进度和提示浮在图的下沿；底部左边是译文的语言，右边是操作 */
    .head {
      display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); align-items: center; gap: 12px;
      height: 46px; box-sizing: border-box; padding: 0 8px 0 14px;
      border-bottom: 1px solid var(--line);
      flex: none;
    }
    .head .left, .head .right { display: flex; align-items: center; gap: 10px; min-width: 0; }
    .head .right { justify-content: flex-end; }
    .title { font-size: 13px; font-weight: 600; flex: none; white-space: nowrap; }
    .summary {
      min-width: 0; font-size: 11.5px; color: var(--dim);
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    /* 框选、调整形状时，中间换成模式名 */
    .mode {
      display: inline-flex; align-items: center; gap: 6px; height: 26px; padding: 0 11px; border-radius: 13px;
      font-size: 12px; font-weight: 500; color: #c7d2fe; background: var(--accent-soft); white-space: nowrap;
    }
    .mode::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: #818cf8; }

    .tools {
      position: relative;
      display: flex; align-items: center; flex-wrap: wrap; gap: 8px 10px;
      min-height: 52px; box-sizing: border-box; padding: 8px 12px;
      border-top: 1px solid var(--line);
      flex: none;
    }
    .group { display: flex; align-items: center; gap: 6px; flex: none; }
    .spacer { flex: 1 1 auto; }
    .sep { width: 1px; height: 18px; flex: none; background: rgba(255, 255, 255, 0.12); margin: 0 2px; }
    .panel.picking .v, .panel:not(.picking) .p { display: none !important; }
    .field { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--dim); }

    /* 框选提示放在工具栏中间（形状和确认按钮之间的空位），不挡图片 */
    /* contain：提示再长也不把面板撑宽，进出框选时窗口宽度不变 */
    .hint { flex: 1 1 0; min-width: 120px; contain: inline-size; font-size: 11.5px; line-height: 1.45; }
    /* 每句一行，放不下就省略，完整内容在悬停提示里 */
    .hint b, .hint span { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .hint b { font-weight: 500; color: var(--text); }
    .hint span { color: var(--dim); }

    /* 并排的切换按钮：顶部的「译文 / 原图」、框选的形状 */
    .seg { display: inline-flex; padding: 2px; border-radius: 9px; background: rgba(255, 255, 255, 0.07); }
    .seg button {
      all: unset; box-sizing: border-box; cursor: pointer;
      display: inline-flex; align-items: center; justify-content: center; gap: 5px;
      height: 26px; padding: 0 12px; border-radius: 7px;
      font-size: 12px; font-weight: 500; color: rgba(233, 234, 238, 0.66); white-space: nowrap;
      transition: background-color 0.15s, color 0.15s;
    }
    .seg button:hover { color: var(--text); }
    .seg button svg { width: 15px; height: 15px; }
    .seg button[aria-pressed="true"] { color: #fff; background: var(--accent); box-shadow: 0 1px 3px rgba(0, 0, 0, 0.35); }
    .seg button:focus-visible { outline: 2px solid #818cf8; outline-offset: 1px; }
    .seg.view button { min-width: 58px; }
    button.act {
      all: unset; box-sizing: border-box; cursor: pointer; flex: none;
      display: inline-flex; align-items: center; gap: 6px; height: 30px;
      padding: 0 11px; border-radius: 8px;
      font-size: 12px; font-weight: 500; color: rgba(233, 234, 238, 0.86);
      background: rgba(255, 255, 255, 0.07); white-space: nowrap;
      transition: background-color 0.15s;
    }
    button.act svg { width: 15px; height: 15px; flex: none; }
    button.act:hover { background: rgba(255, 255, 255, 0.14); }
    button.act:disabled { opacity: 0.4; cursor: default; background: rgba(255, 255, 255, 0.07); }
    /* 次要操作：平时没有底色 */
    button.act.ghost { background: none; }
    button.act.ghost:hover, button.act.ghost[aria-expanded="true"] { background: rgba(255, 255, 255, 0.1); }
    button.act.primary { color: #fff; background: var(--accent); }
    button.act.primary:hover { background: var(--accent-hi); }
    button.act.primary:disabled { background: var(--accent); }
    button.act.icon { padding: 0; width: 30px; height: 30px; display: grid; place-items: center; background: none; }
    button.act.icon:hover, button.act.icon[aria-expanded="true"] { background: rgba(255, 255, 255, 0.1); }
    button.act.icon svg { width: 16px; height: 16px; }
    button.act:focus-visible { outline: 2px solid #818cf8; outline-offset: 1px; }

    /* 选项菜单：不常用的设置收在这里，从工具栏右侧向上弹出 */
    .menu {
      position: absolute; right: 12px; bottom: calc(100% + 8px); z-index: 4;
      box-sizing: border-box; width: 264px; max-width: calc(100% - 24px); padding: 6px;
      border-radius: 12px; background: #1d2029; color: var(--text);
      border: 1px solid rgba(255, 255, 255, 0.12); box-shadow: 0 16px 40px rgba(0, 0, 0, 0.55);
      font-size: 12.5px; line-height: 1.4;
      animation: pop 0.12s ease-out;
    }
    .menu .item {
      display: flex; align-items: center; justify-content: space-between; gap: 12px;
      min-height: 38px; box-sizing: border-box; padding: 4px 8px; border-radius: 8px;
    }
    .menu .item .ctl { display: flex; align-items: center; gap: 6px; flex: none; }
    .menu label.item { cursor: pointer; }
    .menu label.item:hover { background: rgba(255, 255, 255, 0.05); }
    .menu .rule { height: 1px; margin: 4px 8px; background: var(--line); }
    .menu button.act { width: 100%; height: 36px; padding: 0 8px; background: none; font-size: 12.5px; }
    .menu button.act:hover { background: rgba(255, 255, 255, 0.08); }
    /* 开关 */
    .menu input.switch {
      all: unset; box-sizing: border-box; flex: none; cursor: pointer; position: relative;
      width: 32px; height: 18px; border-radius: 9px; background: rgba(255, 255, 255, 0.2);
      transition: background-color 0.15s;
    }
    .menu input.switch::after {
      content: ''; position: absolute; left: 2px; top: 2px; width: 14px; height: 14px; border-radius: 50%;
      background: #fff; transition: transform 0.15s;
    }
    .menu input.switch:checked { background: var(--accent); }
    .menu input.switch:checked::after { transform: translateX(14px); }
    .menu input.switch:focus-visible { outline: 2px solid #818cf8; outline-offset: 2px; }

    .stage { position: relative; flex: 1 1 auto; min-height: min(170px, 36vh); display: flex; }
    .body {
      flex: 1 1 auto; min-width: 0; min-height: 0; overflow: auto;
      display: flex; align-items: center; justify-content: center;
      padding: 14px; background: #0e1014;
    }
    /* 看原图时在图的左上角标出来，免得分不清现在看的是哪一版 */
    .tag {
      position: absolute; left: 12px; top: 12px; z-index: 2; pointer-events: none;
      height: 22px; padding: 0 9px; border-radius: 11px; display: inline-flex; align-items: center;
      font-size: 11.5px; font-weight: 500; color: #fff; background: rgba(14, 16, 20, 0.78);
      border: 1px solid rgba(255, 255, 255, 0.16);
    }
    /* 进度、提示、报错：浮在图的下沿正中 */
    .status {
      position: absolute; left: 50%; bottom: 14px; z-index: 2; transform: translateX(-50%);
      box-sizing: border-box; max-width: calc(100% - 28px);
      display: flex; align-items: center; gap: 9px; padding: 7px 14px; border-radius: 18px;
      font-size: 12.5px; line-height: 1.4; color: var(--text);
      background: rgba(24, 27, 35, 0.94); border: 1px solid rgba(255, 255, 255, 0.14);
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
      animation: pop 0.14s ease-out;
    }
    .status.error { border-color: rgba(248, 113, 113, 0.5); }
    .status.error .meta { color: #fecaca; }
    .status .meta { min-width: 0; overflow-wrap: anywhere; }
    .status button.act { height: 24px; padding: 0 10px; border-radius: 12px; }
    .status .spin {
      width: 13px; height: 13px; flex: none; box-sizing: border-box; border-radius: 50%;
      border: 2px solid rgba(255, 255, 255, 0.25); border-top-color: #818cf8;
      animation: turn 0.8s linear infinite;
    }
    @keyframes turn { to { transform: rotate(360deg) } }
    @media (prefers-reduced-motion: reduce) { .status .spin { animation-duration: 2.4s } }
    .status:not(.busy) .spin { display: none; }

    /* 画布尺寸按原图比例预先算好（sizeCanvas），图片还没加载完也先占好位置，
       窗口不会在图片载入后再跳一下。普通图片缩到窗口内；长图只按宽度显示、纵向滚动，
       否则会被高度压成一条，宽度小到看不清 */
    .canvas { position: relative; line-height: 0; flex: none; }
    .canvas img { display: block; width: 100%; height: 100%; }
    /* 换图时新图载入前什么都不显示，不让上一张图露出来 */
    .canvas.loading { background: rgba(255, 255, 255, 0.04); }
    .canvas.loading > * { visibility: hidden; }
    select {
      font: inherit; font-size: 12px; height: 30px; max-width: 160px; padding: 0 6px;
      color: var(--text); background: #20232c; border: 1px solid rgba(255, 255, 255, 0.14); border-radius: 8px;
    }
    select:focus-visible { outline: 2px solid #818cf8; outline-offset: 1px; }
    .menu select { height: 28px; max-width: 124px; }
    /* 长图必须给面板一个明确宽度：面板本来按内容收缩，
       长图的收缩计算会把它挤到很窄（实测只剩 186px）。 */
    .panel.tall { width: min(94vw, 860px); }
    .panel.tall .body { align-items: flex-start; }
    .panel.tall .canvas { width: 100%; }
    input.fill-color {
      width: 28px; height: 28px; padding: 2px; flex: none; cursor: pointer; box-sizing: border-box;
      border: 1px solid rgba(255, 255, 255, 0.14); border-radius: 8px; background: none;
    }
    /* 窄窗口：顶部只留翻页、切换和关闭，底部的按钮只留图标 */
    .head .left { overflow: hidden; }
    @media (max-width: 600px) {
      .panel { min-width: min(94vw, 340px); }
      .head { gap: 6px; padding-left: 10px; }
      .title, .summary { display: none; }
      .tools .group.v button.act:not(.icon) { padding: 0 9px; }
      .tools .group.v button.act span { display: none; }
      .tools select.target { max-width: 120px; }
    }
    .layer { position: absolute; inset: 0; }
    .hide-translation .layer, .picking .layer { display: none; }
    /* 自动识别的结果：按文字形状铺底色、写译文，画在一张与图片等大的画布上 */
    .shapes { position: absolute; inset: 0; pointer-events: none; }
    .shapes canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
    .hide-translation .shapes, .picking .shapes { display: none; }
    /* 上一张 / 下一张：页面上只有一张图时不显示 */
    .nav { gap: 1px; padding: 2px; border-radius: 9px; background: rgba(255, 255, 255, 0.05); }
    .nav .count { font-size: 11.5px; color: var(--dim); min-width: 36px; text-align: center; font-variant-numeric: tabular-nums; }
    .nav button.act.icon { width: 24px; height: 24px; border-radius: 7px; }
    .nav button.act.icon svg { width: 14px; height: 14px; }
    /* 识别、翻译进行中：看结果用的控件先不能点 */
    .panel.working .head .view { opacity: 0.45; pointer-events: none; }
    .panel.working .tools .v { opacity: 0.45; pointer-events: none; }
    /* 识别、翻译进行中：像扫描仪一样，一条亮线在图片上来回扫，后面拖着渐隐的光带；
       已经识别出的形状跟着一明一暗 */
    .panel.working .canvas { overflow: hidden; }
    .panel.working .canvas::before {
      content: ''; position: absolute; inset: 0; z-index: 1; pointer-events: none;
      background: rgba(14, 16, 20, 0.18);
    }
    .panel.working .canvas::after {
      content: ''; position: absolute; left: 0; right: 0; top: 0; height: 22%; z-index: 1; pointer-events: none;
      /* 品牌紫：与划词面板、官网同一组颜色（#6366f1 → #a855f7） */
      background: linear-gradient(to bottom, rgba(99, 102, 241, 0) 0%, rgba(99, 102, 241, 0.26) 78%, rgba(196, 181, 253, 0.98) 98%, rgba(196, 181, 253, 0) 100%);
      filter: drop-shadow(0 0 10px rgba(168, 85, 247, 0.75));
      transform: translateY(-100%);
      animation: scan 1.8s cubic-bezier(0.45, 0, 0.55, 1) infinite;
    }
    @keyframes scan { from { transform: translateY(-100%) } to { transform: translateY(455%) } }
    .panel.working .shapes canvas { animation: glow 1.1s ease-in-out infinite alternate; }
    @keyframes glow { from { opacity: 0.45 } to { opacity: 1 } }
    @media (prefers-reduced-motion: reduce) {
      /* 不扫动：整张图罩一层淡淡的颜色，慢慢明暗 */
      .panel.working .canvas::after {
        height: 100%; transform: none; filter: none; background: rgba(99, 102, 241, 0.18);
        animation: glow 2.4s ease-in-out infinite alternate;
      }
      .panel.working .shapes canvas { animation: none; }
    }
    /* 翻译好的每一段上盖一个看不见的热区：悬停看原文，点一下修改，拖动挪位置 */
    .bubbles { position: absolute; inset: 0; }
    .hide-translation .bubbles, .picking .bubbles, .panel.working .bubbles { display: none; }
    .bubble { position: absolute; box-sizing: border-box; border-radius: 6px; cursor: pointer; touch-action: none; }
    .bubble:hover, .bubble.active { outline: 1.5px dashed #f59e0b; outline-offset: 2px; background: rgba(245, 158, 11, 0.1); }
    .bubble-edit {
      position: absolute; z-index: 3; box-sizing: border-box; width: 290px; max-width: 94%; padding: 10px;
      border-radius: 10px; background: #1b1e26; color: #e9eaee;
      border: 1px solid rgba(255, 255, 255, 0.14); box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5);
      font-size: 12px; line-height: 1.45; text-align: start;
    }
    .bubble-edit .src { max-height: 58px; overflow: auto; margin-bottom: 7px; color: rgba(233, 234, 238, 0.6); user-select: text; overflow-wrap: anywhere; }
    .bubble-edit textarea {
      all: unset; box-sizing: border-box; display: block; width: 100%; min-height: 58px; max-height: 140px; padding: 6px 8px;
      border-radius: 7px; background: #0e1014; border: 1px solid rgba(255, 255, 255, 0.14);
      font-size: 13px; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere; overflow: auto; cursor: text;
    }
    .bubble-edit textarea:focus-visible { outline: 2px solid #818cf8; outline-offset: 1px; }
    .bubble-edit .row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
    .bubble-edit .row .grow { flex: 1 1 auto; }

    .box { position: absolute; box-sizing: border-box; min-width: 22px; min-height: 17px; }
    .box .fill {
      position: absolute; inset: 0;
      /* safe：放不下时只往下溢出，字号适配才量得到溢出了多少（普通居中会往上下两边溢出，
         上面那半既量不到也会被裁掉） */
      display: flex; align-items: safe center; justify-content: safe center;
      padding: 1px 3px; overflow: hidden;
      font: 500 12.5px/1.2 -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
      color: #fff; text-align: center;
      background: rgba(17, 20, 26, 0.82);
      border-radius: 2px;
    }
    ${Picker.STYLE}
    ${Editor.STYLE}`;

  const RECT_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="6" width="16" height="12" rx="1.5"/></svg>';
  const ELLIPSE_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><ellipse cx="12" cy="12" rx="8.5" ry="6.5"/></svg>';
  const ICON = (body) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const PREV_ICON = ICON('<path d="M15 5l-7 7 7 7"/>');
  const NEXT_ICON = ICON('<path d="M9 5l7 7-7 7"/>');
  const PICK_ICON = ICON('<path d="M4 9V6a2 2 0 0 1 2-2h3M15 4h3a2 2 0 0 1 2 2v3M20 15v3a2 2 0 0 1-2 2h-3M9 20H6a2 2 0 0 1-2-2v-3"/>');
  const MORE_ICON = ICON('<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>');
  const SAVE_ICON = ICON('<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>');
  const COPY_ICON = ICON('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>');
  const REDO_ICON = ICON('<path d="M20 11a8 8 0 1 0-2.3 6.3M20 4v7h-7"/>');
  const CLOSE_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" ' +
    'stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';


  let panel = null;
  let imageResult = null;
  let generation = 0;
  let controller = null;
  /** 最近一次右键的图片地址：重试、重新识别用。 */
  let lastSrc = '';

  /**
   * 这个页面里识别、翻译过的图：再次打开直接用，不重新请求（识图按次数限额）。
   * 键是图片地址加尺寸；值是 { shapes, blocks, small, translations: Map<目标语言, 各段> }，
   * 各段上带着用户的手动修改。只在内存里，页面关掉就没了。
   */
  const cache = new Map();
  const CACHE_MAX = 30;
  function cacheKey(grabbed) {
    const src = String(grabbed.display || '');
    const id = src.length > 300 ? `${src.length}:${src.slice(0, 120)}:${src.slice(-120)}` : src;
    return `${grabbed.natural.w}x${grabbed.natural.h}:${id}`;
  }
  /** 这个页面上值得翻译的图片（已经加载、看得见、不是图标），按页面里的先后顺序。 */
  function pageImages() {
    return [...document.querySelectorAll('img')].filter((img) =>
      img.complete && img.naturalWidth >= 160 && img.naturalHeight >= 160 &&
      (img.currentSrc || img.src) && img.getClientRects().length > 0);
  }
  const srcOf = (img) => img.currentSrc || img.src;
  function remember(key, entry) {
    cache.delete(key);
    cache.set(key, entry);
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  }

  function buildPanel() {
    const host = document.createElement('div');
    host.style.cssText =
      'all: initial; position: fixed !important; inset: 0 !important;' +
      'z-index: 2147483647 !important; display: block !important;' +
      'pointer-events: none !important; color-scheme: dark;';
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = PANEL_STYLE;

    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <div class="backdrop"></div>
      <div class="panel" role="dialog" aria-modal="true" aria-label="图片翻译" tabindex="-1">
        <div class="head">
          <div class="left">
            <span class="title">图片翻译</span>
            <div class="group nav" hidden>
              <button class="act icon prev" type="button" title="上一张图（←）" aria-label="上一张图">${PREV_ICON}</button>
              <span class="count"></span>
              <button class="act icon next" type="button" title="下一张图（→）" aria-label="下一张图">${NEXT_ICON}</button>
            </div>
          </div>
          <div class="center">
            <div class="seg view" role="group" aria-label="显示" hidden>
              <button type="button" data-view="translation" aria-pressed="true">译文</button>
              <button type="button" data-view="original" aria-pressed="false">原图</button>
            </div>
            <span class="mode" hidden></span>
          </div>
          <div class="right">
            <span class="summary"></span>
            <button class="act icon close" type="button" title="关闭（Esc）" aria-label="关闭">
              ${CLOSE_ICON}
            </button>
          </div>
        </div>
        <div class="stage">
          <div class="body">
            <div class="canvas"><img alt="" /><div class="layer"></div><div class="shapes"></div><div class="bubbles"></div><div class="pick-layer" hidden></div><div class="edit-layer" hidden></div></div>
          </div>
          <span class="tag" hidden>原图</span>
          <div class="status" hidden>
            <span class="spin" aria-hidden="true"></span>
            <span class="meta" aria-live="polite"></span>
            <button class="act retry" type="button" hidden>重试</button>
          </div>
        </div>
        <div class="tools">
          <div class="group v">
            <select class="target" title="目标语言"></select>
          </div>
          <div class="group p">
            <span class="field">形状</span>
            <div class="seg shape" role="group" aria-label="选区形状">
              <button type="button" data-shape="rect" aria-pressed="true">${RECT_ICON}矩形</button>
              <button type="button" data-shape="ellipse" aria-pressed="false">${ELLIPSE_ICON}圆形</button>
            </div>
          </div>
          <div class="hint p" aria-live="polite"><b></b><span>拖动框内可移动，拖动边框可调整大小；按住 Shift 拖出正方形或正圆</span></div>
          <span class="spacer v"></span>
          <div class="group v">
            <button class="act ghost pick" type="button" title="只翻译框出的区域">${PICK_ICON}<span>框选区域</span></button>
            <button class="act icon more" type="button" title="选项" aria-label="选项" aria-haspopup="true" aria-expanded="false">${MORE_ICON}</button>
            <span class="sep"></span>
            <button class="act copy" type="button" title="复制带译文的图片">${COPY_ICON}<span>复制图片</span></button>
            <button class="act primary save" type="button" title="下载带译文的图片">${SAVE_ICON}<span>下载</span></button>
          </div>
          <div class="group p">
            <button class="act cancel-pick" type="button">取消</button>
            <button class="act primary done-pick" type="button">翻译选区</button>
          </div>
          <div class="menu v" hidden>
            <div class="item">
              <span>译文背景</span>
              <span class="ctl">
                <input class="fill-color" type="color" title="自定义背景色" hidden />
                <select class="fill" title="译文背景">
                  <option value="auto">相近色</option>
                  <option value="dark">深色半透明</option>
                  <option value="white">白色</option>
                  <option value="black">黑色</option>
                  <option value="custom">自定义</option>
                </select>
              </span>
            </div>
            <label class="item direct" hidden title="识别后直接翻译；取消勾选时先显示识别出的文字形状，确认后再点「翻译」">
              <span>直接翻译</span>
              <input class="direct-check switch" type="checkbox" />
            </label>
            <button class="act redo" type="button" title="重新识别并翻译这张图" hidden>${REDO_ICON}<span>重新识别</span></button>
          </div>
        </div>
      </div>`;
    root.append(style);
    while (wrap.firstChild) root.appendChild(wrap.firstChild);
      AITrI18n.localize(root);

    const q = (sel) => root.querySelector(sel);
    panel = {
      host,
      backdrop: q('.backdrop'),
      panel: q('.panel'),
      canvas: q('.canvas'),
      img: q('.canvas img'),
      layer: q('.layer'),
      // 自动识别结果画在这层（panel.shapes 是框选的形状按钮）
      shapeLayer: q('.shapes'),
      pickLayer: q('.pick-layer'),
      editLayer: q('.edit-layer'),
      meta: q('.meta'),
      hint: q('.hint b'),
      hintNote: q('.hint span'),
      target: q('.target'),
      fill: q('.fill'),
      fillColor: q('.fill-color'),
      pick: q('.pick'),
      direct: q('.direct'),
      directCheck: q('.direct-check'),
      shapes: [...root.querySelectorAll('.shape button')],
      shapeValue: 'rect',
      donePick: q('.done-pick'),
      cancelPick: q('.cancel-pick'),
      view: q('.view'),
      viewButtons: [...root.querySelectorAll('.view button')],
      mode: q('.mode'),
      tag: q('.tag'),
      summary: q('.summary'),
      status: q('.status'),
      more: q('.more'),
      menu: q('.menu'),
      exportable: false,
      noteTimer: 0,
      save: q('.save'),
      copy: q('.copy'),
      close: q('.close'),
      open: false,
      picking: false,
      editing: false,
      blocks: [],
      // 自动识别翻译好的各段（按形状覆盖），与 blocks 二选一
      shapeItems: null,
      // 排版前的各段（带用户的手动修改 tweak），shapeItems 由它排出来
      shapeRaw: null,
      bubbles: q('.bubbles'),
      bubbleNodes: [],
      bubbleEditor: null,
      nav: q('.nav'),
      navCount: q('.nav .count'),
      prev: q('.prev'),
      next: q('.next'),
      retry: q('.retry'),
      redo: q('.redo'),
    };
    panel.hintNoteText = panel.hintNote.textContent;
    panel.editor = Editor.create(panel.editLayer, {
      shape: () => panel.shapeValue,
      deleteLabel: t('删除这个形状'),
    });
    // 原图跨域时下载、复制按钮的提示会换掉，留一份原来的
    for (const node of [panel.save, panel.copy]) node.dataset.title = node.title;
    panel.picker = Picker.create(panel.pickLayer, {
      max: Regions.MAX_REGIONS,
      shape: () => panel.shapeValue,
      deleteLabel: t('删除这个选区'),
      onLimit: () => { say(t('最多框选 $1 个区域', [Regions.MAX_REGIONS]), 'note'); },
    });

    panel.target.addEventListener('change', () => {
      if (!imageResult) return;
      // 自动识别的结果换语言只重新翻译，不用重新识别
      if (imageResult.shapes) translateShapes(imageResult, imageResult.shapes, panel.target.value);
      else if (imageResult.merged || imageResult.groups) translateBlocks(imageResult, panel.target.value);
    });
    panel.fill.addEventListener('change', () => {
      panel.fillColor.hidden = panel.fill.value !== 'custom';
      applyFill();
      saveFill();
    });
    panel.fillColor.addEventListener('input', applyFill);
    panel.fillColor.addEventListener('change', saveFill);
    panel.pick.addEventListener('click', () => { toggleMenu(false); setPicking(true); });
    // 自动识别后直接翻译（默认），还是先显示文字形状、点「翻译」再翻译；选择会保存，下次沿用
    panel.directCheck.addEventListener('change', () => {
      const review = !panel.directCheck.checked;
      if (imageResult) imageResult.settings.imageReview = review;
      AITrSettings.patchSettings({ imageReview: review }).catch(() => {});
    });
    for (const button of panel.shapes) {
      button.addEventListener('click', () => {
        setShape(button.dataset.shape);
        if (!imageResult) return;
        imageResult.settings.imageShape = panel.shapeValue;
        AITrSettings.patchSettings({ imageShape: panel.shapeValue }).catch(() => {});
      });
    }
    panel.cancelPick.addEventListener('click', () => {
      // 「先框选」或「先显示形状」打开的窗口还没有任何译文，取消就是关掉
      if (!panel.blocks.length && !panel.shapeItems) { closePanel(); return; }
      generation += 1;
      controller?.abort();
      setBusy(false);
      setPicking(false);
    });
    panel.donePick.addEventListener('click', () => {
      if (!imageResult) return;
      if (panel.editing) { translateEdited(imageResult, panel.editor.shapes); return; }
      const regions = panel.picker.regions;
      if (regions.length) { translateRegions(imageResult, regions); return; }
      // 自动识别的结果已经整张翻译过：一个没框就退出框选
      if (imageResult.shapes && panel.shapeItems) { setPicking(false); return; }
      // 选区全删掉了，或者「先框选」时一个没框：翻译整张图
      if (imageResult.groups || !imageResult.merged) {
        translateWhole(imageResult);
        return;
      }
      say(t('先在图上拖动鼠标框出要翻译的区域'), 'note');
    });
    panel.save.addEventListener('click', () => exportImage(false));
    panel.copy.addEventListener('click', () => exportImage(true));
    panel.close.addEventListener('click', closePanel);
    // 失败后的「重试」沿用已经识别出的形状（识别成功过就只重新翻译）；
    // 结果上的「重新识别」丢掉这张图的缓存，从头再来
    panel.prev.addEventListener('click', () => stepImage(-1));
    panel.next.addEventListener('click', () => stepImage(1));
    panel.retry.addEventListener('click', () => { if (lastSrc) translateImage(lastSrc); });
    panel.redo.addEventListener('click', () => { toggleMenu(false); if (lastSrc) translateImage(lastSrc, { fresh: true }); });
    panel.backdrop.addEventListener('mousedown', closePanel);
    for (const button of panel.viewButtons) {
      button.addEventListener('click', () => {
        panel.canvas.classList.toggle('hide-translation', button.dataset.view === 'original');
        closeBubbleEditor();
        updateView();
      });
    }
    panel.more.addEventListener('click', () => toggleMenu(panel.menu.hidden));
    // 点菜单以外的地方收起菜单
    panel.panel.addEventListener('pointerdown', (event) => {
      if (panel.menu.hidden) return;
      const path = event.composedPath();
      if (!path.includes(panel.menu) && !path.includes(panel.more)) toggleMenu(false);
    });

    (document.body || document.documentElement).appendChild(host);
    return panel;
  }

  function onKeydown(event) {
    // 调整形状时 Delete / Backspace 删掉选中的形状
    if (panel?.editing && (event.key === 'Delete' || event.key === 'Backspace') && panel.editor.removeActive()) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    // 左右方向键翻到页面上的上一张 / 下一张图（正在框选、改译文、操作下拉框时不抢键）
    if (panel?.open && (event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !panel.picking && !panel.bubbleEditor &&
      !event.metaKey && !event.ctrlKey && !event.altKey && !/^(SELECT|TEXTAREA|INPUT)$/.test(event.composedPath?.()[0]?.tagName || '')) {
      if (stepImage(event.key === 'ArrowLeft' ? -1 : 1)) { event.preventDefault(); event.stopPropagation(); }
      return;
    }
    if (event.key === 'Escape' && panel?.open) {
      event.stopPropagation();
      if (!panel.menu.hidden) { toggleMenu(false); panel.more.focus({ preventScroll: true }); return; }
      // 正在改某一段译文：Esc 只收起编辑框
      if (panel.bubbleEditor) { closeBubbleEditor(); return; }
      // 框选时 Esc 只退出框选，不关掉整个窗口
      if (panel.picking) panel.cancelPick.click();
      else closePanel();
    }
  }

  /** 选项菜单的开合。 */
  function toggleMenu(open) {
    if (!panel) return;
    panel.menu.hidden = !open;
    panel.more.setAttribute('aria-expanded', String(Boolean(open)));
  }

  /**
   * 图下沿的提示条。kind：busy 进行中（带转圈）、error 出错、note 几秒后自己消失的提醒，
   * 其余的留到下一次操作。空字符串收起。
   */
  function say(text, kind = '') {
    if (!panel) return;
    clearTimeout(panel.noteTimer);
    const message = String(text || '');
    panel.meta.textContent = message;
    panel.status.hidden = !message;
    panel.status.classList.toggle('busy', kind === 'busy');
    panel.status.classList.toggle('error', kind === 'error');
    panel.retry.hidden = true;
    if (message && kind === 'note') panel.noteTimer = setTimeout(() => say(''), 5000);
  }

  /** 顶部中间：有译文时是「译文 / 原图」切换，框选、调整形状时是模式名；看原图时图上再标一下。 */
  function updateView() {
    if (!panel) return;
    const has = Boolean(panel.blocks.length || panel.shapeItems?.length);
    const original = panel.canvas.classList.contains('hide-translation');
    panel.view.hidden = panel.picking || !has;
    panel.mode.hidden = !panel.picking;
    panel.tag.hidden = panel.picking || !has || !original;
    for (const button of panel.viewButtons) {
      button.setAttribute('aria-pressed', String((button.dataset.view === 'original') === original));
    }
    // 没有译文，或读不到像素（合成不了新图）时不能导出
    for (const node of [panel.save, panel.copy]) node.disabled = !has || !panel.exportable;
  }

  function closePanel() {
    if (!panel) return;
    toggleMenu(false);
    closeBubbleEditor();
    generation += 1;
    controller?.abort();
    hideMask();
    setPicking(false);
    setBusy(false);
    panel.open = false;
    panel.host.style.setProperty('display', 'none', 'important');
    window.removeEventListener('keydown', onKeydown, true);
  }

  /** 框选模式：藏起译文露出原图，换成「翻译选区 / 取消」两个按钮。 */
  function setPicking(on) {
    if (!panel) return;
    panel.picking = on;
    panel.editing = false;
    panel.editLayer.hidden = true;
    panel.donePick.textContent = t('翻译选区');
    panel.hintNote.textContent = panel.hintNoteText;
    // 工具栏两套按钮（看结果 / 框选）跟着 .picking 切换
    panel.panel.classList.toggle('picking', on);
    panel.canvas.classList.toggle('picking', on);
    panel.pickLayer.hidden = !on;
    panel.target.disabled = on;
    if (on) {
      panel.picker.set(imageResult?.regions || []);
      panel.hint.textContent = panel.blocks.length
        ? t('拖动鼠标框出要翻译的区域，可以框多个')
        : t('框出要翻译的区域，可以框多个；不框直接点「翻译选区」就翻译整张图');
      panel.hint.parentElement.title = `${panel.hint.textContent}\n${panel.hint.nextElementSibling.textContent}`;
      panel.mode.textContent = t('框选区域');
      toggleMenu(false);
    }
    say('');
    updateView();
  }

  /**
   * 调整自动识别出的文字形状：和框选共用一套工具栏（形状、提示、取消、确认），
   * 图上换成形状编辑器。
   */
  function setEditing(on, shapes = []) {
    if (!panel) return;
    setPicking(on);
    if (!on) return;
    panel.editing = true;
    panel.pickLayer.hidden = true;
    panel.editLayer.hidden = false;
    panel.editor.set(shapes);
    panel.donePick.textContent = t('翻译');
    panel.mode.textContent = t('调整文字形状');
    panel.hint.textContent = t('检查识别出的文字形状，确认后点「翻译」');
    panel.hintNote.textContent = t('拖动形状可移动；拖动顶点时附近的点跟着动，按住 Alt 只动一个点；双击边线加顶点，双击顶点删掉；空白处拖出新形状；选中后按 Delete 删除');
    panel.hint.parentElement.title = `${panel.hint.textContent}\n${panel.hintNote.textContent}`;
  }

  function setShape(shape) {
    panel.shapeValue = shape === 'ellipse' ? 'ellipse' : 'rect';
    for (const button of panel.shapes) button.setAttribute('aria-pressed', String(button.dataset.shape === panel.shapeValue));
  }

  function setBusy(on) {
    if (!panel) return;
    panel.donePick.disabled = on;
    panel.pickLayer.style.pointerEvents = on ? 'none' : '';
    panel.editLayer.style.pointerEvents = on ? 'none' : '';
  }

  /** 预览的背景色：按选项和每个框采到的相近色重新上色，不用重新采样。 */
  function applyFill() {
    if (!panel) return;
    if (panel.shapeItems) { drawShapeOverlay(); return; }
    const mode = panel.fill.value;
    const custom = panel.fillColor.value;
    panel.layer.querySelectorAll('.box').forEach((node, i) => {
      const color = Render.paint(mode, custom, panel.blocks[i]?.sample);
      const fill = node.querySelector('.fill');
      fill.style.background = color.bg;
      fill.style.color = color.fg;
    });
  }

  function saveFill() {
    if (!imageResult) return;
    const patch = { imageFill: panel.fill.value, imageFillColor: panel.fillColor.value };
    Object.assign(imageResult.settings, patch);
    AITrSettings.patchSettings(patch).catch(() => {});
  }

  /** 按框大小自适应字号：两次测量，不循环逼近。选区按原文字号封顶，不会比原文还大。 */
  function fitText(node) {
    const fill = node.querySelector('.fill');
    const w = node.clientWidth;
    const h = node.clientHeight;
    if (!fill || !w || !h) return;
    const hint = Number(node.dataset.fontMax || 0) * panel.canvas.clientHeight;
    const top = hint > 0 ? Math.max(FONT_MIN, hint) : FONT_MAX;
    const clamp = (v) => Math.min(top, Math.max(FONT_MIN, v));
    let size = clamp(h * 0.62);
    fill.style.fontSize = `${size.toFixed(1)}px`;
    if (fill.scrollWidth > w + 1 || fill.scrollHeight > h + 1) {
      const ratio = Math.min(w / Math.max(1, fill.scrollWidth), h / Math.max(1, fill.scrollHeight));
      fill.style.fontSize = `${clamp(size * ratio * 0.95).toFixed(1)}px`;
    }
  }

  /** 高宽比超过这个值就按长图处理。 */
  const TALL_RATIO = 1.6;

  /**
   * 按原图比例算好画布尺寸，图片载入前就占好位置。
   * 普通图片缩进窗口（宽 94vw、高 94vh，减去边框、内边距、标题栏和工具栏约 130px），不放大；
   * 长图宽度铺满面板，高度按比例，纵向滚动。
   */
  function sizeCanvas() {
    const natural = panel?.natural;
    if (!natural?.w || !natural?.h) return;
    const style = panel.canvas.style;
    style.aspectRatio = `${natural.w} / ${natural.h}`;
    if (panel.canvas.classList.contains('tall')) {
      style.width = '';
      style.height = '';
      return;
    }
    const scale = Math.min(1, (innerWidth * 0.94 - 30) / natural.w, (innerHeight * 0.94 - 130) / natural.h);
    style.width = `${Math.max(1, Math.round(natural.w * scale))}px`;
    style.height = `${Math.max(1, Math.round(natural.h * scale))}px`;
  }
  window.addEventListener('resize', () => { if (panel?.open) sizeCanvas(); }, { signal });

  function openPanel({ grabbed, blocks, meta, targetId, settings }) {
    if (!panel) buildPanel();
    if (!panel.host.isConnected) {
      (document.body || document.documentElement).appendChild(panel.host);
    }
    panel.target.replaceChildren(...AITrSettings.targetList().map((item) => {
      const option = document.createElement('option');
      option.value = item.id; option.textContent = item.label;
      option.selected = item.id === targetId;
      return option;
    }));
    const { natural } = grabbed;
    panel.summary.textContent = meta || '';
    panel.summary.title = meta || '';
    panel.exportable = Boolean(grabbed.ctx);
    setPicking(false);
    setBusy(false);
    const tall = Boolean(natural && natural.h / Math.max(1, natural.w) > TALL_RATIO);
    panel.canvas.classList.toggle('tall', tall);
    panel.panel.classList.toggle('tall', tall);
    panel.natural = natural;
    sizeCanvas();
    // 换了一张图：新图载入前藏起画布里的内容，上一张图不会先露出来
    if (panel.img.getAttribute('src') !== grabbed.display) {
      panel.canvas.classList.add('loading');
      panel.img.removeAttribute('src');
      const src = grabbed.display;
      panel.img.src = src;
      // 等解码完再一起露出来（缓存里的图也要解码）；期间又换了图就不管这次
      const done = () => { if (panel.img.getAttribute('src') === src) panel.canvas.classList.remove('loading'); };
      panel.img.decode().then(done, done);
    }
    panel.canvas.classList.remove('hide-translation');
    panel.shapeLayer.replaceChildren();
    panel.shapeItems = null;
    panel.shapeRaw = null;
    closeBubbleEditor();
    panel.bubbles.replaceChildren();
    panel.bubbleNodes = [];
    setWorking(false);
    updateNav();
    panel.redo.hidden = !imageResult?.shapes;
    // 「直接翻译」只对自动识别有意义
    panel.direct.hidden = !imageResult?.shapes;
    panel.directCheck.checked = !settings.imageReview;
    panel.fill.value = settings.imageFill;
    setShape(settings.imageShape);
    panel.fillColor.value = settings.imageFillColor;
    panel.fillColor.hidden = settings.imageFill !== 'custom';
    // 读不到像素就没法合成新图
    for (const node of [panel.save, panel.copy]) {
      node.title = grabbed.ctx ? node.dataset.title : t('这张图跨域读不到像素，生成不了新图片');
    }

    panel.blocks = blocks.map((item, i) => {
      // 按笔画校正遮盖范围和字号；读不到像素或找不到笔画时退回按框放宽
      const others = blocks.filter((_, j) => j !== i);
      const refined = Render.refineCover(grabbed.ctx, grabbed.width, grabbed.height, item, others);
      const cover = refined?.cover || Render.coverBox(item, natural);
      const sample = grabbed.ctx
        ? Render.sampleAt(grabbed.ctx, {
          x: cover.x * grabbed.width, y: cover.y * grabbed.height,
          w: cover.w * grabbed.width, h: cover.h * grabbed.height,
        }, grabbed.width, grabbed.height)
        : null;
      return { ...item, cover, sample, fontMax: refined?.fontMax ?? item.fontMax };
    });
    panel.layer.replaceChildren(
      ...panel.blocks.map((item) => {
        const node = document.createElement('div');
        node.className = 'box';
        node.style.left = `${item.cover.x * 100}%`;
        node.style.top = `${item.cover.y * 100}%`;
        node.style.width = `${item.cover.w * 100}%`;
        node.style.height = `${item.cover.h * 100}%`;
        if (item.fontMax) node.dataset.fontMax = String(item.fontMax);
        node.title = item.translation;
        const fill = document.createElement('div');
        fill.className = 'fill';
        fill.textContent = item.translation;
        fill.dir = 'auto';
        // 圆形选区：铺底裁成圆，文字收进内接矩形（与导出的图片一致）
        const shaped = Render.overlayShape(item, item.cover, natural);
        if (shaped) {
          fill.style.clipPath = shaped.clipPath;
          fill.style.padding = shaped.padding;
        }
        node.appendChild(fill);
        return node;
      })
    );
    applyFill();
    updateView();

    panel.host.style.setProperty('display', 'block', 'important');
    panel.open = true;
    window.addEventListener('keydown', onKeydown, true);
    panel.panel.focus({ preventScroll: true });

    // 图片要先完成布局，框的像素尺寸才是真的
    const fitAll = () => panel.layer.querySelectorAll('.box').forEach(fitText);
    if (panel.img.complete) requestAnimationFrame(fitAll);
    else panel.img.addEventListener('load', () => requestAnimationFrame(fitAll), { once: true });
  }

  /** 合成带译文的新图，下载或复制到剪贴板。全部在本机完成。 */
  async function exportImage(toClipboard) {
    if (!imageResult || (!panel?.blocks.length && !panel?.shapeItems?.length)) return;
    const { grabbed, targetId } = imageResult;
    const button = toClipboard ? panel.copy : panel.save;
    const caption = button.querySelector('span');
    const label = caption.textContent;
    const flash = (text) => {
      caption.textContent = text;
      setTimeout(() => { caption.textContent = label; }, 1400);
    };
    button.disabled = true;
    try {
      const options = { fill: panel.fill.value, custom: panel.fillColor.value };
      const canvas = panel.shapeItems
        ? Render.renderShapes(grabbed.source, grabbed.natural, panel.shapeItems, options)
        : Render.renderImage(grabbed.source, grabbed.natural, panel.blocks, options);
      const blob = await Render.toBlob(canvas, { forClipboard: toClipboard });
      if (toClipboard) {
        await Render.copy(blob);
        flash(t('已复制'));
      } else {
        Render.download(blob, Render.fileName(grabbed.display, targetId, blob));
        flash(t('已下载'));
      }
    } catch {
      flash(toClipboard ? t('复制失败') : t('生成图片失败'));
    } finally {
      updateView();
    }
  }

  function showFailure(message) {
    if (!mask) return;
    mask.label.textContent = message;
    const current = mask;
    setTimeout(() => { if (mask === current) hideMask(); }, 4500); // 提示可能较长，留够阅读时间
  }

  /** 标题栏的「第几张 / 共几张」和前后按钮。 */
  function updateNav() {
    const list = pageImages();
    const index = list.findIndex((img) => srcOf(img) === lastSrc || img.src === lastSrc);
    panel.nav.hidden = list.length < 2 || index < 0;
    panel.navCount.textContent = `${index + 1} / ${list.length}`;
    panel.prev.disabled = index <= 0;
    panel.next.disabled = index < 0 || index >= list.length - 1;
  }

  /** 翻到页面上的前一张 / 后一张图并翻译（翻译过的直接显示）。到头了返回 false。 */
  function stepImage(delta) {
    const list = pageImages();
    const index = list.findIndex((img) => srcOf(img) === lastSrc || img.src === lastSrc);
    const next = list[index + delta];
    if (index < 0 || !next) return false;
    translateImage(srcOf(next));
    return true;
  }

  /** 进行中：图上有扫描动画，结果上的按钮先不能点。 */
  function setWorking(on) {
    if (on) toggleMenu(false);
    panel?.panel.classList.toggle('working', Boolean(on));
  }

  /** 进度：弹窗开着写在标题栏，否则写在图上的遮罩里。 */
  function progress(text) {
    if (mask) mask.label.textContent = text;
    if (panel?.open) say(text, 'busy');
  }

  /** 失败：弹窗开着时留在标题栏并给出「重试」，否则写在图上的遮罩里。 */
  function fail(message) {
    if (panel?.open) {
      setWorking(false);
      say(message, 'error');
      panel.retry.hidden = false;
    } else showFailure(message);
  }

  /** 弹窗开着时提示写在标题栏，否则写在图上的遮罩里。 */
  function report(message) {
    if (panel?.open) say(message);
    else showFailure(message);
  }

  /* ---------------------------------------------------------- 主流程 */

  /**
   * 翻译当前条目：框选过就是各选区合成的整段，否则是整图识别出的每一行。
   * 成功后才把 result 记为当前结果，失败时弹窗保持原样。
   */
  async function translateBlocks(result, targetId, token = ++generation) {
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    const { grabbed, settings } = result;
    const items = result.groups || result.merged;
    const worth = items.filter((b) => Lang.shouldOffer(b.text));
    if (!worth.length) {
      report(result.groups ? t("选区里没有需要翻译的文字")
        : items.length ? t("图中没有需要翻译的文字") : t("图中没有识别到文字"));
      return;
    }
    if (panel) panel.target.disabled = true;
    const busy = t('正在翻译 $1 段…', [worth.length]);
    if (mask) mask.label.textContent = busy;
    if (panel?.open) say(busy, 'busy');
    try {
      const reply = await AITrRequests.request({
        type: 'translate-batch', texts: worth.map((b) => b.text),
        targetId, providerId: settings.provider, surface: 'image',
      }, { signal });
      if (token !== generation) return;
      if (!reply?.ok) throw new Error(reply?.error || t('翻译失败'));
      const blocks = worth.map((b, i) => ({ ...b, translation: reply.texts[i] || '' }))
        .filter((b) => b.translation && b.translation.trim() !== b.text.trim());
      hideMask();
      result.targetId = targetId;
      // 手动框选的结果：不再是按形状覆盖的那套
      imageResult = { ...result, shapes: null };
      const scope = result.groups ? t('$1 个选区', [result.regions.length]) : '';
      openPanel({ grabbed, blocks, targetId, settings,
        meta: [AITrLanguages.label(targetId), scope, String(blocks.length)].filter(Boolean).join(' · ') });
    } catch (err) {
      if (token !== generation) return;
      if (panel?.open) {
        say(String(err?.message || err), 'error');
        panel.target.value = imageResult?.targetId || settings.target;
      }
      showFailure(String(err?.message || err));
    } finally {
      if (token === generation && panel && !panel.picking) panel.target.disabled = false;
    }
  }

  /**
   * 只识别框出的区域：读得到像素就从原图裁下来拼成一张图识别（更准，也只发一次请求），
   * 读不到就从整图识别结果里挑出落在选区内的。
   */
  async function translateRegions(result, regions) {
    const token = ++generation;
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    const { grabbed, settings } = result;
    setBusy(true);
    say(t('正在识别选区…'), 'busy');
    try {
      const found = grabbed.ctx
        ? await Regions.readRegions({
          source: grabbed.source, natural: grabbed.natural, regions, scaleFor: sendScale,
          onProgress: (i, total) => {
            if (total > 1) say(t('正在识别选区 $1/$2…', [i + 1, total]), 'busy');
          },
          read: async (image, imageSize) => {
            const reply = await AITrRequests.request({ type: 'read-image', image, imageSize,
              providerId: settings.provider }, { signal });
            if (!reply?.ok) throw new Error(reply?.error || t('识别失败'));
            return reply.blocks;
          },
        })
        // 读不到像素：先识别整张图（「先框选」时还没识别过），再挑出选区里的
        : Regions.filterByRegions(result.merged || await recognizeWhole(result, signal, token), regions);
      if (token !== generation) return;
      const groups = Regions.groupByRegion(found, regions);
      const merged = result.merged || (grabbed.ctx ? null : lastLines);
      await translateBlocks({ ...result, merged, regions, groups }, panel.target.value, token);
    } catch (err) {
      if (token === generation && err?.name !== 'AbortError') say(String(err?.message || err), 'error');
    } finally {
      if (token === generation) setBusy(false);
    }
  }

  /** 最近一次整图识别的结果，读不到像素时框选要从这里挑。 */
  let lastLines = null;

  /**
   * 识别整张图（长图分块逐块识别再合并）。进度写在遮罩上，弹窗开着时写在标题栏。
   * 被新的操作打断时返回 null。
   */
  async function recognizeWhole(result, signal, token) {
    const { grabbed, settings } = result;
    const progress = (text) => {
      if (mask) mask.label.textContent = text;
      if (panel?.open) say(text, 'busy');
    };
    const total = grabbed.parts.length;
    const perTile = [];
    for (let i = 0; i < total; i += 1) {
      progress(total > 1 ? t('正在识别 $1/$2…', [i + 1, total]) : t('正在识别图中文字…'));
      const reply = await AITrRequests.request({ type: 'read-image',
        image: grabbed.parts[i].image, imageSize: grabbed.parts[i].size, providerId: settings.provider }, { signal });
      if (token !== generation) return null;
      if (!reply?.ok) {
        throw new Error(grabbed.byUrl
          ? t("这张图取不到（可能是站点防盗链）。可以复制图片后粘贴到「图片翻译」面板")
          : reply?.error || t('识别失败'));
      }
      perTile.push(Tiles.fromSquare(reply.blocks, grabbed.parts[i].frame));
    }
    // 按块识别出的每一块都是一段（一个对话框、一段话），块内换行合成整段再翻译
    lastLines = Tiles.mergeBlocks(perTile, grabbed.plan, grabbed.fullHeight)
      .map((b) => ({ ...b, text: Regions.flatten(b.text) }));
    return lastLines;
  }

  /**
   * 自动识别的第一步：让模型找出值得翻译的文字块（忽略小字），再勾成互不重叠的多边形。
   * 每段文字在哪里由本机的文字检测给出（text-lines.js），与识图同时进行；检测不了、读不全、配不上时，
   * 退回按模型的框找笔画勾形状。长图同样分块识别再合并。被新的操作打断时返回 null。
   * fresh：「重新识别」时不用本机缓存里的识别结果。
   */
  async function detectShapes(result, signal, token, { fresh = false } = {}) {
    const { grabbed, settings } = result;
    // 读不到像素时没有图可以检测
    const locating = grabbed.ctx ? TextLines.find({ grabbed, providerId: settings.provider, fresh,
      request: (message) => AITrRequests.request(message, { signal }) }) : null;
    const total = grabbed.parts.length;
    const perTile = [];
    for (let i = 0; i < total; i += 1) {
      progress(total > 1 ? t('正在找出文字范围 $1/$2…', [i + 1, total]) : t('正在找出图中的文字范围…'));
      const reply = await AITrRequests.request({ type: 'read-image', purpose: settings.imageSfx ? 'regions-sfx' : 'regions', fresh,
        image: grabbed.parts[i].image, imageSize: grabbed.parts[i].size, providerId: settings.provider }, { signal });
      if (token !== generation) return null;
      if (!reply?.ok) {
        throw new Error(grabbed.byUrl
          ? t("这张图取不到（可能是站点防盗链）。可以复制图片后粘贴到「图片翻译」面板")
          : reply?.error || t('识别失败'));
      }
      perTile.push(Tiles.fromSquare(reply.blocks, grabbed.parts[i].frame));
    }
    const blocks = Tiles.mergeBlocks(perTile, grabbed.plan, grabbed.fullHeight);
    progress(t('正在勾出文字形状…'));
    // 只有数字和符号的块（聊天截图里的时间、页码、百分比）不用翻译，也不勾形状、不覆盖
    const words = blocks.filter((b) => Lang.shouldOffer(b.text));
    const located = locating && words.length ? await TextLines.late(locating) : null;
    if (token !== generation) return null;
    // 读不到像素（跨域图）时按原图尺寸退回模型的矩形
    const found = grabbed.ctx
      ? Shapes.placeShapes(grabbed.ctx, grabbed.width, grabbed.height, words, located, grabbed.natural)
      : Shapes.findShapes(null, grabbed.natural.w, grabbed.natural.h, words, grabbed.natural);
    // 识别出的原始文字块留着：读不到像素时，改过的形状要从这里挑文字
    return { ...found, blocks };
  }

  function shapesMeta({ shapes, small }) {
    if (!shapes.length) return t('没有找到需要翻译的文字');
    return [t('找到 $1 处文字', [shapes.length]), small ? t('忽略 $1 处小字', [small]) : '']
      .filter(Boolean).join(' · ');
  }

  /**
   * 按文字形状翻译：每个形状的原文合成一段送去翻译，译文按形状排版后画在图上。
   * 竖排的原文译成中日韩文时译文也竖排。成功后才把结果记为当前结果。
   */
  async function translateShapes(result, shapes, targetId, token = ++generation, { fresh = false } = {}) {
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    const { grabbed, settings } = result;
    // 这张图这个语言翻译过：直接用（上面还带着用户改过的地方）
    const entry = cache.get(result.cacheKey);
    let items = entry?.shapes === shapes ? entry.translations.get(targetId) : null;
    const worth = items ? [] : shapes
      .map((shape) => ({ ...shape, source: Regions.flatten(shape.text) }))
      .filter((shape) => shape.source && Lang.shouldOffer(shape.source));
    if (!items && !worth.length) {
      setWorking(false);
      report(shapes.length ? t("图中没有需要翻译的文字") : t("图中没有识别到文字"));
      return;
    }
    if (panel) panel.target.disabled = true;
    try {
      if (!items) {
        setWorking(true);
        progress(t('正在翻译 $1 段…', [worth.length]));
        const reply = await AITrRequests.request({
          type: 'translate-batch', texts: worth.map((shape) => shape.source), fresh,
          targetId, providerId: settings.provider, surface: 'image',
        }, { signal });
        if (token !== generation) return;
        if (!reply?.ok) throw new Error(reply?.error || t('翻译失败'));
        items = worth
          .map((shape, i) => ({ ...shape, translation: String(reply.texts[i] || '').trim() }))
          .filter((shape) => shape.translation && shape.translation !== shape.source.trim())
          .map((shape) => ({ ...shape, sample: sampleShape(grabbed, shape.bounds),
            // 底色是渐变时记下两头的颜色，铺底色时照着过渡
            gradient: grabbed.ctx && !shape.sfx ? Render.gradientAt(grabbed.ctx, {
              x: shape.bounds.x * grabbed.width, y: shape.bounds.y * grabbed.height,
              w: shape.bounds.w * grabbed.width, h: shape.bounds.h * grabbed.height,
            }, grabbed.width, grabbed.height, shape.background) : null }));
        if (entry?.shapes === shapes) entry.translations.set(targetId, items);
      }
      hideMask();
      imageResult = { ...result, shapes, targetId, regions: null, groups: null };
      openPanel({ grabbed, blocks: [], targetId, settings,
        meta: [AITrLanguages.label(targetId), String(items.length)].join(' · ') });
      panel.shapeRaw = items;
      relayout();
    } catch (err) {
      if (token !== generation) return;
      if (panel?.open) panel.target.value = imageResult?.targetId || settings.target;
      fail(String(err?.message || err));
    } finally {
      if (token === generation && panel && !panel.picking) panel.target.disabled = false;
    }
  }

  /** 识别出形状、译文还没回来时：先把形状勾在图上，让人看到识别到了哪些文字。 */
  function drawShapePreview(shapes) {
    if (!panel?.open || !imageResult) return;
    const { natural } = imageResult.grabbed;
    const scale = Math.min(1, 2400 / Math.max(natural.w, natural.h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(natural.w * scale));
    canvas.height = Math.max(1, Math.round(natural.h * scale));
    const ctx = canvas.getContext('2d');
    ctx.lineWidth = Math.max(2, canvas.width / 500);
    ctx.lineJoin = 'round';
    // 进行中的提示都用品牌紫，和扫描线一致
    ctx.strokeStyle = '#818cf8';
    ctx.fillStyle = 'rgba(129, 140, 248, 0.2)';
    for (const shape of shapes) {
      ctx.beginPath();
      for (const poly of shape.polygons) {
        poly.forEach(([x, y], i) => ctx[i ? 'lineTo' : 'moveTo'](x * canvas.width, y * canvas.height));
        ctx.closePath();
      }
      ctx.fill();
      ctx.stroke();
    }
    panel.shapeLayer.replaceChildren(canvas);
  }

  /** 按各段现在的内容（含用户的修改）重新排版、重画，热区跟着挪。 */
  function relayout() {
    if (!panel?.shapeRaw || !imageResult) return;
    panel.shapeItems = Render.layoutShapes(panel.shapeRaw, imageResult.grabbed.natural, imageResult.targetId);
    drawShapeOverlay();
    placeBubbles();
    updateView();
  }

  /** 每一段的热区：盖住它的底色和译文两块范围。数量变了才重建，拖动中不能换节点。 */
  function placeBubbles() {
    const items = panel.shapeItems || [];
    const { natural } = imageResult.grabbed;
    if (panel.bubbleNodes.length !== items.length) {
      panel.bubbleNodes = items.map((_, index) => {
        const node = document.createElement('div');
        node.className = 'bubble';
        node.addEventListener('pointerdown', (event) => dragBubble(event, index, node));
        return node;
      });
      panel.bubbles.replaceChildren(...panel.bubbleNodes);
    }
    items.forEach((item, i) => {
      const { box } = item.layout;
      const x0 = Math.min(item.bounds.x, box.x / natural.w);
      const y0 = Math.min(item.bounds.y, box.y / natural.h);
      const x1 = Math.max(item.bounds.x + item.bounds.w, (box.x + box.w) / natural.w);
      const y1 = Math.max(item.bounds.y + item.bounds.h, (box.y + box.h) / natural.h);
      const node = panel.bubbleNodes[i];
      node.style.left = `${x0 * 100}%`;
      node.style.top = `${y0 * 100}%`;
      node.style.width = `${(x1 - x0) * 100}%`;
      node.style.height = `${(y1 - y0) * 100}%`;
      node.title = `${item.source}\n${t('点一下修改这段译文，拖动可以挪位置')}`;
      node.classList.toggle('active', panel.bubbleEditor?.index === i);
    });
  }

  /** 按住一段拖动是挪译文的位置；没拖动就松开是打开编辑框。 */
  function dragBubble(event, index, node) {
    if (event.button !== 0) return;
    event.preventDefault();
    const raw = panel.shapeRaw[index];
    const rect = panel.canvas.getBoundingClientRect();
    const start = { x: event.clientX, y: event.clientY, dx: raw.tweak?.dx || 0, dy: raw.tweak?.dy || 0 };
    let moved = false;
    let frame = 0;
    node.setPointerCapture(event.pointerId);
    const move = (ev) => {
      const mx = ev.clientX - start.x;
      const my = ev.clientY - start.y;
      if (!moved && Math.hypot(mx, my) < 4) return;
      moved = true;
      raw.tweak = { ...raw.tweak, dx: start.dx + mx / Math.max(1, rect.width), dy: start.dy + my / Math.max(1, rect.height) };
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; relayout(); });
    };
    const end = () => {
      node.removeEventListener('pointermove', move);
      node.removeEventListener('pointerup', end);
      node.removeEventListener('pointercancel', end);
      if (moved) relayout();
      else openBubbleEditor(index);
    };
    node.addEventListener('pointermove', move);
    node.addEventListener('pointerup', end);
    node.addEventListener('pointercancel', end);
  }

  function closeBubbleEditor() {
    if (!panel?.bubbleEditor) return;
    panel.bubbleEditor.node.remove();
    panel.bubbleEditor = null;
    panel.bubbleNodes.forEach((node) => node.classList.remove('active'));
  }

  /** 修改一段译文：改文字、调字号、只重新翻译这一段、还原。改动随手生效，并记在这张图的缓存里。 */
  function openBubbleEditor(index) {
    closeBubbleEditor();
    const raw = panel.shapeRaw?.[index];
    if (!raw) return;
    const node = document.createElement('div');
    node.className = 'bubble-edit';
    const source = document.createElement('div');
    source.className = 'src';
    source.textContent = raw.source;
    const input = document.createElement('textarea');
    input.dir = 'auto';
    input.setAttribute('aria-label', t('译文'));
    input.value = raw.tweak?.text ?? raw.translation;
    // 宿主网页常有全局快捷键，打字不能漏出去；Esc 留给弹窗自己处理
    for (const type of ['keydown', 'keyup', 'keypress']) {
      input.addEventListener(type, (event) => { if (event.key !== 'Escape') event.stopPropagation(); });
    }
    const button = (label, title, handler, primary = false) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = primary ? 'act primary' : 'act';
      b.textContent = label;
      if (title) { b.title = title; b.setAttribute('aria-label', title); }
      b.addEventListener('click', handler);
      return b;
    };
    const apply = (patch) => {
      raw.tweak = { ...raw.tweak, ...patch };
      if (raw.tweak.text === raw.translation) delete raw.tweak.text;
      relayout();
    };
    input.addEventListener('input', () => apply({ text: input.value }));
    const resize = (factor) => apply({ scale: Math.min(3, Math.max(0.4, (raw.tweak?.scale || 1) * factor)) });
    const again = button(t('重新翻译'), t('只重新翻译这一段'), async () => {
      again.disabled = true;
      try {
        const reply = await AITrRequests.request({ type: 'translate-batch', texts: [raw.source], fresh: true,
          targetId: imageResult.targetId, providerId: imageResult.settings.provider, surface: 'image' });
        if (!reply?.ok) throw new Error(reply?.error || t('翻译失败'));
        const text = String(reply.texts[0] || '').trim();
        if (text && panel.bubbleEditor?.node === node) {
          raw.translation = text;
          input.value = text;
          apply({ text });
        }
      } catch (err) {
        if (panel?.open) say(String(err?.message || err), 'error');
      } finally {
        again.disabled = false;
      }
    });
    const row = document.createElement('div');
    row.className = 'row';
    const grow = document.createElement('span');
    grow.className = 'grow';
    row.append(
      button('A−', t('缩小字号'), () => resize(1 / 1.12)),
      button('A+', t('放大字号'), () => resize(1.12)),
      again,
      button(t('还原'), t('撤销对这一段的修改'), () => { delete raw.tweak; input.value = raw.translation; relayout(); }),
      grow,
      button(t('完成'), '', closeBubbleEditor, true),
    );
    node.append(source, input, row);
    // 放在这一段的下面；靠近底部时放到上面
    const hot = panel.bubbleNodes[index];
    const canvas = panel.canvas.getBoundingClientRect();
    const box = hot.getBoundingClientRect();
    const left = Math.min(Math.max(0, box.left - canvas.left), Math.max(0, canvas.width - 290));
    node.style.left = `${left}px`;
    if (box.bottom - canvas.top > canvas.height * 0.62) node.style.bottom = `${canvas.bottom - box.top + 8}px`;
    else node.style.top = `${box.bottom - canvas.top + 8}px`;
    node.addEventListener('pointerdown', (event) => event.stopPropagation());
    panel.canvas.appendChild(node);
    panel.bubbleEditor = { node, index };
    hot.classList.add('active');
    input.focus({ preventScroll: true });
  }

  /** 形状周围的相近色（读不到像素时为 null，按深色半透明铺）。 */
  function sampleShape(grabbed, bounds) {
    if (!grabbed.ctx || !bounds) return null;
    const { width, height } = grabbed;
    return Render.sampleAt(grabbed.ctx, {
      x: bounds.x * width, y: bounds.y * height, w: bounds.w * width, h: bounds.h * height,
    }, width, height);
  }

  /** 把按形状排好的译文画到图片上方的画布里；换背景色时重画。 */
  function drawShapeOverlay() {
    if (!panel?.shapeItems || !imageResult) return;
    const { natural } = imageResult.grabbed;
    // 预览画布不必比原图大，也不必太大：长边最多 2400 像素，按比例缩放
    const scale = Math.min(1, 2400 / Math.max(natural.w, natural.h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(natural.w * scale));
    canvas.height = Math.max(1, Math.round(natural.h * scale));
    Render.drawShapes(canvas.getContext('2d'), panel.shapeItems, scale,
      { fill: panel.fill.value, custom: panel.fillColor.value });
    panel.shapeLayer.replaceChildren(canvas);
  }

  /**
   * 用户调整过形状后翻译：没动过的形状直接用识别出的原文；改过、新画的形状
   * 按新形状裁图重新识别（读不到像素时从整图识别结果里挑中心落在形状里的）。
   */
  async function translateEdited(result, edited) {
    const token = ++generation;
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    const { grabbed, settings } = result;
    const changed = edited.filter((shape) => shape.dirty || !shape.text);
    setBusy(true);
    try {
      let filled = edited.map((shape) => ({ ...shape, bounds: Editor.boundsOf(shape.polygons) }));
      if (changed.length) {
        say(t('正在识别改动过的形状…'), 'busy');
        const regions = changed.map((shape) => ({ ...Editor.boundsOf(shape.polygons), shape: 'polygon', polygons: shape.polygons }));
        const found = grabbed.ctx
          ? await Regions.readRegions({
            source: grabbed.source, natural: grabbed.natural, regions, scaleFor: sendScale,
            read: async (image, imageSize) => {
              const reply = await AITrRequests.request({ type: 'read-image', image, imageSize,
                providerId: settings.provider }, { signal });
              if (!reply?.ok) throw new Error(reply?.error || t('识别失败'));
              return reply.blocks;
            },
          })
          : Regions.filterByRegions(result.blocks || [], regions);
        if (token !== generation) return;
        const groups = Regions.groupByRegion(found, regions);
        // 量不出字号（形状里没有清楚的笔画）时，按其他形状的字号中位数
        const known = filled.filter((shape) => !shape.dirty && shape.glyph > 0).map((shape) => shape.glyph).sort((a, b) => a - b);
        const typical = known.length ? known[known.length >> 1] : 0.025;
        filled = filled.map((shape) => {
          const k = edited.findIndex((s) => s.id === shape.id);
          const index = changed.findIndex((s) => s.id === edited[k].id);
          if (index < 0) return shape;
          const group = groups.find((g) => g.region === index);
          const glyph = Shapes.measureGlyph(grabbed.ctx, grabbed.width, grabbed.height, shape.bounds) || shape.glyph || typical;
          return { ...shape, text: group?.text || '', vertical: group ? group.vertical : Boolean(shape.vertical), glyph };
        });
      }
      const shapes = filled.filter((shape) => String(shape.text || '').trim())
        .map(({ dirty, created, ...shape }) => shape);
      // 形状改过了：这张图的缓存换成新的形状，旧译文作废
      if (result.cacheKey) remember(result.cacheKey, { shapes, blocks: result.blocks || [], small: 0, translations: new Map() });
      await translateShapes({ ...result, shapes }, shapes, panel.target.value, token);
    } catch (err) {
      if (token === generation && err?.name !== 'AbortError') say(String(err?.message || err), 'error');
    } finally {
      if (token === generation) setBusy(false);
    }
  }

  /** 弹窗里翻译整张图：识别过就直接用，「先框选」时还没识别就先识别。 */
  async function translateWhole(result) {
    const base = { ...result, regions: null, groups: null };
    if (base.merged) {
      translateBlocks(base, panel.target.value);
      return;
    }
    const token = ++generation;
    controller?.abort();
    controller = new AbortController();
    setBusy(true);
    try {
      const merged = await recognizeWhole(base, controller.signal, token);
      if (!merged || token !== generation) return;
      await translateBlocks({ ...base, merged }, panel.target.value, token);
    } catch (err) {
      if (token === generation && err?.name !== 'AbortError') say(String(err?.message || err), 'error');
    } finally {
      if (token === generation) setBusy(false);
    }
  }

  /**
   * 右键翻译图片：按设置里的默认入口，自动识别并翻译，或先打开窗口让用户框选。
   * 自动识别时一读到图就打开窗口：先显示原图，识别完勾出文字形状，译文回来再盖上去。
   * @param {{fresh?: boolean}} [options] fresh：不用这张图的缓存，重新识别
   */
  async function translateImage(srcUrl, { fresh = false } = {}) {
    const img = findImage(srcUrl);
    if (!img) return;
    lastSrc = srcUrl;
    const token = ++generation;
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    const settings = await AITrSettings.loadSettings();
    if (token !== generation) return;
    showMask(img, t("正在读取图片…"));
    lastLines = null;
    try {
      const grabbed = await grabImage(img);
      if (token !== generation) return;
      if (!grabbed) { showFailure(t("这张图还没加载完")); return; }
      const result = { grabbed, merged: null, settings, regions: null, groups: null, targetId: settings.target };
      hideMask();
      if (settings.imageMode === 'select') {
        // 先框选：直接打开窗口露出原图，用户框完再识别，不白识别整张图
        imageResult = result;
        openPanel({ grabbed, blocks: [], targetId: settings.target, settings, meta: '' });
        setPicking(true);
        return;
      }
      // 自动识别：先找出各段文字并按笔画勾成互不重叠的形状，再按形状翻译、覆盖
      // 开没开「翻译音效字」识别结果不一样，分开缓存
      const key = `${settings.imageSfx ? 'sfx:' : ''}${cacheKey(grabbed)}`;
      if (fresh) cache.delete(key);
      let found = cache.get(key);
      const base = { ...result, cacheKey: key };
      imageResult = { ...base, shapes: found?.shapes || [], blocks: found?.blocks || [] };
      openPanel({ grabbed, blocks: [], targetId: settings.target, settings, meta: '' });
      if (!found) {
        setWorking(true);
        const seen = await detectShapes(result, signal, token, { fresh });
        if (!seen) return;
        found = { shapes: seen.shapes, blocks: seen.blocks, small: seen.small, translations: new Map() };
        remember(key, found);
      }
      const detected = { ...base, shapes: found.shapes, blocks: found.blocks };
      if (!found.shapes.length) { fail(t("图中没有识别到文字")); return; }
      if (settings.imageReview && !found.translations.has(settings.target)) {
        // 没勾「直接翻译」：用户检查、调整形状后再点「翻译」
        imageResult = detected;
        openPanel({ grabbed, blocks: [], targetId: settings.target, settings, meta: shapesMeta(found) });
        setEditing(true, found.shapes);
        return;
      }
      imageResult = detected;
      if (!found.translations.has(settings.target)) drawShapePreview(found.shapes);
      await translateShapes(detected, found.shapes, settings.target, token, { fresh });
    } catch (err) {
      if (token === generation) fail(String(err?.message || err));
    }
  }

  onRetire(() => {
    closePanel();
    panel?.host.remove();
  });

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type !== 'translate-image') return false;
    translateImage(message.srcUrl);
    return false;
  });
})();
