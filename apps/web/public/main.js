/**
 * 宣传站脚本。
 *
 * 一条原则：不监听 scroll。视差交给 CSS 滚动驱动动画（跑在合成器线程上），
 * 翻页是 CSS Scroll Snap。这里剩下的四件事全部用 IntersectionObserver，主线程只在状态真正变化时才醒一下。
 *
 *   1. 导航吸顶状态 —— 顶部一个哨兵离开视口就给 .nav 打标记
 *   2. 演示视频 —— 离视口一屏时才创建 <video>，大半进入视口才从头播放，离开或切走标签页就暂停；
 *      文件还没放进来就静默留住占位层，不出现破图
 *   3. 全屏分页 —— 右侧圆点与导航高亮跟着当前屏走
 *   4. 淡入兜底 —— 浏览器不支持 animation-timeline: view() 时才接手
 *
 * 另外有安装按钮：装不了 Chrome 扩展的浏览器改去安装说明；
 * 账户入口：载入、切回页面及扩展通知时核对用户端的登录状态；
 * 配色切换：只在点击按钮、或系统切换明暗时才运行；
 * 语言菜单：把 lang.js 画出的 <select> 换成带动画的弹出菜单；
 * 以及首屏示意图的译文逐段流出：载入时跑一次，几秒后就结束。
 */
