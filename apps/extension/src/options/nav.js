/**
 * 设置页的左侧目录与顶栏外观按钮（版面见 options.css）。
 * 目录项指向各分组卡片：分组被隐藏时（Firefox 没有视频翻译、开发工具只在开发版）目录里也隐藏；
 * 滚动时高亮正在看的分组。顶栏的明暗按钮与阅读页共用 readerStyle（lib/look.js）。
 */
(() => {
  const nav = document.getElementById('nav');
  const bar = document.getElementById('bar');
  const links = [...nav.querySelectorAll('a[href^="#"]')]
    .map((link) => ({ link, section: document.getElementById(link.getAttribute('href').slice(1)) }))
    .filter((item) => item.section);

  // 顶栏有多高：目录和卡片的定位都留出这一段（见 options.css 的 --bar-h）
  new ResizeObserver(() => document.documentElement.style.setProperty('--bar-h', `${bar.offsetHeight}px`)).observe(bar);

  /** 分组隐藏时目录项也隐藏；分组标题下没有可见项时标题也隐藏。 */
  function syncHidden() {
    for (const { link, section } of links) link.hidden = section.hidden;
    for (const group of nav.querySelectorAll('.nav-group')) {
      let next = group.nextElementSibling;
      let any = false;
      while (next && !next.classList.contains('nav-group') && !next.classList.contains('nav-foot')) {
        if (!next.hidden) any = true;
        next = next.nextElementSibling;
      }
      group.hidden = !any;
    }
  }
  new MutationObserver(() => { syncHidden(); spy(); }).observe(document.querySelector('.page'), { attributes: true, attributeFilter: ['hidden'], subtree: true });
  syncHidden();

  /** 高亮：顶栏下方第一个还没完全滚过去的分组；滚到底时高亮最后一个。 */
  function spy() {
    const top = bar.offsetHeight + 24;
    const visible = links.filter((item) => !item.section.hidden);
    let current = visible[0];
    for (const item of visible) {
      if (item.section.getBoundingClientRect().top - top <= 0) current = item;
    }
    if (innerHeight + scrollY >= document.documentElement.scrollHeight - 4) current = visible.at(-1);
    for (const item of visible) {
      if (item === current) item.link.setAttribute('aria-current', 'true');
      else item.link.removeAttribute('aria-current');
    }
  }
  let frame = 0;
  addEventListener('scroll', () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; spy(); }); }, { passive: true });
  addEventListener('resize', spy, { passive: true });
  spy();

  // 点目录：平滑滚到那一组，地址栏不留 #（地址里的 #video、#local 是别处跳来时用的定位）
  nav.addEventListener('click', (event) => {
    const link = event.target.closest('a[href^="#"]');
    const item = links.find((entry) => entry.link === link);
    if (!item) return;
    event.preventDefault();
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    item.section.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  });

  AITrI18n.ready.then(() => {
    const t = (...args) => AITrI18n.t(...args);
    AITrLook.bindButton(document.getElementById('schemeButton'),
      (scheme) => ({ system: t("外观：跟随系统"), light: t("外观：浅色"), dark: t("外观：深色") }[scheme]));
  });
})();
