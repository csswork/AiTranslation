/**
 * 升级提醒：扩展弹窗里「这次更新了什么」的一行说明（只给升级用户，新安装不显示）。
 *
 * 升级时（onInstalled 的 update）由 service worker 调 onUpdate 记下要提醒的版本，
 * 弹窗读到就在使用提示的位置显示一行文字和「查看更新说明」链接（官网更新日志的对应条目），
 * 点 × 或链接后清掉，这一版不再出现；下一次有说明的升级再记新的。
 *
 * 发布有新功能的版本时在 NOTES 最前面加一条：文字要短（弹窗宽 300px，一两行），
 * 链接按版本号指向官网更新日志 `#vX-Y-Z`（官网按语言自动跳转并保留锚点）。
 * 只修 bug 的版本不加条目：从 2.6.0 升到 2.6.1 不会再提醒，从 2.5.x 直接升到 2.6.1 仍提醒 2.6.0 的内容。
 * 是否提醒只看 NOTES 里有没有这个版本，与版本号是不是修复版无关（2.6.5 带新功能，所以加了一条）。
 */
(() => {
  const k = (key) => key; // 只做界面文案提取的标记，显示时再 t()
  const KEY = 'whatsNew';

  /** 新的在前。 */
  const NOTES = Object.freeze([
    { version: '2.6.5', text: k('图片翻译更准；新功能：悬停翻译一段、朗读译文。') },
    { version: '2.6.0', text: k('新功能：在线视频双语字幕，右键截图翻译。') },
  ]);

  function compare(a, b) {
    const x = String(a || '').split('.').map(Number), y = String(b || '').split('.').map(Number);
    for (let i = 0; i < 4; i++) {
      const d = (x[i] || 0) - (y[i] || 0);
      if (d) return d > 0 ? 1 : -1;
    }
    return 0;
  }

  /** 从 previous 升到 current 时该提醒的那条说明：current 及以前最新的一条，且 previous 还没有它。 */
  function noteFor(previous, current) {
    if (!previous || !current || compare(current, previous) <= 0) return null;
    const note = NOTES.find((n) => compare(n.version, current) <= 0);
    return note && compare(note.version, previous) > 0 ? note : null;
  }

  const find = (version) => NOTES.find((n) => n.version === version) || null;
  const link = (version) => `${globalThis.AITrEnv.links.changelog}#v${String(version).replace(/\./g, '-')}`;

  async function onUpdate(previous, current) {
    const note = noteFor(previous, current);
    if (note) await chrome.storage.local.set({ [KEY]: note.version });
  }

  /** 弹窗要显示的说明，没有就是 null。 */
  async function pending() {
    const version = (await chrome.storage.local.get(KEY))[KEY];
    const note = version && find(version);
    return note ? { ...note, url: link(note.version) } : null;
  }

  const dismiss = () => chrome.storage.local.remove(KEY);

  globalThis.AITrWhatsNew = Object.freeze({ KEY, NOTES, compare, noteFor, link, onUpdate, pending, dismiss });
})();
