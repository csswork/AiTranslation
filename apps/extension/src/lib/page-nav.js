/**
 * 扩展页面共用的导航（规范见 docs/extension/page-style.md）：
 *   - 顶栏 Logo 左边的汉堡按钮，打开列出全部页面的菜单；在同一个标签页（或侧边栏）里跳转，不开新窗口。
 *   - 浏览器侧边栏（Chrome 的 chrome.sidePanel）：在标签页里可以「在侧边栏打开」当前页面，在侧边栏里可以「在新标签页打开」。
 *   - 窄屏（侧边栏一般 320–500px 宽）：左侧记录列表收成顶部一行，点开再展开；带 data-narrow-collapse 的 <details> 默认收起。
 * 页面要先引入 lib/i18n.js，顶栏是 #bar。样式在 lib/page-nav.css。与 lang.js 一样不能使用 import / export。
 */
(() => {
  if (globalThis.AITrNav) return;
  const t = (...args) => globalThis.AITrI18n?.t(...args) ?? args[0];
  const NARROW = matchMedia('(max-width: 760px)');
  const svg = (paths) => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
  /** 全部独立页面；label 在菜单打开时再翻译。新增页面时在这里、设置页「常用页面」和扩展弹窗一并加上。 */
  const PAGES = [
    { path: 'src/reader/reader.html', label: () => t("双语阅读"), icon: svg('<path d="M3 5.5c3-1.2 6-1.2 9 .8 3-2 6-2 9-.8v13c-3-1.2-6-1.2-9 .8-3-2-6-2-9-.8z" /><path d="M12 6.3v13" />') },
    { path: 'src/translate/translate.html', label: () => t("翻译面板"), icon: svg('<path d="M4 5h16v11H8l-4 4z" /><path d="M8 9h8M8 12h5" />') },
    { path: 'src/pdf/pdf.html', label: () => t("PDF 翻译"), icon: svg('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6M8 13h8M8 17h5" />') },
    { path: 'src/image/image.html', label: () => t("图片翻译"), icon: svg('<rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="2" /><path d="m21 16-5-5-9 9" />') },
    // 整份视频翻译要 offscreen 文档，Firefox 没有
    { path: 'src/videos/videos.html', label: () => t("视频翻译"), icon: svg('<rect x="3" y="5" width="18" height="14" rx="2" /><path d="m10 9 5 3-5 3z" />'), needs: () => Boolean(chrome.offscreen) },
    { path: 'src/manage/manage.html', label: () => t("元素翻译规则"), icon: svg('<path d="M4 6h16M4 12h10M4 18h7" /><circle cx="18" cy="16" r="3" />') },
    { path: 'src/options/options.html', label: () => t("设置"), icon: svg('<circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />') },
  ];
  const here = location.pathname.replace(/^\//, '');

  /**
   * 在哪里：标签页里 tabs.getCurrent 给出标签页，侧边栏里没有标签页。
   * windowId 先取好：sidePanel.open 必须在点击的同一个调用栈里，等不了异步。
   */
  const where = { tab: null, windowId: null, ready: false };
  Promise.resolve()
    .then(() => chrome.tabs?.getCurrent?.())
    .then((tab) => { where.tab = tab || null; return chrome.windows?.getCurrent?.(); })
    .then((win) => { where.windowId = win?.id ?? null; })
    .catch(() => {})
    .finally(() => { where.ready = true; });
  const canPanel = () => Boolean(chrome.sidePanel?.open);
  const inPanel = () => where.ready && !where.tab && canPanel();

  /** 在侧边栏打开当前页面（Chrome）：设成侧边栏的页面，再在这个窗口打开。 */
  function openInPanel() {
    if (!canPanel() || where.windowId == null) return;
    const path = `${here}${location.search}${location.hash}`;
    chrome.sidePanel.setOptions({ path, enabled: true }).catch(() => {});
    chrome.sidePanel.open({ windowId: where.windowId }).catch(() => {});
  }

  function openInTab() {
    chrome.tabs.create({ url: location.href });
  }

  /* ---------------------------------------------------------------- 汉堡菜单 */

  let toggle = null;
  let menu = null;

  function buildMenu() {
    const box = document.createElement('div');
    box.className = 'nav-menu';
    box.id = 'navMenu';
    box.setAttribute('role', 'menu');
    box.setAttribute('aria-label', t("页面"));
    for (const page of PAGES) {
      if (page.needs && !page.needs()) continue;
      const link = document.createElement('a');
      link.href = chrome.runtime.getURL(page.path);
      link.setAttribute('role', 'menuitem');
      link.innerHTML = page.icon;
      const label = document.createElement('span');
      label.textContent = page.label();
      link.append(label);
      if (here === page.path) link.setAttribute('aria-current', 'page');
      box.append(link);
    }
    // 明暗：窄屏时顶栏的明暗按钮收进这里（宽屏两处都能用）
    const Look = globalThis.AITrLook;
    const lookLabel = () => ({ system: t("外观：跟随系统"), light: t("外观：浅色"), dark: t("外观：深色") }[Look.get().scheme]);
    if (Look) {
      box.append(document.createElement('hr'));
      const item = document.createElement('button');
      item.type = 'button';
      item.setAttribute('role', 'menuitem');
      item.innerHTML = svg('<circle cx="12" cy="12" r="7.5" /><path d="M12 4.5v15" />');
      const label = Object.assign(document.createElement('span'), { textContent: lookLabel() });
      item.append(label);
      item.addEventListener('click', async (event) => {
        event.stopPropagation(); // 菜单留着，连点几下换到想要的
        await Look.nextScheme();
        label.textContent = lookLabel();
      });
      box.append(item);
    }
    if (canPanel() && where.ready) {
      if (!Look) box.append(document.createElement('hr'));
      const item = document.createElement('button');
      item.type = 'button';
      item.setAttribute('role', 'menuitem');
      if (inPanel()) {
        item.innerHTML = svg('<path d="M14 4h6v6M20 4l-8 8M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />');
        item.append(Object.assign(document.createElement('span'), { textContent: t("在新标签页打开") }));
        item.addEventListener('click', () => { close(); openInTab(); });
      } else {
        item.innerHTML = svg('<rect x="3" y="4" width="18" height="16" rx="2" /><path d="M15 4v16" />');
        item.append(Object.assign(document.createElement('span'), { textContent: t("在侧边栏打开") }));
        item.addEventListener('click', () => { close(); openInPanel(); });
      }
      box.append(item);
    }
    return box;
  }

  function open() {
    menu?.remove();
    menu = buildMenu();
    document.body.append(menu);
    toggle.setAttribute('aria-expanded', 'true');
    (menu.querySelector('[aria-current]') || menu.querySelector('a'))?.focus({ preventScroll: true });
  }

  function close() {
    if (!menu) return;
    menu.remove();
    menu = null;
    toggle.setAttribute('aria-expanded', 'false');
  }

  function mountToggle() {
    const bar = document.getElementById('bar');
    if (!bar || bar.querySelector('.nav-toggle')) return;
    toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'nav-toggle';
    toggle.setAttribute('aria-haspopup', 'menu');
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-controls', 'navMenu');
    toggle.innerHTML = svg('<path d="M4 7h16M4 12h16M4 17h16" />');
    const label = () => { toggle.title = t("全部页面"); toggle.setAttribute('aria-label', toggle.title); };
    label();
    globalThis.AITrI18n?.ready?.then(label);
    globalThis.AITrI18n?.onChange?.(label);
    toggle.addEventListener('click', (event) => {
      event.stopPropagation();
      if (menu) close(); else open();
    });
    bar.prepend(toggle);
  }

  document.addEventListener('click', (event) => {
    if (menu && !menu.contains(event.target)) close();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !menu) return;
    event.stopPropagation();
    close();
    toggle.focus();
  }, true);

  /* ---------------------------------------------------------------- 窄屏 */

  /** 左侧记录列表：窄屏时收成顶部一行「列表名 · 条数」，点开展开；选了一条就收起。 */
  function mountSide() {
    const side = document.querySelector('.side');
    if (!side || side.querySelector('.side-toggle')) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'side-toggle';
    const text = document.createElement('span');
    const count = document.createElement('span');
    count.className = 'side-toggle-count';
    button.append(text, count, Object.assign(document.createElement('span'), { className: 'side-toggle-caret', ariaHidden: 'true' }));
    side.prepend(button);
    // 只在文字真的变了时才写：这一行也在 side 里，写了会再触发下面的 MutationObserver
    const put = (node, value) => { if (node.textContent !== value) node.textContent = value; };
    const render = () => {
      put(text, side.getAttribute('aria-label') || '');
      put(count, [...side.querySelectorAll('.total')].map((node) => node.textContent).filter(Boolean).join(' · '));
      const expanded = String(!side.classList.contains('collapsed'));
      if (button.getAttribute('aria-expanded') !== expanded) button.setAttribute('aria-expanded', expanded);
    };
    const set = (collapsed) => { side.classList.toggle('collapsed', collapsed); render(); };
    button.addEventListener('click', () => set(!side.classList.contains('collapsed')));
    side.addEventListener('click', (event) => {
      if (NARROW.matches && event.target.closest('.item-open')) set(true);
    });
    new MutationObserver(render).observe(side, { subtree: true, childList: true, characterData: true });
    set(NARROW.matches);
    NARROW.addEventListener('change', () => set(NARROW.matches));
  }

  /** 带 data-narrow-collapse 的 <details>：宽屏一直展开（标题行藏起来），窄屏默认收起。 */
  function mountDetails() {
    const sync = () => {
      for (const box of document.querySelectorAll('details[data-narrow-collapse]')) box.open = !NARROW.matches;
    };
    sync();
    NARROW.addEventListener('change', sync);
  }

  function mount() {
    mountToggle();
    mountSide();
    mountDetails();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, { once: true });
  else mount();

  globalThis.AITrNav = { PAGES, openInPanel, openInTab, inPanel };
})();