(() => {
  'use strict';

  const reduceMotion =
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const hasIO = 'IntersectionObserver' in window;

  /* ------------------------------------------------------------ 导航吸顶 */

  const nav = document.querySelector('.nav');
  const sentinel = document.querySelector('[data-nav-sentinel]');
  if (nav && sentinel && hasIO) {
    new IntersectionObserver(
      ([entry]) => {
        nav.dataset.stuck = entry.isIntersecting ? 'false' : 'true';
      },
      { threshold: 0 },
    ).observe(sentinel);
  }

  /* ------------------------------------------------------------ 安装按钮 */

  /*
   * 网页无法替用户安装扩展（Chrome 2018 年起取消了站外内联安装），只能把人送到 Chrome 应用商店详情页，
   * 由用户自己点「添加至 Chrome」。首屏按钮在 HTML 里默认就指向商店（没有脚本也能用），这里只处理例外：
   * Safari 等装不了扩展，手机上的浏览器也不支持（Firefox 版只上架桌面）——这些情况改为跳到页面下方的
   * 安装说明，并在按钮下方提示换用电脑上的 Chrome、Edge、Firefox 或其他 Chromium 内核浏览器。
   * Edge 与 Firefox 有各自的商店，按钮改指向那里（data-edge-href、data-firefox-href）。
   */
  const isChromium = (() => {
    const brands = navigator.userAgentData && navigator.userAgentData.brands;
    if (brands && brands.length) return brands.some((b) => /Chromium|Google Chrome|Microsoft Edge/.test(b.brand));
    return /\b(Chrome|Chromium|CriOS|Edg)\//.test(navigator.userAgent) && !/\bFirefox\//.test(navigator.userAgent);
  })();
  const isMobile = (navigator.userAgentData && navigator.userAgentData.mobile) || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  const isFirefox = /\bFirefox\//.test(navigator.userAgent);
  const isEdge = (() => {
    const brands = navigator.userAgentData && navigator.userAgentData.brands;
    if (brands && brands.length) return brands.some((b) => /Microsoft Edge/.test(b.brand));
    return /\bEdg\//.test(navigator.userAgent);
  })();

  // Edge 也上架了自己的加载项商店：Edge 用户直接去那里，按钮文字换成「安装到 Edge」
  if (isEdge && !isMobile) {
    document.querySelectorAll('[data-install][data-edge-href]').forEach((button) => {
      button.href = button.dataset.edgeHref;
      button.querySelectorAll('[data-for-browser]').forEach((label) => { label.hidden = label.dataset.forBrowser !== 'edge'; });
    });
  }

  // Firefox 桌面版：按钮改指向 Firefox 附加组件商店，文字换成「安装到 Firefox」
  if (isFirefox && !isMobile) {
    document.querySelectorAll('[data-install][data-firefox-href]').forEach((button) => {
      button.href = button.dataset.firefoxHref;
      button.querySelectorAll('[data-for-browser]').forEach((label) => { label.hidden = label.dataset.forBrowser !== 'firefox'; });
    });
  }

  if (!(isChromium || isFirefox) || isMobile) {
    document.querySelectorAll('[data-install]').forEach((button) => {
      // 首页有安装说明就跳过去，其他页面去单独的安装页（同一语言）
      button.href = document.getElementById('install') ? '#install' : 'install.html';
      button.removeAttribute('target');
      button.removeAttribute('rel');
    });
    const installNote = document.querySelector('[data-install-note]');
    if (installNote) installNote.hidden = false;

    // 手机或其他浏览器装不了：给一个「复制本页链接」，方便回到电脑上的 Chrome / Edge / Firefox 打开
    const copyLink = document.querySelector('[data-copy-link]');
    if (copyLink && navigator.clipboard) {
      const show = (state) => {
        copyLink.querySelectorAll('[data-copy-state]').forEach((label) => { label.hidden = label.dataset.copyState !== state; });
      };
      copyLink.hidden = false;
      copyLink.addEventListener('click', () => {
        navigator.clipboard.writeText(location.href.split('#')[0]).then(() => {
          show('done');
          setTimeout(() => show('idle'), 2000);
        }).catch(() => {});
      });
    }
  }

  /* ------------------------------------------------------------ 账户入口 */

  /*
   * 登录与账户页面在 VPS 用户端（apps/backend）。这里只带 credentials 读取它的登录状态：
   * 官网与用户端同属一个站点，浏览器会附上用户端的会话 Cookie；服务端按来源白名单返回 CORS。
   * 未登录显示「登录」（登录后回到当前页面），已登录显示用户名并链接到账户页；
   * 用户端未配置或读取失败时入口保持隐藏，不出现无法打开的链接。
   * 生产官网（huaci.app 与 www.huaci.app）读取 app.huaci.app，该地址需在 vercel.json 的 connect-src 中；
   * Vercel 预览域名不属于 huaci.app 站点，带不上会话 Cookie，入口保持隐藏。
   */
  const ACCOUNT_ORIGIN = ['localhost', '127.0.0.1'].includes(location.hostname) ? 'http://localhost:8787'
    : ['huaci.app', 'www.huaci.app'].includes(location.hostname) ? 'https://app.huaci.app' : '';
  const accountLink = document.querySelector('[data-account]');
  if (accountLink) {
    accountLink.addEventListener('click', (event) => {
      if (!accountLink.classList.contains('is-login') || event.defaultPrevented || event.button !== 0
        || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (accountLink.getAttribute('aria-busy') === 'true') { event.preventDefault(); return; }
      accountLink.setAttribute('aria-busy', 'true');
      accountLink.setAttribute('aria-disabled', 'true');
    });
    window.addEventListener('pageshow', () => {
      accountLink.removeAttribute('aria-busy');
      accountLink.removeAttribute('aria-disabled');
    });
  }
  if (accountLink && ACCOUNT_ORIGIN && window.fetch) {
    const loginText = accountLink.textContent;
    let revision = 0;
    const refreshAccount = async () => {
      const current = ++revision;
      try {
        const response = await fetch(`${ACCOUNT_ORIGIN}/api/web/session`, { credentials: 'include', cache: 'no-store' });
        if (!response.ok) return;
        const state = await response.json();
        if (current !== revision) return;
        if (state.signedIn) {
          // 首字母圆标 + 用户名（与用户端页头相同的结构）；用 textContent，不拼接 HTML
          const avatar = document.createElement('span');
          avatar.className = 'account-avatar';
          avatar.setAttribute('aria-hidden', 'true');
          avatar.textContent = (state.username[0] || '?').toUpperCase();
          const name = document.createElement('span');
          name.className = 'account-name';
          name.textContent = state.username;
          accountLink.replaceChildren(avatar, name);
          accountLink.classList.replace('is-login', 'is-user');
          accountLink.title = state.username;
          accountLink.href = state.accountUrl;
        } else {
          accountLink.textContent = loginText;
          accountLink.classList.replace('is-user', 'is-login');
          accountLink.removeAttribute('title');
          const login = new URL(state.loginUrl);
          login.searchParams.set('return', location.href);
          accountLink.href = login.href;
        }
        accountLink.removeAttribute('aria-busy');
        accountLink.removeAttribute('aria-disabled');
        accountLink.hidden = false;
      } catch { /* 网络异常保留上次状态；首次未连接时仍隐藏入口 */ }
    };
    refreshAccount();
    window.addEventListener('aitr:account-changed', refreshAccount);
    window.addEventListener('focus', refreshAccount);
    window.addEventListener('pageshow', (event) => { if (event.persisted) refreshAccount(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshAccount(); });
  }

  /* ------------------------------------------------------------ 配色切换 */

  /*
   * 默认跟随系统，纯 CSS 完成（color-scheme: light dark + light-dark()）。
   * 手动切换后把选择写进 theme Cookie，<head> 里的内联脚本在首次绘制前读回来，
   * 所以刷新、换页都不会先闪一下另一套配色。偏好存在与用户端共用的 theme Cookie 里。
   * 切到和系统一致的那一套时清掉记录：等于回到「跟随系统」，以后系统怎么变就怎么变。
   */
  const root = document.documentElement;
  const toggle = document.querySelector('[data-theme-toggle]');
  const systemDark = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  // theme-color 有深浅两条、各带 media。手动选了配色时两条都改成那一套，
  // 否则浏览器地址栏会按系统取色、和页面对不上；回到跟随系统时还原
  const themeMetas = [...document.querySelectorAll('meta[name="theme-color"]')];
  const metaColor = {};
  themeMetas.forEach((meta) => {
    meta.dataset.auto = meta.content;
    metaColor[meta.media.includes('light') ? 'light' : 'dark'] = meta.content;
  });

  // 配色偏好与用户端（app.huaci.app）共用 theme Cookie：在 huaci.app 上写到父域，两个站点看到同一份；
  // 其他主机（本地、预览部署）只写本主机。以前存在 localStorage 的选择迁移过来一次。
  const cookieDomain = /(^|\.)huaci\.app$/.test(location.hostname) ? '; Domain=huaci.app' : '';
  const cookieAttrs = `; Path=/; SameSite=Lax${cookieDomain}${location.protocol === 'https:' ? '; Secure' : ''}`;
  const writeThemeCookie = (theme) => {
    document.cookie = theme ? `theme=${theme}; Max-Age=31536000${cookieAttrs}` : `theme=; Max-Age=0${cookieAttrs}`;
  };
  try {
    const legacy = localStorage.getItem('theme');
    if (legacy) {
      if (!/(?:^|; )theme=/.test(document.cookie) && (legacy === 'light' || legacy === 'dark')) writeThemeCookie(legacy);
      localStorage.removeItem('theme');
    }
  } catch {
    /* 存储不可用：只用 Cookie */
  }

  const systemTheme = () => (systemDark && systemDark.matches ? 'dark' : 'light');
  const currentTheme = () => root.dataset.theme || systemTheme();

  const syncThemeUi = () => {
    if (toggle) {
      const label = currentTheme() === 'dark' ? '切换到浅色' : '切换到深色';
      toggle.setAttribute('aria-label', label);
      toggle.title = label;
    }
    const forced = root.dataset.theme;
    themeMetas.forEach((meta) => {
      meta.content = (forced && metaColor[forced]) || meta.dataset.auto;
    });
  };

  const setTheme = (theme) => {
    if (theme === systemTheme()) delete root.dataset.theme;
    else root.dataset.theme = theme;
    writeThemeCookie(root.dataset.theme || null);
    syncThemeUi();
  };

  if (toggle) {
    toggle.addEventListener('click', () => {
      const next = currentTheme() === 'dark' ? 'light' : 'dark';
      // 支持 View Transitions 的浏览器里两套配色交叉淡入，其余直接切
      if (document.startViewTransition && !reduceMotion) {
        const transition = document.startViewTransition(() => setTheme(next));
        // 页面在后台、或连点把上一次顶掉时，过渡会被跳过、ready 随之 reject。
        // 配色照样已经切好了，只是没有淡入，吞掉即可，别在控制台留未处理的错误
        transition.ready.catch(() => {});
      } else {
        setTheme(next);
      }
    });
  }
  // 跟随系统时系统切了明暗：图标由 CSS 自己换，这里只更新按钮文字
  if (systemDark && systemDark.addEventListener) systemDark.addEventListener('change', syncThemeUi);
  syncThemeUi();

  /* ------------------------------------------------------------ 语言菜单 */

  /*
   * 把语言 <select> 换成带动画的弹出菜单：原生下拉在各系统上样式不一，也没法配色。
   * <select> 仍留在页面里（隐藏），选中后改它的值并派发 change，跳转逻辑照旧由 lang.js 处理。
   * 菜单按 WAI-ARIA listbox 做键盘操作：方向键、Home/End、回车/空格选择、Esc 收起。
   * lang.js 在 DOMContentLoaded 时才画出 <select>，这里排在它后面。
   */
  const enhanceLangMenu = () => {
    const box = document.querySelector('.lang');
    const select = box && box.querySelector('select');
    if (!select || box.classList.contains('has-menu')) return;

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'lang-trigger';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-label', select.getAttribute('aria-label') || 'Language');
    const globe = box.querySelector(':scope > svg');
    if (globe) trigger.appendChild(globe);
    const currentLabel = document.createElement('span');
    currentLabel.className = 'lang-current';
    trigger.appendChild(currentLabel);

    const menu = document.createElement('ul');
    menu.className = 'lang-menu';
    menu.id = 'lang-menu';
    menu.tabIndex = -1;
    menu.setAttribute('role', 'listbox');
    menu.setAttribute('aria-label', trigger.getAttribute('aria-label'));
    trigger.setAttribute('aria-controls', menu.id);

    const items = [...select.options].map((option, i) => {
      const item = document.createElement('li');
      item.id = `lang-option-${option.value}`;
      item.className = 'lang-option' + (option.value === 'auto' ? ' is-auto' : '');
      item.setAttribute('role', 'option');
      item.dataset.value = option.value;
      item.style.setProperty('--i', i);
      if (option.lang) item.lang = option.lang;
      item.textContent = option.textContent;
      menu.appendChild(item);
      return item;
    });

    let active = -1;
    const selectedIndex = () => Math.max(0, items.findIndex((item) => item.dataset.value === select.value));
    const sync = () => {
      const index = selectedIndex();
      currentLabel.textContent = select.options[index].textContent;
      currentLabel.lang = select.options[index].lang || '';
      items.forEach((item, i) => item.setAttribute('aria-selected', String(i === index)));
    };
    const setActive = (index) => {
      items.forEach((item) => item.classList.remove('is-active'));
      active = (index + items.length) % items.length;
      items[active].classList.add('is-active');
      menu.setAttribute('aria-activedescendant', items[active].id);
      // 只滚动菜单自身，不用 scrollIntoView（它会连带滚动整页）
      const item = items[active];
      if (item.offsetTop < menu.scrollTop) menu.scrollTop = item.offsetTop - 6;
      else if (item.offsetTop + item.offsetHeight > menu.scrollTop + menu.clientHeight) {
        menu.scrollTop = item.offsetTop + item.offsetHeight - menu.clientHeight + 6;
      }
    };
    const isOpen = () => box.classList.contains('is-open');
    const open = () => {
      if (isOpen()) return;
      box.classList.add('is-open');
      trigger.setAttribute('aria-expanded', 'true');
      setActive(selectedIndex());
      menu.focus({ preventScroll: true });
    };
    const close = (refocus) => {
      if (!isOpen()) return;
      box.classList.remove('is-open');
      trigger.setAttribute('aria-expanded', 'false');
      if (refocus) trigger.focus({ preventScroll: true });
    };
    const choose = (index) => {
      const value = items[index].dataset.value;
      close(true);
      if (value === select.value) return;
      select.value = value;
      sync();
      select.dispatchEvent(new Event('change', { bubbles: true }));
    };

    // 外层是 <label>：点菜单项时浏览器会把点击转给里面的控件，这里拦下，避免菜单刚开就被关上
    box.addEventListener('click', (event) => event.preventDefault());
    trigger.addEventListener('click', () => (isOpen() ? close(true) : open()));
    trigger.addEventListener('keydown', (event) => {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) {
        event.preventDefault();
        open();
      }
    });
    menu.addEventListener('keydown', (event) => {
      const keys = {
        ArrowDown: () => setActive(active + 1),
        ArrowUp: () => setActive(active - 1),
        Home: () => setActive(0),
        End: () => setActive(items.length - 1),
        Enter: () => choose(active),
        ' ': () => choose(active),
        Escape: () => close(true),
      };
      if (event.key === 'Tab') { close(false); return; }
      if (!keys[event.key]) return;
      event.preventDefault();
      keys[event.key]();
    });
    menu.addEventListener('click', (event) => {
      const item = event.target.closest('.lang-option');
      if (item) choose(items.indexOf(item));
    });
    menu.addEventListener('mousemove', (event) => {
      const item = event.target.closest('.lang-option');
      if (item && items.indexOf(item) !== active) setActive(items.indexOf(item));
    });
    document.addEventListener('pointerdown', (event) => {
      if (isOpen() && !box.contains(event.target)) close(false);
    });
    // 焦点移到页面其他地方时收起；切走窗口不算，回来时菜单还在
    menu.addEventListener('focusout', () => {
      setTimeout(() => {
        if (document.hasFocus() && !box.contains(document.activeElement)) close(false);
      });
    });

    select.hidden = true;
    box.prepend(trigger);
    box.appendChild(menu);
    box.classList.add('has-menu');
    sync();
  };
  if (document.querySelector('.lang select')) enhanceLangMenu();
  else document.addEventListener('DOMContentLoaded', enhanceLangMenu);

  /* ------------------------------------------------ 页头：功能子菜单 */

  /*
   * 子菜单是 <details>，没有脚本时点「功能」展开、再点收起（用户端也是这样）。这里补上：
   *   · 有鼠标的设备悬停展开、移开稍等收起；这时点「功能」直接去首页的全部功能；
   *   · 点菜单外面或按 Esc 收起；
   *   · 标出当前所在的功能页。
   */
  document.querySelectorAll('[data-nav-menu]').forEach((menu) => {
    const summary = menu.querySelector('summary');
    const all = menu.querySelector('.nav-sub-all');
    const here = location.pathname.split('/').pop();
    menu.querySelectorAll('.nav-sub li a').forEach((link) => {
      if (here && link.getAttribute('href').split('/').pop() === here) link.setAttribute('aria-current', 'page');
    });
    const hover = window.matchMedia('(hover: hover) and (pointer: fine)');
    let closeTimer = 0;
    menu.addEventListener('mouseenter', () => {
      if (!hover.matches) return;
      clearTimeout(closeTimer);
      menu.open = true;
    });
    menu.addEventListener('mouseleave', () => {
      if (!hover.matches) return;
      closeTimer = setTimeout(() => {
        menu.open = false;
      }, 180);
    });
    summary.addEventListener('click', (event) => {
      // 键盘（Enter / 空格，detail 为 0）照常展开，方便逐项 Tab；只有鼠标点击才直接跳转
      if (!hover.matches || !all || event.detail === 0) return;
      event.preventDefault();
      menu.open = false;
      location.href = all.href;
    });
    document.addEventListener('click', (event) => {
      if (menu.open && !menu.contains(event.target)) menu.open = false;
    });
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !menu.open) return;
      menu.open = false;
      summary.focus();
    });
  });

  /* ------------------------------------------------ 首屏大标题：永远两行 */

  /*
   * 标题由 <br> 分成两行。各语言长短差很多（英语、俄语的第一行常常比中文宽两三倍），
   * 这里禁止自动换行，再看最宽的一行放不放得下：放不下就按比例缩小字号，放得下就用样式表里的字号（上限）。
   * 栏宽变化（窗口缩放、横竖屏）时重新算；只看宽度，改字号不会再触发自己。
   */
  const heroTitle = document.querySelector('.hero h1');
  if (heroTitle) {
    const MIN_SIZE = 20;
    let lastWidth = -1;
    const fitTitle = () => {
      const width = heroTitle.clientWidth;
      if (!width || width === lastWidth) return;
      lastWidth = width;
      heroTitle.style.fontSize = '';
      heroTitle.classList.add('is-fit');
      const need = heroTitle.scrollWidth;
      if (need <= width) return;
      const size = parseFloat(getComputedStyle(heroTitle).fontSize);
      heroTitle.style.fontSize = Math.max(MIN_SIZE, Math.floor((size * width) / need * 10) / 10) + 'px';
    };
    fitTitle();
    if ('ResizeObserver' in window) new ResizeObserver(fitTitle).observe(heroTitle);
    else window.addEventListener('resize', fitTitle);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { lastWidth = -1; fitTitle(); });
  }

  /* ------------------------------------------------ 首屏示意图：译文逐段流出 */

  /*
   * 拖选、弹窗淡入是 CSS 动画（styles.css「首屏示意图」），这里只接最后一步：
   * 等弹窗淡入播完，把译文像接口流式返回那样一小段一小段放出来，光标跟在最后一个字后面。
   * 光标位置按浏览器实际排出的字宽算（getComputedTextLength），换了字体也不会错位。
   * 拿不到弹窗的淡入动画（减少动效、浏览器太老、脚本来得太晚）就什么都不做，译文保持整段。
   * 第一幕每次重新显示（场景轮播回来）都会再跑一遍；上一遍没跑完的由 run 编号作废。
   */
  const preview = document.querySelector('#pv-s1') || document.querySelector('.pv');
  const streamLines = preview ? [...preview.querySelectorAll('.pv-stream')] : [];
  const streamTexts = streamLines.map((line) => line.textContent);
  let streamRun = 0;

  const streamPopup = () => {
    const popup = preview && preview.querySelector('.pv-popup');
    const popIn =
      popup && typeof popup.getAnimations === 'function'
        ? popup.getAnimations().find((a) => a.animationName === 'pv-pop-in')
        : null;
    if (!popIn || popIn.playState === 'finished') return;

    const run = ++streamRun;
    const caret = preview.querySelector('.pv-caret');
    const CARET_GAP = 7.5; // 光标离最后一个字的距离，与原稿一致
    const CARET_RISE = 13; // 光标顶端在基线之上多少
    const live = () => run === streamRun;

    const placeCaret = (line) => {
      if (!caret || !line) return;
      const x = Number(line.getAttribute('x')) + line.getComputedTextLength() + CARET_GAP;
      caret.setAttribute('x', x.toFixed(1));
      caret.setAttribute('y', String(Number(line.getAttribute('y')) - CARET_RISE));
    };
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    // 弹窗这时还是透明的，清空这一步看不见
    streamLines.forEach((line) => {
      line.textContent = '';
    });
    placeCaret(streamLines[0]);

    popIn.finished
      .then(async () => {
        await sleep(280); // 弹窗出现后停一拍，像在等接口的第一个字
        if (!live()) return;
        preview.classList.add('is-typing');
        for (let i = 0; i < streamLines.length; i++) {
          const text = streamTexts[i];
          let shown = 0;
          while (shown < text.length) {
            // 流式接口一次吐 1～3 个字、间隔也不均匀，比匀速的打字机更像真的
            shown = Math.min(text.length, shown + 1 + Math.floor(Math.random() * 3));
            streamLines[i].textContent = text.slice(0, shown);
            placeCaret(streamLines[i]);
            await sleep(45 + Math.random() * 55);
            if (!live()) return;
          }
        }
      })
      .catch(() => {
        /* 动画被取消（场景被切走等）：交给 finally 补全 */
      })
      .finally(() => {
        if (!live()) return;
        // 无论怎样结束，都把译文补全、光标放回末尾，绝不停在半截
        streamLines.forEach((line, i) => {
          line.textContent = streamTexts[i];
        });
        placeCaret(streamLines[streamLines.length - 1]);
        preview.classList.remove('is-typing');
      });
  };
  streamPopup();

  /* ------------------------------------------------ 首屏示意图：场景轮播 */

  /*
   * 四幕：划词、图片、PDF、双语阅读。没有脚本时只显示第一幕，切换条保持隐藏。
   * 轮播：每一幕按自己的 data-duration 停留，切换条上的细线跟着走满；
   * 点了某一幕就停在那里（尊重访客的选择）；页面不可见或首屏滚出视口时暂停，回来后从当前这一幕重播。
   * 减少动效时不轮播，只能手动切换，每一幕直接是完成后的样子。
   */
  const scenes = [...document.querySelectorAll('.pv-scene')];
  const sceneTabs = document.querySelector('.pv-tabs');
  if (scenes.length > 1 && sceneTabs) {
    const tabs = [...sceneTabs.querySelectorAll('[role="tab"]')];
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let current = 0;
    let autoplay = !reduceMotion;
    let timer = 0;
    let inView = true;

    const stopTimer = () => {
      clearTimeout(timer);
      timer = 0;
      tabs.forEach((tab) => tab.classList.remove('is-timing'));
    };
    const startTimer = () => {
      stopTimer();
      if (!autoplay || !inView || document.hidden) return;
      const duration = Number(scenes[current].dataset.duration) || 8000;
      const tab = tabs[current];
      tab.style.setProperty('--pv-dur', duration + 'ms');
      void tab.offsetWidth; // 重新开始细线的动画
      tab.classList.add('is-timing');
      timer = setTimeout(() => show((current + 1) % scenes.length), duration);
    };
    /*
     * 示意图里的字会随网站语言翻译，德语、俄语这些长语言可能放不下：
     * 标了 data-fit 的字超出宽度时按比例缩小字号（最多缩到 60%）。场景显示出来才量得到宽度。
     */
    const fitTexts = (root) => {
      root.querySelectorAll('text[data-fit]').forEach((text) => {
        const max = Number(text.dataset.fit);
        const base = Number(text.dataset.size || text.getAttribute('font-size'));
        text.dataset.size = String(base);
        text.setAttribute('font-size', String(base));
        const width = text.getComputedTextLength();
        if (width > max) text.setAttribute('font-size', (base * Math.max(0.6, max / width)).toFixed(2));
      });
    };
    const show = (index, focus = false) => {
      current = index;
      scenes.forEach((scene, i) => {
        scene.hidden = i !== index;
      });
      fitTexts(scenes[index]);
      tabs.forEach((tab, i) => {
        const on = i === index;
        tab.setAttribute('aria-selected', String(on));
        tab.tabIndex = on ? 0 : -1;
      });
      if (focus) tabs[index].focus();
      if (index === 0) streamPopup();
      startTimer();
    };

    tabs.forEach((tab, i) => {
      tab.addEventListener('click', () => {
        autoplay = false;
        show(i);
      });
      tab.addEventListener('keydown', (event) => {
        const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
        if (!step) return;
        event.preventDefault();
        const rtl = document.documentElement.dir === 'rtl';
        autoplay = false;
        show((i + (rtl ? -step : step) + tabs.length) % tabs.length, true);
      });
    });

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) stopTimer();
      else if (autoplay) show(current);
    });
    if ('IntersectionObserver' in window) {
      new IntersectionObserver((entries) => {
        const visible = entries.some((entry) => entry.isIntersecting);
        if (visible === inView) return;
        inView = visible;
        if (!inView) stopTimer();
        else if (autoplay) show(current);
      }, { threshold: 0.35 }).observe(scenes[0].parentElement);
    }

    sceneTabs.hidden = false;
    startTimer();
  }

  /* ------------------------------------------------ 首屏示意图：随鼠标换角度 */

  /*
   * 窗口平时平放，鼠标在上面移动时朝指针一侧压下去（styles.css 的 --ry / --rx），移开后回正。
   * 位置按不随变换移动的父元素算，不然窗口一转，坐标跟着变，会来回抖。
   * 只在有鼠标、没有要求减少动效时启用。
   */
  const tiltFrame = document.querySelector('.hero-stage .frame');
  if (tiltFrame && window.matchMedia('(hover: hover) and (prefers-reduced-motion: no-preference)').matches) {
    const BASE_Y = 0;
    const BASE_X = 0;
    let raf = 0;
    let px = 0;
    let py = 0;
    const apply = () => {
      raf = 0;
      tiltFrame.style.setProperty('--ry', (BASE_Y + px * 12).toFixed(2) + 'deg');
      tiltFrame.style.setProperty('--rx', (BASE_X - py * 8).toFixed(2) + 'deg');
    };
    tiltFrame.addEventListener('pointermove', (event) => {
      const box = tiltFrame.parentElement.getBoundingClientRect();
      px = Math.max(-0.5, Math.min(0.5, (event.clientX - box.left) / box.width - 0.5));
      py = Math.max(-0.5, Math.min(0.5, (event.clientY - box.top) / box.height - 0.5));
      tiltFrame.classList.add('is-tilting');
      if (!raf) raf = requestAnimationFrame(apply);
    });
    tiltFrame.addEventListener('pointerleave', () => {
      cancelAnimationFrame(raf);
      raf = 0;
      tiltFrame.classList.remove('is-tilting');
      tiltFrame.style.removeProperty('--ry');
      tiltFrame.style.removeProperty('--rx');
    });
  }

  /* -------------------------------------------------------------- 演示视频 */

  const frames = document.querySelectorAll('.frame[data-video]');

  // 用户开了「省流量」：不预先拉视频、不自动播放，给一套控件让他自己点
  const saveData = Boolean(navigator.connection && navigator.connection.saveData);
  const manual = reduceMotion || saveData;

  if (frames.length && hasIO) {
    /*
     * 播放只在演示真正到位时发生：大半个展示框进入视口（全屏分页里就是这一屏停稳）才开始，
     * 每次进来都从头播，让人看到完整的一遍；离开视口或切到别的标签页立刻暂停。
     *
     * 视频里只有画面，没有任何文字说明。片头标题（.demo-title）和说明（.demo-caps）是页面上的文字，
     * 随页面语言走：每一遍先显示标题，再播放；播放时按 data-cues 的时间点（秒，和说明一一对应）
     * 换说明，叠在画面下方。标题在视频加载时也一直显示着，不需要另外的加载提示。
     */
    const TITLE_MS = 1300;
    const REST_MS = 700; // 播完停一下再重来
    const demos = new Map();

    const demo = (frame, video) => {
      const lines = [...frame.querySelectorAll('.demo-caps li')];
      const cues = (frame.dataset.cues || '').split(' ').filter(Boolean).map(Number);
      let timer = 0;
      let raf = 0;

      const caption = () => {
        const now = cues.filter((at) => at <= video.currentTime + 0.02).length - 1;
        lines.forEach((line, i) => line.classList.toggle('is-on', i === now));
      };
      const follow = () => {
        caption();
        raf = requestAnimationFrame(follow);
      };
      const stop = () => {
        clearTimeout(timer);
        cancelAnimationFrame(raf);
      };
      const play = () => {
        const started = video.play();
        // 浏览器可能因为自动播放策略拒绝，静默吞掉即可
        if (started && typeof started.catch === 'function') started.catch(() => {});
      };
      const start = () => {
        stop();
        video.pause();
        video.currentTime = 0;
        frame.classList.remove('is-playing', 'is-titling');
        void frame.offsetWidth; // 让标题的动画重新开始
        frame.classList.add('is-titling');
        timer = setTimeout(play, TITLE_MS);
      };

      video.addEventListener('playing', () => {
        frame.classList.add('is-playing');
        cancelAnimationFrame(raf);
        follow();
      });
      video.addEventListener('pause', () => cancelAnimationFrame(raf));
      // 自己拖进度条时说明也要跟上
      video.addEventListener('seeked', caption);
      video.addEventListener('ended', () => {
        if (!manual) timer = setTimeout(start, REST_MS);
      });
      return { start, pause: () => { stop(); video.pause(); } };
    };

    const visible = new Set();
    const playback = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const item = demos.get(entry.target);
          if (entry.isIntersecting) {
            visible.add(item);
            if (!document.hidden) item.start();
          } else {
            visible.delete(item);
            item.pause();
          }
        }
      },
      { threshold: 0.6 },
    );
    document.addEventListener('visibilitychange', () => {
      visible.forEach((item) => (document.hidden ? item.pause() : item.start()));
    });

    /**
     * 挂上视频。文件不存在时（用户还没把录屏放进 assets/）
     * error 事件会把它摘掉，标题也撤下，CSS 里的 .ph 占位层原样留着。
     */
    const attach = (frame) => {
      const src = frame.dataset.video;
      const body = frame.querySelector('.frame-body');
      if (!src || !body) return;

      const video = document.createElement('video');
      video.muted = true; // 必须在 play() 之前，否则自动播放会被拦
      video.playsInline = true;
      // 已经离这一屏只差一屏了：正常情况直接拉够能播的数据；省流量时只拿首帧和时长
      video.preload = manual ? 'metadata' : 'auto';
      video.setAttribute('muted', '');
      video.setAttribute('playsinline', '');
      video.setAttribute('aria-label', '功能演示');
      // 减少动效或省流量时不自动播放，改成给一套控件让用户自己决定
      if (manual) {
        video.controls = true;
        frame.classList.add('is-manual');
      }
      demos.set(video, demo(frame, video));

      video.addEventListener(
        'loadeddata',
        () => {
          // 占位用的静态图让位给视频，两者不叠在一起
          body.querySelectorAll('img').forEach((img) => img.remove());
          frame.classList.add('has-media');
          video.classList.add('is-ready'); // 淡入，避免第一帧闪一下黑
          if (!manual) playback.observe(video);
        },
        { once: true },
      );

      video.addEventListener(
        'error',
        () => {
          video.remove();
          demos.delete(video);
          frame.classList.add('is-broken');
        },
        { once: true },
      );

      video.src = src;
      body.appendChild(video);
    };

    /* 离视口还有一屏的时候才开始加载（全屏分页里就是「下一屏」），首屏不为下面的视频买单 */
    const lazy = new IntersectionObserver(
      (entries, observer) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          observer.unobserve(entry.target);
          attach(entry.target);
        }
      },
      { rootMargin: '0px 0px 100% 0px' },
    );

    frames.forEach((frame) => lazy.observe(frame));
  }

  /* ---------------------------------------------------------- 全屏分页 */

  /*
   * 翻页本身是 CSS Scroll Snap，这里只做两件辅助的事：
   *   · 右侧圆点：每屏一个，标签取这屏自己的标题（各语言页面已经译好），点了滚过去；
   *   · 当前位置：哪一屏占住视口中线，就点亮它的圆点和导航里对应的链接。
   * 都靠 IntersectionObserver，状态变了才运行。
   */
  const slides = [...document.querySelectorAll('[data-slide]')];
  const foot = document.querySelector('.foot');
  if (document.body.classList.contains('fullpage') && slides.length && hasIO) {
    // 导航在窄屏上会折成两行，页脚高度随语言变：实测后写进 CSS 变量，翻页落点和最后一屏才准。
    // 同时检查有没有哪一屏比视口还高（长语言、矮窗口）：有就改成就近吸附（styles.css 的 snap-loose）
    if ('ResizeObserver' in window) {
      const html = document.documentElement;
      const update = () => {
        const navHeight = nav ? nav.offsetHeight : 0;
        if (nav) html.style.setProperty('--nav-h', `${navHeight}px`);
        if (foot) html.style.setProperty('--foot-h', `${foot.offsetHeight}px`);
        const room = window.innerHeight - navHeight + 2;
        html.classList.toggle('snap-loose', slides.some((slide) => slide.offsetHeight > room));
      };
      const measure = new ResizeObserver(update);
      [nav, foot, ...slides].forEach((el) => el && measure.observe(el));
      window.addEventListener('load', update, { once: true }); // 字体与图片到齐后再量一次
    }

    const pager = document.createElement('div');
    pager.className = 'pager';
    const dots = slides.map((slide) => {
      const heading = slide.querySelector('h1, h2, h3');
      const label = heading ? heading.textContent.replace(/\s+/g, ' ').trim() : '';
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.dataset.label = label;
      dot.setAttribute('aria-label', label);
      dot.addEventListener('click', () => {
        slide.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
      });
      pager.appendChild(dot);
      return dot;
    });
    document.body.appendChild(pager);

    // 屏 → 导航链接：功能的四屏都算「功能」
    const navLinks = [...document.querySelectorAll('.nav-links a[href^="#"]')];
    const linkFor = (slide) => {
      const section = slide.closest('[id]');
      return section ? navLinks.find((a) => a.getAttribute('href') === `#${section.id}`) : null;
    };

    const current = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const index = slides.indexOf(entry.target);
          dots.forEach((dot, i) => dot.setAttribute('aria-current', String(i === index)));
          const link = linkFor(entry.target);
          navLinks.forEach((a) => {
            if (a === link) a.setAttribute('aria-current', 'true');
            else a.removeAttribute('aria-current');
          });
        }
      },
      // 只看视口中间一条 1% 高的带子：哪屏压在中线上，哪屏就是当前屏（高度为 0 的根区域判不出相交）
      { rootMargin: '-49% 0px -50% 0px', threshold: 0 },
    );
    slides.forEach((slide) => current.observe(slide));
  }

  /* ---------------------------------------------------------- 淡入兜底 */

  /* 支持滚动驱动动画的浏览器里，淡入全由 CSS 完成，这里什么都不做。 */
  const supportsScrollTimeline =
    window.CSS && typeof CSS.supports === 'function' && CSS.supports('animation-timeline: view()');

  if (!supportsScrollTimeline && !reduceMotion) {
    const reveals = document.querySelectorAll('.reveal');
    if (!reveals.length) return;

    if (!hasIO) {
      // 连 IntersectionObserver 都没有：直接显示，绝不把内容留在 opacity: 0
      reveals.forEach((el) => el.classList.add('is-in'));
      return;
    }

    const fade = new IntersectionObserver(
      (entries, observer) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.classList.add('is-in');
          observer.unobserve(entry.target); // 一次性，滚回去不重放
        }
      },
      { rootMargin: '0px 0px -8% 0px' },
    );

    reveals.forEach((el) => fade.observe(el));
  }
})();
