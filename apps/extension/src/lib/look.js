/**
 * 扩展自己页面的外观（配色与明暗），跟双语阅读页一致：读 chrome.storage.local 的 readerStyle
 * （阅读页写入，见 reader/reader.js），设到 <html data-palette data-scheme>，颜色变量在 reader/theme.css。
 * 「视频翻译」页与设置页用它；阅读页自己管理全部阅读样式。跟随系统时随系统切换，别的页面改了也跟着变。
 * 与 lang.js 一样不能使用 import / export。
 */
(() => {
  if (globalThis.AITrLook) return;
  const KEY = 'readerStyle';
  const PALETTES = ['paper', 'white', 'sepia', 'green'];
  /** 外观：跟随系统 / 浅色 / 深色，按钮按这个顺序轮换（与阅读页一致）。 */
  const SCHEMES = ['system', 'light', 'dark'];
  const systemDark = matchMedia('(prefers-color-scheme: dark)');
  let look = { palette: 'paper', scheme: 'system' };
  const listeners = new Set();

  function apply() {
    const root = document.documentElement;
    root.dataset.palette = look.palette;
    root.dataset.scheme = look.scheme === 'system' ? (systemDark.matches ? 'dark' : 'light') : look.scheme;
    for (const listener of listeners) listener(look);
  }

  function read(value) {
    // 阅读页旧版只有一个「主题」：auto、night 是明暗，其余是配色
    if (value?.theme && !value.palette && !value.scheme) {
      value = { palette: ['white', 'sepia', 'green'].includes(value.theme) ? value.theme : 'paper',
        scheme: value.theme === 'auto' ? 'system' : value.theme === 'night' ? 'dark' : 'light' };
    }
    look = { palette: PALETTES.includes(value?.palette) ? value.palette : 'paper', scheme: SCHEMES.includes(value?.scheme) ? value.scheme : 'system' };
    apply();
  }

  async function stored() {
    try { return (await chrome.storage.local.get(KEY))[KEY] || {}; } catch { return {}; }
  }

  /** 换到下一种明暗（写回阅读页的同一项，其余阅读样式不动）。 */
  async function nextScheme() {
    const scheme = SCHEMES[(SCHEMES.indexOf(look.scheme) + 1) % SCHEMES.length];
    look = { ...look, scheme };
    apply();
    const value = await stored();
    chrome.storage.local.set({ [KEY]: { ...value, palette: look.palette, scheme } }).catch(() => {});
  }

  /**
   * 把一个按钮做成明暗切换（按钮里放 .ic-system / .ic-light / .ic-dark 三个图标，样式见各页 CSS）。
   * label 给出当前状态的说明文字（调用方负责翻译）。
   */
  function bindButton(button, label) {
    const render = () => {
      const text = label(look.scheme);
      button.dataset.scheme = look.scheme;
      button.title = text;
      button.setAttribute('aria-label', text);
    };
    listeners.add(render);
    render();
    button.addEventListener('click', nextScheme);
    return render;
  }

  apply();
  stored().then(read);
  systemDark.addEventListener('change', apply);
  try {
    chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes[KEY]) read(changes[KEY].newValue); });
  } catch { /* 扩展已更新 */ }

  globalThis.AITrLook = { get: () => ({ ...look }), nextScheme, bindButton, SCHEMES, KEY };
})();
