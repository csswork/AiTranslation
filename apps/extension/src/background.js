/**
 * Service worker：管右键菜单的显隐、发起翻译、把结果流式推给页面、开关视频字幕，
 * 以及账户登录、状态与托管翻译（只有这里会请求账户服务）。
 */
import './lib/languages.js';
import './lib/messages.js';
import './lib/i18n.js';
import './lib/env.js';
import './lib/lang.js';
import './lib/settings.js';
import './lib/terms.js';
import './lib/local.js';
import './lib/cache.js';
import './lib/providers.js';
import './lib/account.js';
import './lib/sites.js';
import './lib/review.js';
import './lib/whats-new.js';
import './lib/usage.js';
import './lib/image-fetch.js';
import './lib/transcript.js';
import './lib/video-library.js';
import './lib/video-notice.js';
import './lib/tiktok.js';
import './lib/video-file.js';

const t = (...args) => AITrI18n.t(...args);

const MENU_ID = 'ai-translate-selection';
const ELEMENT_MENU_ID = 'ai-translate-element';
const IMAGE_MENU_ID = 'ai-translate-image';
const VIDEO_MENU_ID = 'ai-translate-video';
const PDF_MENU_ID = 'ai-translate-pdf';
const PDF_PAGE = 'src/pdf/pdf.html';
const READER_MENU_ID = 'ai-reader';
/** 整站翻译：勾选框，勾上后这个网站的页面都自动翻译（见 src/content/site.js）。 */
const SITE_MENU_ID = 'ai-translate-site';
/** 截图翻译：截下当前可见区域，在页面里框选、标注，按需翻译与下载（见 src/content/screenshot.js）。 */
const SCREENSHOT_MENU_ID = 'ai-screenshot';
/** 截图编辑器不常驻，点菜单时才注入顶层框架（依赖的图片翻译脚本已由 ensureContentScript 保证）。 */
const SCREENSHOT_FILES = ['src/lib/annotations.js', 'src/content/screenshot.js'];
const READER_PAGE = 'src/reader/reader.html';
/** 双语阅读的识别脚本不常驻，点菜单时才注入顶层框架（核心内容脚本已由 ensureContentScript 保证）。 */
const READER_FILES = [
  'src/vendor/readability/Readability.js',
  'src/vendor/readability/Readability-readerable.js',
  'src/lib/article.js',
  'src/content/reader.js',
];
/** 会话存储里最多留几篇待读文章：刷新阅读页还能读到，又不会占满 10MB 配额。 */
const READER_KEEP = 8;
const PORT_NAME = 'ai-translate-panel';
const VIDEO_FILE = 'src/content/video.js';
const OFFSCREEN_URL = 'src/offscreen/offscreen.html';
/** 常驻内容脚本，直接取 manifest 里匹配所有网页的那一组：不另写一份，加了新文件不会漏。 */
const contentFiles = () => chrome.runtime.getManifest().content_scripts.find(({ matches }) => matches.includes('<all_urls>')).js;

/** `${tabId}:${frameId}` -> 该框架最近一次上报的选中文字（保留换行）。 */
const selections = new Map();

/* ------------------------------------------------------------------ 菜单 */

async function menuTitle() {
  const settings = await AITrSettings.loadSettings();
  return t("翻译成$1", [AITrSettings.targetMenu(settings)]);
}

/**
 * 菜单重建要串起来做。onInstalled / onStartup / update 失败后的重建，
 * 这几个入口可能并发触发；各自 removeAll 完再各自 create，
 * 第二个就会失败于 "Cannot create item with duplicate id"。
 */
let menuTask = Promise.resolve();

function createMenu() {
  menuTask = menuTask.catch(() => {}).then(async () => {
    // 标题先算好：removeAll 与 create 之间不能再有 await，
    // 否则又给别的调用留出插进来的空隙
    await AITrI18n.ready;
    await AITrSettings.migrateSettings();
    const settings = await AITrSettings.loadSettings();
    const title = t("翻译成$1", [AITrSettings.targetMenu(settings)]);
    const pdfActive = await activeTabIsPdf();
    const siteState = await activeSiteState();
    await chrome.contextMenus.removeAll();
    const created = [];
    const create = (props) =>
      new Promise((resolve) => {
        chrome.contextMenus.create(props, () => {
          // 必须读一次 lastError，否则会以 "Unchecked runtime.lastError" 冒到控制台
          const error = chrome.runtime.lastError;
          if (error) console.warn("[Huaci] Failed to create context menu:", props.id, error.message);
          else created.push(props.id);
          resolve();
        });
      });

    await create({
      id: MENU_ID,
      title,
      contexts: ['selection'],
      // 默认可见：万一选区上报没跑起来，菜单也不至于消失
      visible: true,
    });
    // 始终可见，不做任何判断。
    // 与划词项的互斥交给 Chrome：contexts 里 'selection' 与 'page' 天然互斥
    // ——有选中文字时只出划词项，没有时只出这一项。
    // 这样任何时刻都只有一项可见（不会被折叠成二级子菜单），
    // 而且不依赖内容脚本上报，没有时序问题。
    // 与区域按钮同为 'page'：没选中文字、也不在图片或链接上右键时出现，两项会收进扩展名下的子菜单。
    // PDF 标签页里有自己的对照阅读（翻译整个 PDF），这一项跟区域按钮一起隐藏。
    await create({
      id: READER_MENU_ID,
      title: t("双语阅读这篇文章"),
      contexts: ['page'],
      visible: !pdfActive,
    });
    // 紧跟在双语阅读下面。勾选状态跟着当前标签页的网站切换（见 syncPageMenus）
    await create({
      id: SITE_MENU_ID,
      type: 'checkbox',
      title: t("翻译这个网站"),
      contexts: ['page'],
      checked: siteState.checked,
      // 新标签页、chrome://、本地文件等页面翻译不了，不显示
      visible: !pdfActive && siteState.available,
    });
    await create({
      id: ELEMENT_MENU_ID,
      title: t("为这个区域添加翻译按钮"),
      // 只留 'page'。'page' 的含义是「点击处不是链接/图片/视频/音频」，
      // 所以右键图片时这一项一定不出现——图片被 <a> 包着也一样，
      // 那种情况上下文同时是 image 和 link，留着 'link' 就会撞车。
      // 代价：整块是链接的区域（信息流卡片）加不了元素规则，
      // 可以右键它外层的容器。
      contexts: ['page'],
      // 内置 PDF 阅读器里给区域加按钮没有意义，换成下面的「翻译整个 PDF」
      visible: !pdfActive,
    });
    // 与上面几项同为 'page'，收在扩展名下的子菜单里。截图、标注、下载不依赖翻译平台，始终显示；
    // 编辑窗口里的「翻译」按钮才按平台能不能识图决定显隐
    await create({
      id: SCREENSHOT_MENU_ID,
      title: t("截图翻译"),
      contexts: ['page'],
      visible: true,
    });
    // 与元素项按「当前标签页是不是 PDF」互斥显示（见 syncPageMenus），任何时刻仍只出一项。
    // 内置阅读器的正文是嵌套子框架里的插件：在上面右键，Chrome 不算 'page'，
    // 只匹配 'frame'，所以两个都要。代价：PDF 里选中文字右键时，它会和划词项一起出现。
    await create({
      id: PDF_MENU_ID,
      title: t("翻译整个 PDF"),
      contexts: ['page', 'frame'],
      visible: pdfActive,
    });
    await create({
      id: IMAGE_MENU_ID,
      title: t("翻译图片里的文字"),
      contexts: ['image'],
      // 识图只有 LLM 平台能做，一开始就按当前平台决定
      visible: AITrSettings.supportsVision(settings.provider),
    });
    // 'video' 与上面三项都不重叠：'page' 本来就不含视频。
    // 视频只有这一项：能整份下载的视频文件做整份翻译；分段串流的视频在打开「视频实时字幕（实验）」时
    // 改走实时字幕，否则说明为什么翻不了。Firefox 没有 offscreen 文档，不建这一项。
    if (!globalThis.AITrEnv?.firefox) {
      await create({
        id: VIDEO_MENU_ID,
        title: t("翻译这个视频"),
        contexts: ['video'],
        visible: true,
      });
    }
    console.info("[Huaci] Context menu ready:", created.join(' + ') || t("（无）"));
  });
  return menuTask;
}

const VERSION_ALARM = 'extension-version-check';
const alarms = (globalThis.browser || chrome).alarms;

async function scheduleVersionCheck() {
  if (alarms) await alarms.create(VERSION_ALARM, { when: await AITrAccount.nextVersionCheckAt() });
}

const runVersionCheck = (previous) => AITrAccount.checkVersion(previous).catch(() => {}).finally(scheduleVersionCheck).catch(() => {});

chrome.runtime.onInstalled.addListener(async (details) => {
  createMenu();
  if (details.reason !== 'install' && details.reason !== 'update') return;
  if (details.reason === 'update') {
    runVersionCheck(details.previousVersion);
    AITrWhatsNew.onUpdate(details.previousVersion, chrome.runtime.getManifest().version).catch(() => {});
  }
  // 先记下已打开的标签页，再打开欢迎页：欢迎页会按 manifest 自动注入，不能再补一次
  const openTabs = await tabsByContentScript();
  if (details.reason === 'install') onFirstInstall();
  injectOpenTabs(openTabs, details.reason === 'install');
});

/**
 * 新安装：默认使用点数翻译，静默领取访客试用，然后打开用户端欢迎页（由它识别同一浏览器重装后的重复领取）。
 * 账户服务连不上时退回设置页的注册引导（免费试用或使用自己的 API Key）。
 */
async function onFirstInstall() {
  await AITrSettings.patchSettings({ provider: 'hosted' });
  let welcomeUrl = null;
  try {
    welcomeUrl = await AITrAccount.claimGuest();
  } catch {
    /* 离线或服务不可用：下面打开设置页的引导，首次使用点数翻译时还会补领 */
  }
  if (welcomeUrl) {
    await chrome.storage.local.set({ onboarding: 'done' });
    chrome.tabs.create({ url: welcomeUrl });
  } else {
    await chrome.storage.local.set({ onboarding: 'pending' });
    chrome.runtime.openOptionsPage();
  }
}
/**
 * 自愿分享的功能使用记录：每 6 小时检查一次，只发已结束日子的计数（每个日子通常只发一次），见 lib/usage.js。
 * 没开启时什么都不发。
 */
const USAGE_ALARM = 'usage-share';
const flushUsage = () => AITrUsage.flush((rows) => AITrAccount.shareUsage(rows)).catch(() => 0);

chrome.runtime.onStartup.addListener(() => {
  createMenu();
  runVersionCheck();
});
if (alarms) {
  alarms.onAlarm.addListener(({ name }) => {
    if (name === VERSION_ALARM) runVersionCheck();
    if (name === USAGE_ALARM) flushUsage();
  });
  (async () => {
    if (!await alarms.get(VERSION_ALARM)) await scheduleVersionCheck();
    if (!await alarms.get(USAGE_ALARM)) await alarms.create(USAGE_ALARM, { delayInMinutes: 5, periodInMinutes: 360 });
  })().catch(() => {});
}
AITrI18n.onChange(createMenu);

// 光靠上面两个事件不够：重新加载已解压的扩展时它们未必触发，
// 而右键菜单是持久化的——旧菜单会留着，于是新增的菜单项永远建不出来。
// createMenu 是 removeAll + create 且已串行化，每次 service worker 启动跑一次是安全的。
createMenu();

/**
 * 选中的全是数字、标点时把菜单藏起来；任何语言都允许手动翻译。
 * 空选区不藏：菜单本来就只在 Chrome 判定有选区时出现，而内置 PDF 阅读器、
 * 未注入脚本的框架里，Chrome 有选区、内容脚本却读不到。菜单显隐是全局的，
 * 别的网页点一下空白若把它藏掉，这些地方就再也右键不出来。
 */
async function updateMenuVisibility(text) {
  const visible = !String(text || '').trim() || AITrLang.shouldOffer(text);
  try {
    await chrome.contextMenus.update(MENU_ID, { visible });
  } catch {
    // service worker 重启后菜单可能已经不在了，重建一次再补上显隐状态
    await createMenu();
    try {
      await chrome.contextMenus.update(MENU_ID, { visible });
    } catch {
      /* 忽略：菜单确实建不起来时，日志已在 createMenu 里打过 */
    }
  }
}

/* ------------------------------------------------------------ PDF 标签页 */

/**
 * 哪些标签页正显示内置 PDF 阅读器。由 src/content/pdf.js 在页面加载时上报；
 * 存进 session 存储，service worker 重启后仍然知道。
 */
let pdfTabsTask = null;
function pdfTabs() {
  pdfTabsTask ||= chrome.storage.session.get('pdfTabs')
    .then((stored) => new Set(stored.pdfTabs || []))
    .catch(() => new Set());
  return pdfTabsTask;
}

async function setPdfTab(tabId, pdf) {
  const tabs = await pdfTabs();
  if (tabs.has(tabId) === pdf) return;
  if (pdf) tabs.add(tabId);
  else tabs.delete(tabId);
  try {
    await chrome.storage.session.set({ pdfTabs: [...tabs] });
  } catch {
    /* 存不下也只影响 service worker 重启后的菜单显隐 */
  }
}

async function activeTabIsPdf() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    return tab?.id != null && (await pdfTabs()).has(tab.id);
  } catch {
    return false;
  }
}

/**
 * 「翻译这个网站」在某个标签页上的状态：能不能用（只有 http(s) 网页能注入脚本、能翻译），开没开。
 * 拿不到标签页（没有活动窗口、事件里没有标签页）时当作能用，免得菜单项无端消失。
 */
async function siteMenuState(tab) {
  if (!tab || tab.url === undefined) return { available: true, checked: false };
  const host = AITrSites.hostOf(tab.url);
  return { available: Boolean(host), checked: Boolean(host) && (await AITrSites.has(host)) };
}

async function tabSiteState(tabId) {
  if (!Number.isInteger(tabId) || tabId < 0) return siteMenuState(null);
  try {
    // 没有权限的页面（chrome://、商店）拿不到 url：那里本来也注入不了脚本
    const tab = await chrome.tabs.get(tabId);
    return siteMenuState({ url: tab?.url ?? '' });
  } catch {
    return siteMenuState(null);
  }
}

async function activeSiteState() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    return siteMenuState(tab ? { url: tab.url ?? '' } : null);
  } catch {
    return siteMenuState(null);
  }
}

/** 右键菜单是全局的：跟着当前标签页切换「区域按钮」与「翻译整个 PDF」，以及「翻译这个网站」的勾选。 */
async function syncPageMenus(tabId) {
  const pdf = tabId != null && (await pdfTabs()).has(tabId);
  const site = await tabSiteState(tabId);
  try {
    await chrome.contextMenus.update(ELEMENT_MENU_ID, { visible: !pdf });
    await chrome.contextMenus.update(READER_MENU_ID, { visible: !pdf });
    await chrome.contextMenus.update(SITE_MENU_ID, { visible: !pdf && site.available, checked: site.checked });
    await chrome.contextMenus.update(PDF_MENU_ID, { visible: pdf });
  } catch {
    await createMenu(); // 重建时已按当前标签页决定显隐
  }
}

async function syncActiveTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab?.id != null) await syncPageMenus(tab.id);
  } catch {
    /* 没有可用窗口 */
  }
}

chrome.tabs.onActivated?.addListener(({ tabId }) => {
  syncPageMenus(tabId);
  globalThis.AITrVideoNotice?.onTabActivated(tabId); // 后台翻译视频的提示跟着换到这一页
});
// 同一个标签页打开了别的网站：「翻译这个网站」的勾选要跟着变
chrome.tabs.onUpdated?.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url && tab?.active) syncPageMenus(tabId);
  globalThis.AITrVideoNotice?.onTabUpdated(tabId, changeInfo, tab);
  if (globalThis.AITrEnv?.firefox && changeInfo.url) {
    const url = new URL(changeInfo.url);
    if (url.origin === AITrEnv.accountOrigin && url.pathname === '/extension/firefox/callback'
      && !url.username && !url.password && !url.hash) {
      // Browser-provided tab URL only. PKCE/state are checked in the private extension page.
      chrome.tabs.update(tabId, { url: chrome.runtime.getURL('src/auth/callback.html') + url.search })
        .catch((err) => console.warn('[Huaci] Firefox login callback:', err));
    }
  }
});
// 名单在别处改了（页面上的「关闭整站翻译」、设置页移除）
AITrSites.onChange(() => syncActiveTab());
chrome.windows?.onFocusChanged?.addListener(async (windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) return;
  globalThis.AITrVideoNotice?.onWindowFocused();
  try {
    const [tab] = await chrome.tabs.query({ active: true, windowId });
    if (tab?.id != null) await syncPageMenus(tab.id);
  } catch {
    /* 窗口已关闭 */
  }
});

/** 在 PDF 标签页右边打开翻译页；字节由翻译页自己向该标签页的内容脚本要。 */
async function openPdfTranslation(tab) {
  let source = tab;
  // Edge's embedded PDF viewer can report TAB_ID_NONE (-1) in its menu event.
  // Only use the active outer tab if our top-frame content script identified it as a PDF.
  if (!Number.isInteger(source?.id) || source.id < 0) {
    const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    source = Number.isInteger(active?.id) && active.id >= 0 && (await pdfTabs()).has(active.id) ? active : null;
  }
  const properties = { url: chrome.runtime.getURL(PDF_PAGE) };
  if (source) {
    properties.url += `?tab=${source.id}`;
    properties.openerTabId = source.id;
    if (Number.isInteger(source.index) && source.index >= 0) properties.index = source.index + 1;
    if (Number.isInteger(source.windowId) && source.windowId >= 0) properties.windowId = source.windowId;
  }
  // With no trusted source, open the local file picker rather than reading another page.
  await chrome.tabs.create(properties);
}

/* -------------------------------------------------------------- 双语阅读 */

/** 在页面上播放扫描动画并识别正文；识别完成后由页面发回 reader-open。 */
/**
 * 截图翻译：先截下当前可见区域（这时页面上还没有截图界面），再注入编辑器把图交给它。
 * 截图只在本机传给这个标签页的顶层框架，点编辑窗口里的「翻译」才送去识图。
 */
async function startScreenshot(tab) {
  if (!Number.isInteger(tab?.id) || tab.id < 0) return;
  let image;
  try {
    image = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  } catch (err) {
    console.warn("[Huaci] Could not capture tab:", err?.message);
    return;
  }
  if (!(await ensureContentScript(tab.id))) return;
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [0] }, files: SCREENSHOT_FILES });
    await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [0] },
      func: (data) => { globalThis.AITrScreenshot?.start(data); },
      args: [image],
    });
  } catch (err) {
    console.warn("[Huaci] Could not start screenshot:", err?.message);
  }
}

async function startReader(tab) {
  if (!Number.isInteger(tab?.id) || tab.id < 0) return;
  if (!(await ensureContentScript(tab.id))) return;
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [0] }, files: READER_FILES });
    await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [0] },
      func: () => globalThis.AITrReaderScan?.start(),
    });
  } catch (err) {
    console.warn("[Huaci] Could not start reader:", err?.message);
  }
}

/**
 * 把识别好的文章存进会话存储，在来源标签页右边打开阅读页。
 * 文章只含纯文字与 http(s) 图片地址；阅读页按类型重建元素，不执行网页内容。
 */
async function openReader(tab, article) {
  if (!article || typeof article !== 'object' || !Array.isArray(article.blocks)) throw new Error('Invalid article');
  if (JSON.stringify(article).length > 4_000_000) throw new Error('Article too large');
  const id = crypto.randomUUID();
  const stored = await chrome.storage.session.get('readerIds').catch(() => ({}));
  const ids = (Array.isArray(stored.readerIds) ? stored.readerIds : []).filter((item) => typeof item === 'string');
  ids.push(id);
  const expired = ids.splice(0, Math.max(0, ids.length - READER_KEEP));
  if (expired.length) await chrome.storage.session.remove(expired.map((item) => `reader:${item}`)).catch(() => {});
  const save = () => chrome.storage.session.set({ [`reader:${id}`]: article, readerIds: ids });
  try {
    await save();
  } catch {
    // 配额满了：清掉旧文章再存一次
    const old = ids.filter((item) => item !== id);
    await chrome.storage.session.remove(old.map((item) => `reader:${item}`)).catch(() => {});
    ids.splice(0, ids.length, id);
    await save();
  }
  const properties = { url: chrome.runtime.getURL(`${READER_PAGE}?id=${id}`), openerTabId: tab.id };
  if (Number.isInteger(tab.index) && tab.index >= 0) properties.index = tab.index + 1;
  if (Number.isInteger(tab.windowId) && tab.windowId >= 0) properties.windowId = tab.windowId;
  await chrome.tabs.create(properties);
}

/* -------------------------------------------------------------- 整站翻译 */

/**
 * 勾选「翻译这个网站」：把域名加进名单，各标签页的 site.js 监听名单自行开始翻译；取消勾选则移除、恢复原文。
 * 第一次用会花钱的平台（点数、API Key）开启时先在页面上确认，可以改用本机翻译；只问一次。
 */
async function toggleSite(info, tab) {
  const host = AITrSites.hostOf(info.pageUrl || tab?.url);
  if (!host || !Number.isInteger(tab?.id) || tab.id < 0) {
    console.info("[Huaci] Site translation needs an http(s) page:", info.pageUrl || tab?.url);
    await syncPageMenus(tab?.id);
    return;
  }
  if (!info.checked) {
    await AITrSites.set(host, false);
    return;
  }
  const settings = await AITrSettings.loadSettings();
  const providerId = AITrSettings.siteProvider(settings);
  if (!AITrSettings.isLocal(providerId) && !settings.siteCostConfirmed) {
    let choice = 'cancel';
    if (await ensureContentScript(tab.id)) {
      try {
        const reply = await chrome.tabs.sendMessage(tab.id, {
          type: 'site-confirm',
          providerLabel: AITrSettings.resolveProvider(settings, providerId).label,
          localAvailable: AITrSettings.localSupported(),
        }, { frameId: 0 });
        if (['local', 'continue'].includes(reply?.choice)) choice = reply.choice;
      } catch (err) {
        console.warn("[Huaci] Could not confirm site translation:", err?.message);
      }
    }
    if (choice === 'cancel') {
      console.info("[Huaci] Site translation not enabled:", host);
      await syncPageMenus(tab.id); // 把被 Chrome 自动勾上的选项取消掉
      return;
    }
    await AITrSettings.patchSettings(choice === 'local'
      ? { siteProvider: 'local', siteCostConfirmed: true }
      : { siteCostConfirmed: true });
  }
  await AITrSites.set(host, true);
  // 还没有脚本的旧标签页：注入后 site.js 会自己读名单开始翻译
  await ensureContentScript(tab.id);
}

/** 传统翻译接口识别不了图片，换到这类平台时把「翻译图片」藏起来。 */
async function syncImageMenu(settings) {
  try {
    await chrome.contextMenus.update(IMAGE_MENU_ID, {
      visible: AITrSettings.supportsVision(settings.provider),
    });
  } catch {
    await createMenu();
  }
}

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'local' || !changes.settings) return;
  const settings = await AITrSettings.loadSettings();
  const wasEnabled = AITrSettings.normalize(changes.settings.oldValue).videoEnabled;
  // 关掉视频实时字幕的开关时，正在播的字幕也要停掉（右键视频的菜单项一直都在，不用重建）
  if (wasEnabled && !settings.videoEnabled) await stopAllVideoCaptions();
  try {
    await chrome.contextMenus.update(MENU_ID, { title: await menuTitle() });
  } catch {
    await createMenu();
  }
  await syncImageMenu(settings);
});

/* -------------------------------------------------------------- 页面脚本 */

async function ping(tabId) {
  try {
    const reply = await chrome.tabs.sendMessage(tabId, { type: 'ping' }, { frameId: 0 });
    return Boolean(reply?.ok);
  } catch {
    return false;
  }
}

/** 刚安装、或脚本还没注入的老标签页，按需注入一次。 */
async function ensureContentScript(tabId) {
  if (await ping(tabId)) return true;
  try {
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      files: contentFiles(),
    });
  } catch (err) {
    console.warn("[Huaci] Could not inject scripts:", err?.message);
    return false;
  }
  return ping(tabId);
}

/** manifest 里每组内容脚本，及当前匹配它的标签页。 */
async function tabsByContentScript() {
  try {
    const entries = chrome.runtime.getManifest().content_scripts || [];
    return await Promise.all(entries.map(async (entry) => ({
      entry,
      tabs: await chrome.tabs.query({ url: entry.matches }).catch(() => []),
    })));
  } catch {
    return [];
  }
}

/**
 * 新安装或更新后，已打开的页面里没有可用的内容脚本（更新后只剩联系不上扩展的旧脚本，
 * 它们会自行撤掉，见 lifecycle.js），划词按钮要等刷新页面才出现。这里按 manifest 补注入一次。
 * 已有可用脚本的标签页跳过；休眠的标签页重新载入时会自动注入；注入不了的页面（商店、chrome:// 等）忽略。
 * 主世界的脚本（读视频字幕的 stream-hook.js）只在新安装时补：它不依赖扩展，更新后页面里旧的那份照常工作，
 * 再注入一份会重复包装网页的 fetch。
 */
async function injectOpenTabs(groups, firstInstall) {
  const ready = new Map(); // tabId -> 是否已有可用脚本，每个标签页只 ping 一次
  const hasScript = (tabId) => {
    if (!ready.has(tabId)) ready.set(tabId, ping(tabId));
    return ready.get(tabId);
  };
  const wanted = groups.filter(({ entry }) => firstInstall || entry.world !== 'MAIN');
  const jobs = wanted.flatMap(({ entry, tabs }) => tabs.map(async (tab) => {
    if (tab.id == null || tab.discarded || (await hasScript(tab.id))) return;
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: Boolean(entry.all_frames) },
        files: entry.js,
        world: entry.world || 'ISOLATED',
      });
    } catch {
      /* 没有权限注入的页面 */
    }
  }));
  await Promise.all(jobs);
}

/* ---------------------------------------------------------------- 翻译流 */

/**
 * info.selectionText 会把换行压成空格，所以优先用 content script 上报的原始文本，
 * 只有在两者「压平后」一致时才敢用，避免用到过期的选区。
 */
function pickText(cached, fromMenu) {
  const flat = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  if (cached && flat(cached) === flat(fromMenu)) return cached;
  return String(fromMenu || '').trim();
}

const translationRuns = new Map();
async function startTranslation({ tabId, text, providerId, targetId, fresh = false }) {
  if (!tabId || !text) return;
  translationRuns.get(tabId)?.abort();
  const controller = new AbortController();
  translationRuns.set(tabId, controller);

  const stored = await AITrSettings.loadSettings();
  const settings = AITrSettings.normalize({ ...stored,
    provider: AITrSettings.PROVIDERS[providerId] ? providerId : stored.provider,
    target: AITrSettings.TARGETS[targetId] ? targetId : stored.target,
  });
  const provider = AITrSettings.resolveProvider(settings);

  const truncated = text.length > AITrLang.MAX_TEXT_LENGTH;
  const payload = truncated ? text.slice(0, AITrLang.MAX_TEXT_LENGTH) : text;

  if (!(await ensureContentScript(tabId)) || controller.signal.aborted) return;

  let port;
  try {
    port = chrome.tabs.connect(tabId, { name: PORT_NAME, frameId: 0 });
  } catch {
    return;
  }

  let closed = false;
  const stop = () => {
    closed = true;
    controller.abort();
    if (translationRuns.get(tabId) === controller) translationRuns.delete(tabId);
  };
  port.onDisconnect.addListener(stop);
  port.onMessage.addListener((message) => {
    if (message?.type === 'cancel') stop();
  });

  const post = (message) => {
    if (closed) return;
    try {
      port.postMessage(message);
    } catch {
      closed = true;
    }
  };

  post({
    type: 'start',
    text: payload,
    truncated,
    target: AITrSettings.targetMenu(settings),
    targetId: settings.target,
    // 本机翻译时只列已下载的目标语言，弹窗里另有「下载更多语言…」
    targets: await AITrLocal.limit(AITrSettings.targetList(), { providerId: settings.provider, keep: settings.target }),
    moreLanguages: AITrSettings.isLocal(settings.provider) && AITrLocal.supported(),
    provider: { id: provider.id, label: provider.label, model: provider.model },
    providers: AITrSettings.providerList(settings.provider),
    showOriginal: settings.showOriginal,
  });

  const startedAt = Date.now();
  const incognito = await chrome.tabs.get(tabId).then((tab) => tab?.incognito === true, () => false);
  try {
    let received = false;
    for await (const chunk of AITrProviders.translate({ text: payload, settings, surface: 'selection', signal: controller.signal, fresh, incognito })) {
      if (closed) return;
      received = true;
      post({ type: 'delta', chunk });
    }
    if (!received) {
      post({ type: 'error', message: t("模型没有返回任何内容，重试或换个模型试试") });
      return;
    }
    post({ type: 'done', elapsed: Date.now() - startedAt });
  } catch (err) {
    if (closed || controller.signal.aborted || err?.name === 'AbortError') return;
    post({
      type: 'error',
      message: String(err?.message || err) || t("翻译失败"),
      action: err?.action || null,
    });
  }
  // 端口由页面侧关闭：紧跟在 postMessage 后面 disconnect 有丢消息的风险。
}

/* ---------------------------------------------------------------- 视频字幕 */

/**
 * 截取和识别都在 offscreen 文档里做（见 src/offscreen/offscreen.js），
 * 字幕由它经长连接直接推给页面，不经过这里。后台只负责开关。
 */

/** 并发创建会报 "Only a single offscreen document may be created"，所以共用同一个创建任务。 */
let offscreenTask = null;

async function hasOffscreen() {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  return contexts.length > 0;
}

async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  offscreenTask ??= chrome.offscreen
    .createDocument({
      url: OFFSCREEN_URL,
      reasons: ['USER_MEDIA', 'WORKERS'],
      justification: t("读取视频的声音，做语音识别，生成视频字幕；在本机找出图片里文字的位置"),
    })
    .finally(() => {
      offscreenTask = null;
    });
  await offscreenTask;
}

/**
 * 图片翻译：在本机找出每一行文字的位置（见 src/offscreen/text-detect.js）。图片只交给本机的 offscreen 文档，不联网。
 * 只收送检用的 data: 图片，不收网址。Firefox 没有 offscreen 文档，直接回错误，页面退回按笔画勾形状。
 */
async function detectText({ image, frame }) {
  if (!chrome.offscreen) throw new Error('detect_unsupported');
  const share = (v) => typeof v === 'number' && v > 0 && v <= 1;
  if (!/^data:image\/(jpeg|png|webp);base64,/.test(String(image)) || !share(frame?.w) || !share(frame?.h)) throw new Error('detect_invalid');
  await ensureOffscreen();
  const reply = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'text-detect', image, frame: { w: frame.w, h: frame.h } });
  if (!reply?.ok) throw new Error(reply?.error || 'detect_failed');
  return reply.lines;
}

/** 问 offscreen 文档：这个标签页的字幕是不是正开着。 */
async function videoRunning(tabId) {
  if (!(await hasOffscreen())) return false;
  try {
    return Boolean(await chrome.runtime.sendMessage({ target: 'offscreen', type: 'video-running', tabId }));
  } catch {
    return false;
  }
}

/** 关掉总开关时，把所有标签页正在播的字幕一起停掉。 */
async function stopAllVideoCaptions() {
  try {
    if (!(await hasOffscreen())) return;
    await chrome.runtime.sendMessage({ target: 'offscreen', type: 'video-stop-all' });
  } catch {
    /* offscreen 文档已经不在了，那就没有在播的字幕 */
  }
}

/** tabCapture 的报错是英文，换成用户看得懂的说法。 */
function captureErrorText(err) {
  const raw = String(err?.message || err);
  if (/not been invoked/i.test(raw)) {
    return t("没有拿到截取这个标签页的授权，请从视频的右键菜单或扩展图标重新打开");
  }
  if (/active stream/i.test(raw)) return t("这个标签页的声音正被别的程序截取（比如录屏或其他扩展）");
  return t("无法截取这个标签页的声音：$1", [raw]);
}

/**
 * 开关某个标签页的视频字幕：开着就关，关着就开。
 * 只能由用户操作触发（右键菜单、扩展图标弹窗）：tabCapture 要求扩展在这个页面上
 * 「被调用过」，也就是拿到了 activeTab 授权。
 */
async function toggleVideoCaptions({ tabId, frameId = 0, srcUrl = '' }) {
  // 「再点一次就关」不受总开关影响：关掉开关时也要能把正在播的停下
  if (await videoRunning(tabId)) {
    await chrome.runtime.sendMessage({ target: 'offscreen', type: 'video-stop', tabId }).catch(() => {});
    return;
  }
  const settings = await AITrSettings.loadSettings();
  // 总开关关着时入口本来就不该出现，这里再兜一层，挡住旧页面里残留的入口
  if (!settings.videoEnabled) return;
  try {
    await chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, files: ['src/lib/languages.js', 'src/lib/messages.js', 'src/lib/i18n.js', 'src/lib/requests.js', VIDEO_FILE] });
  } catch (err) {
    console.warn("[Huaci] Could not show captions:", err?.message);
    return;
  }

  const lang = AITrSettings.videoLang(settings, await Promise.resolve().then(() => chrome.tabs.detectLanguage(tabId)).catch(() => ''));
  const cloud = settings.videoCloud;
  const langLabel = cloud ? t("$1（云端识别）", [lang.label]) : lang.label;
  const show = (message) =>
    chrome.tabs
      .sendMessage(tabId, { srcUrl, langLabel, langName: lang.label, ...message }, { frameId })
      .catch((err) => {
        console.warn("[Huaci] Caption message failed:", err?.message);
      });

  try {
    await ensureOffscreen();
  } catch (err) {
    await show({ type: 'video-error', message: t("无法启动语音识别：$1", [err?.message || err]) });
    return;
  }
  // 流 ID 放到最后拿：它有有效期，拿到后要尽快交给 offscreen 去用
  let streamId;
  try {
    streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
  } catch (err) {
    console.warn("[Huaci] Tab capture failed:", err?.message);
    await show({ type: 'video-error', message: captureErrorText(err) });
    return;
  }
  await show({
    type: 'video-start',
    streamId,
    lang: lang.id,
    cloud,
    translate: settings.videoTranslate,
    targetId: settings.target,
    providerId: settings.provider,
  });
}

AITrVideoFile.init({ ensureOffscreen });
// 整份视频翻译：字幕浮层连回来认领任务（见 lib/video-file.js）
chrome.runtime.onConnect.addListener((port) => AITrVideoFile.onConnect(port));
// 后台翻译的右下角提示（见 lib/video-notice.js）；换标签页、换窗口、刷新页面时跟过去，见各自的事件监听
chrome.runtime.onConnect.addListener((port) => AITrVideoNotice.onConnect(port));

/**
 * 右键视频「翻译这个视频」：这个标签页正开着实时字幕就关掉；YouTube / Bilibili 或带原生字幕轨的
 * 在线视频优先走现成字幕轨双语翻译（零识别延迟）；能整份下载的视频文件做整份翻译；
 * 其余分段串流视频在打开了实时字幕（实验）时改走实时字幕，否则由浮层说明翻不了。
 */
async function translateVideo(info, tab) {
  const frameId = info.frameId ?? 0;
  const srcUrl = info.srcUrl || '';
  if (await videoRunning(tab.id)) {
    await chrome.runtime.sendMessage({ target: 'offscreen', type: 'video-stop', tabId: tab.id }).catch(() => {});
    return;
  }
  // 优先尝试在线流媒体字幕轨（6 个视频平台 / HTML5 <track>）：页面确认这个视频真有字幕轨才回 handled，
  // 没有字幕轨的视频照常往下走整份翻译或实时字幕
  try {
    const reply = await chrome.tabs.sendMessage(tab.id, { type: 'stream-subtitles-toggle', srcUrl }, { frameId });
    if (reply?.handled) return;
  } catch {
    /* 页面尚未注入或无字幕轨控制器，继续按原逻辑分流 */
  }
  const settings = await AITrSettings.loadSettings();
  if (settings.videoEnabled && !AITrVideoFile.isFileUrl(srcUrl)) {
    await toggleVideoCaptions({ tabId: tab.id, frameId, srcUrl });
    return;
  }
  await AITrVideoFile.open({ tabId: tab.id, frameId, srcUrl, title: tab.title || '', pageUrl: info.pageUrl || tab.url || '', incognito: tab.incognito === true });
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === VIDEO_MENU_ID && tab?.id) {
    await translateVideo(info, tab);
    return;
  }
  // 自动识别还是先框选，由页面按设置里的默认入口决定
  if (info.menuItemId === IMAGE_MENU_ID && tab?.id) {
    if (!(await ensureContentScript(tab.id))) return;
    try {
      await chrome.tabs.sendMessage(
        tab.id,
        { type: 'translate-image', srcUrl: info.srcUrl },
        { frameId: info.frameId ?? 0 }
      );
    } catch (err) {
      console.warn("[Huaci] Could not translate image:", err?.message);
    }
    return;
  }
  if (info.menuItemId === PDF_MENU_ID) {
    await openPdfTranslation(tab);
    return;
  }
  if (info.menuItemId === SCREENSHOT_MENU_ID) {
    await startScreenshot(tab);
    return;
  }
  if (info.menuItemId === READER_MENU_ID) {
    await startReader(tab);
    return;
  }
  if (info.menuItemId === SITE_MENU_ID) {
    await toggleSite(info, tab);
    return;
  }
  if (info.menuItemId === ELEMENT_MENU_ID && tab?.id) {
    if (!(await ensureContentScript(tab.id))) return;
    try {
      const reply = await chrome.tabs.sendMessage(tab.id, { type: 'add-element-rule' }, { frameId: 0 });
      if (!reply?.ok) console.warn("[Huaci] Could not add region rule:", reply?.error);
    } catch (err) {
      console.warn("[Huaci] Could not add region rule:", err?.message);
    }
    return;
  }
  if (info.menuItemId !== MENU_ID || !tab?.id) return;
  const frameId = info.frameId ?? 0;
  const cached = selections.get(`${tab.id}:${frameId}`)?.text;
  const text = pickText(cached, info.selectionText);
  await startTranslation({ tabId: tab.id, text });
});

/* ---------------------------------------------------------------- 消息 */

// 翻译面板的托管流式翻译：只接受扩展自己的页面，一个连接对应一次请求，页面断开即取消。
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'hosted-stream') return;
  const sender = port.sender || {};
  if (sender.id !== chrome.runtime.id || !String(sender.url || '').startsWith(chrome.runtime.getURL(''))) {
    port.disconnect();
    return;
  }
  const controller = new AbortController();
  let started = false;
  let closed = false;
  port.onDisconnect.addListener(() => { closed = true; controller.abort(); });
  const post = (message) => {
    if (closed) return;
    try { port.postMessage(message); } catch { closed = true; }
  };
  port.onMessage.addListener(async (message) => {
    if (started) return;
    started = true;
    try {
      for await (const chunk of AITrAccount.translateStream({
        text: String(message?.text || ''), target: message?.target, source: message?.source, glossary: message?.glossary, surface: message?.surface, signal: controller.signal,
      })) post({ type: 'delta', chunk });
      post({ type: 'done' });
    } catch (err) {
      if (closed || controller.signal.aborted || err?.name === 'AbortError') return;
      post({ type: 'error', error: String(err?.message || err), action: err?.action || null });
    }
  });
});

// One port owns one request. Closing an overlay or replacing an image aborts the fetch.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'ai-translation-request') return;
  const controller = new AbortController();
  let started = false;
  port.onDisconnect.addListener(() => controller.abort());
  port.onMessage.addListener(async (message) => {
    if (started) return;
    started = true;
    let reply;
    try {
      const stored = await AITrSettings.loadSettings();
      const settings = AITrSettings.normalize({ ...stored, provider: message.providerId || stored.provider, target: message.targetId || stored.target });
      // fresh：用户点了「重新识别 / 重新翻译」，不用本机缓存，新结果覆盖旧的
      // incognito：无痕窗口里的使用不计入自愿分享的功能统计（见 lib/usage.js）
      const options = { settings, signal: controller.signal, fresh: message.fresh === true, incognito: port.sender?.tab?.incognito === true };
      if (message.type === 'read-image') {
        const result = await AITrProviders.readImageText({ ...options, image: message.image, imageSize: message.imageSize, purpose: message.purpose, surface: message.surface === 'screenshot' ? 'screenshot' : 'image', model: AITrSettings.visionModel(settings.provider) });
        reply = { ok: true, blocks: result.blocks };
      } else if (message.type === 'detect-text') {
        reply = { ok: true, lines: await detectText(message) };
      } else if (message.type === 'translate-batch') {
        // refused：平台拒绝处理（内容审查）、保留了原文的段落序号，整站翻译据此在页面上提示
        let refused = [];
        const texts = await AITrProviders.translateBatch({ ...options, texts: message.texts, whole: message.whole, surface: message.surface, onRefused: (list) => { refused = list; } });
        reply = { ok: true, texts, refused };
      } else if (message.type === 'cache-lookup') {
        // 只查本机缓存（几毫秒）：区域 / 整站翻译先把命中的段落写上去，剩下的再发 translate-batch
        reply = { ok: true, texts: await AITrProviders.lookupBatch({ ...options, texts: message.texts, whole: message.whole, surface: message.surface }) };
      } else if (message.type === 'alternatives') {
        // 划词弹窗里点译文的词：内容脚本不能直接请求接口，由这里代发
        const result = await AITrProviders.alternatives({
          source: String(message.source || ''), translation: String(message.translation || ''),
          start: Number(message.start), end: Number(message.end),
          settings, targetId: settings.target, noteId: message.noteId, signal: controller.signal, incognito: options.incognito,
        });
        reply = { ok: true, source: result.source, options: result.options };
      } else if (message.type === 'translate-caption') {
        const start = Date.now();
        const text = await AITrProviders.translateCaption({ ...options, text: message.text, context: message.context });
        reply = { ok: true, text, elapsed: Date.now() - start };
      } else { throw new Error('Unknown translation request'); }
    } catch (error) {
      reply = { ok: false, error: String(error?.message || error), action: error?.action || null };
    }
    if (!controller.signal.aborted) {
      try { port.postMessage(reply); } catch { controller.abort(); }
    }
  });
});

/**
 * 扩展登录完成后的收尾：引导结束；还没配置任何 API Key 时直接切到点数翻译。
 * 然后回到发起登录的页面并关掉回调页；发起页已关闭（或从弹窗发起）时把回调页换成设置页。
 */
async function finishLogin(callbackUrl, callbackTab) {
  const { returnTabId } = await AITrAccount.completeLogin(callbackUrl);
  await chrome.storage.local.set({ onboarding: 'done' });
  const settings = await AITrSettings.loadSettings();
  // 已选本机翻译的用户不改：它不需要 Key，本来就能用
  if (!AITrSettings.isHosted(settings.provider) && !AITrSettings.isLocal(settings.provider)
    && !AITrSettings.KEY_PROVIDERS.some((id) => settings[id]?.apiKey)) {
    await AITrSettings.patchSettings({ provider: 'hosted' });
  }
  const returnTab = returnTabId != null ? await chrome.tabs.get(returnTabId).catch(() => null) : null;
  if (returnTab) {
    await chrome.tabs.update(returnTab.id, { active: true });
    await chrome.tabs.remove(callbackTab.id).catch(() => {});
  } else {
    await chrome.tabs.update(callbackTab.id, { url: chrome.runtime.getURL('src/options/options.html') });
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const type = message?.type;
  if (type === 'get-ui-messages') {
    AITrI18n.ready.then(() => sendResponse(AITrI18n.snapshot()));
    return true;
  }
  if (type === 'set-default-target') {
    if (!AITrSettings.TARGETS[message.targetId]) { sendResponse({ ok: false }); return false; }
    AITrSettings.patchSettings({ target: message.targetId }).then(() => sendResponse({ ok: true }));
    return true;
  }

  // 整站翻译：跨源子框架（如 nozomi.2ch.sc 嵌在 2ch.sc 里）读不到顶层网址，按浏览器给的标签页网址回答顶层域名
  if (type === 'site-top-host') {
    sendResponse({ host: sender.id === chrome.runtime.id ? AITrSites.hostOf(sender.tab?.url) : '' });
    return false;
  }

  if (type === 'ping') {
    sendResponse({ ok: true });
    return false;
  }

  // 扩展页面（阅读、PDF、图片、翻译面板）直接调用接口，计数交给这里串行写入。不接受内容脚本：它们的请求本来就经过这里。
  if (type === 'usage-count') {
    if (sender.id === chrome.runtime.id && String(sender.url || '').startsWith(chrome.runtime.getURL(''))) {
      AITrUsage.record({ feature: message.feature, provider: message.provider, ok: message.ok === true, incognito: sender.tab?.incognito === true });
    }
    return false;
  }

  // 设置页的商店评价邀请（lib/review.js）：只接受扩展自己的页面
  if (type === 'review-check' || type === 'review-action') {
    if (sender.id !== chrome.runtime.id || !String(sender.url || '').startsWith(chrome.runtime.getURL(''))) return false;
    const task = type === 'review-check' ? AITrReview.check() : AITrReview.act(message.action).then(() => false);
    task.then((show) => sendResponse({ ok: true, show }), () => sendResponse({ ok: false, show: false }));
    return true;
  }

  // 设置页「查看待发送的内容」
  if (type === 'usage-pending') {
    if (sender.id !== chrome.runtime.id || !String(sender.url || '').startsWith(chrome.runtime.getURL(''))) return false;
    AITrUsage.pending().then((rows) => sendResponse({ ok: true, rows }), () => sendResponse({ ok: false, rows: [] }));
    return true;
  }

  // 用词偏好：划词弹窗里换了说法后记下来（只存在本机，见 lib/terms.js）。只接受本扩展的页面与内容脚本
  if ((type === 'terms-remember' || type === 'terms-forget') && sender.id === chrome.runtime.id) {
    const task = type === 'terms-remember'
      ? AITrTerms.remember({ source: message.source, from: message.from, to: message.to, target: message.target })
      : AITrTerms.forget(String(message.id || '')).then(() => null);
    task.then((entry) => sendResponse({ ok: true, entry }))
      .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
    return true;
  }

  // 图片翻译：图没有 CORS 头、页面里读不到像素时由这里取回字节（不带 Cookie，只交出位图，见 lib/image-fetch.js）
  if (type === 'fetch-image') {
    if (sender.id !== chrome.runtime.id || !sender.tab) return false;
    AITrImageFetch.fetchImage(message.url)
      .then((image) => sendResponse({ ok: true, ...image }))
      .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
    return true;
  }

  // 整份视频翻译：offscreen 文档报来的下载、识别进度与结果
  if (type === 'video-file-event') {
    AITrVideoFile.onOffscreenEvent(message, sender);
    return false;
  }
  // 浮层、右下角卡片、设置页与弹窗打开「视频翻译」页（id 只用来定位那一条）
  if (type === 'open-video-viewer' && sender.id === chrome.runtime.id) {
    AITrVideoFile.openViewer(String(message.id || '')).catch(() => {});
    return false;
  }
  // 「视频翻译」页：正在翻的视频与进度、取消。只接受扩展自己的页面
  const fromOwnPage = sender.id === chrome.runtime.id && String(sender.url || '').startsWith(chrome.runtime.getURL(''));
  if (type === 'video-file-jobs' && fromOwnPage) {
    sendResponse({ ok: true, jobs: AITrVideoFile.running() });
    return false;
  }
  if (type === 'video-file-choose' && fromOwnPage) {
    sendResponse({ ok: AITrVideoFile.chooseLanguage(String(message.id || ''), message.lang) });
    return false;
  }
  // TikTok 的整份翻译（TikTok 拦掉了视频上的右键，见 lib/tiktok.js）：扩展图标弹窗，或页面右下角的浮动按钮
  if (type === 'video-file-tiktok' && fromOwnPage && Number.isInteger(message.tabId)) {
    AITrVideoFile.openTikTok(message.tabId).catch((err) => console.warn('[Huaci] TikTok video:', err?.message));
    return false;
  }
  // 视频翻译右下角卡片上的点击与 ×（content/video-notice.js）：用一次性消息，后台闲置停掉后也能唤醒（见 lib/video-notice.js）
  if (type === 'video-notice-act' && sender.id === chrome.runtime.id && sender.tab?.id != null && (sender.frameId ?? 0) === 0
    && ['open', 'dismiss'].includes(message.action)) {
    AITrVideoNotice.act(message.action, String(message.id || '')).catch(() => {});
    sendResponse({ ok: true });
    return false;
  }
  // 浮动按钮（content/tiktok.js）只能翻它所在的那个标签页：标签页与地址都取浏览器给的 sender，只认顶层框架
  const tiktokButton = sender.id === chrome.runtime.id && sender.tab?.id != null && (sender.frameId ?? 0) === 0 && globalThis.AITrTikTok?.isPage(sender.url);
  if (type === 'video-file-tiktok-ready' && tiktokButton) {
    sendResponse({ ok: Boolean(chrome.offscreen) });
    return false;
  }
  // 按钮上的 ×：关掉设置里的「TikTok 页面上的翻译按钮」，所有 TikTok 标签页都不再显示（设置页可重新打开）
  if (type === 'video-file-tiktok-hide' && tiktokButton) {
    AITrSettings.patchSettings({ tiktokButton: false }).then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
    return true;
  }
  if (type === 'video-file-tiktok-page' && tiktokButton) {
    AITrVideoFile.openTikTok(sender.tab.id).catch((err) => console.warn('[Huaci] TikTok video:', err?.message));
    sendResponse({ ok: true });
    return false;
  }
  if (type === 'video-file-cancel' && fromOwnPage) {
    AITrVideoFile.cancel(String(message.id || ''));
    sendResponse({ ok: true });
    return false;
  }

  // 双语阅读：只接受本扩展注入到顶层框架的识别脚本
  if (type === 'reader-open') {
    const tab = sender.tab;
    if (sender.id !== chrome.runtime.id || !tab || (sender.frameId ?? 0) !== 0) return false;
    openReader(tab, message.article)
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
    return true;
  }

  // 只采信顶层框架的上报：PDF 阅读器内部还嵌着同地址的子框架
  if (type === 'page-kind') {
    const tab = sender.tab;
    if (tab?.id != null && (sender.frameId ?? 0) === 0) {
      setPdfTab(tab.id, Boolean(message.pdf)).then(() => {
        if (tab.active) syncPageMenus(tab.id);
      });
    }
    return false;
  }

  if (type === 'selection') {
    const tabId = sender.tab?.id;
    if (tabId != null) {
      const key = `${tabId}:${sender.frameId ?? 0}`;
      if (message.text) selections.set(key, { text: message.text, at: Date.now() });
      else selections.delete(key);
    }
    updateMenuVisibility(message.text);
    // 选中文字多半接着要翻译：先把到用户端的连接建好（只在点数翻译时，最多每 30 秒一次）
    if (message.text) globalThis.AITrAccount?.warm().catch(() => {});
    return false;
  }

  // 右键（区域、图片翻译之前）与打开翻译面板时预热连接；请求地址固定，不接受页面传入的参数。
  if (type === 'hosted-warm') {
    globalThis.AITrAccount?.warm().catch(() => {});
    return false;
  }

  // 识图 + 翻译一次做完，内容脚本只负责显示
  // 只做识别，不翻译。长图会切成多块分别识别，
  // 合并去重之后再统一翻译，避免同一段话被翻两次。
  if (type === 'read-image') {
    (async () => {
      try {
        const stored = await AITrSettings.loadSettings();
        const settings = AITrSettings.normalize({ ...stored, provider: message.providerId || stored.provider });
        const result = await AITrProviders.readImageText({
          image: message.image,
          imageSize: message.imageSize,
          purpose: message.purpose,
          settings,
          model: AITrSettings.visionModel(settings.provider),
          fresh: message.fresh === true,
          incognito: sender.tab?.incognito === true,
        });
        sendResponse({ ok: true, blocks: result.blocks });
      } catch (err) {
        sendResponse({ ok: false, error: String(err?.message || err), action: err?.action || null });
      }
    })();
    return true; // 异步回复
  }

  // 内容脚本不能直接请求接口（会受页面 CORS 限制），统一由这里代发
  if (type === 'translate-batch') {
    (async () => {
      try {
        const stored = await AITrSettings.loadSettings();
        const settings = AITrSettings.normalize({ ...stored, provider: message.providerId || stored.provider, target: message.targetId || stored.target });
        const texts = await AITrProviders.translateBatch({ texts: message.texts, whole: message.whole, settings, surface: message.surface, fresh: message.fresh === true, incognito: sender.tab?.incognito === true });
        sendResponse({ ok: true, texts });
      } catch (err) {
        sendResponse({ ok: false, error: String(err?.message || err) });
      }
    })();
    return true; // 异步回复
  }

  // 视频字幕逐行翻译。和 translate-batch 一样，内容脚本不能直接请求接口，由这里代发
  if (type === 'translate-caption') {
    (async () => {
      const startedAt = Date.now();
      try {
        const stored = await AITrSettings.loadSettings();
        const settings = AITrSettings.normalize({ ...stored, provider: message.providerId || stored.provider, target: message.targetId || stored.target });
        const text = await AITrProviders.translateCaption({
          text: message.text,
          context: message.context,
          settings,
          incognito: sender.tab?.incognito === true,
        });
        const elapsed = Date.now() - startedAt;
        // 翻译延迟只能用真实 Key 量，留一条日志方便对照
        const provider = AITrSettings.resolveProvider(settings);
        console.info(t("[划词] 字幕翻译 $1ms（$2 $3）", [elapsed, provider.label, provider.model]));
        sendResponse({ ok: true, text, elapsed });
      } catch (err) {
        sendResponse({ ok: false, error: String(err?.message || err), action: err?.action || null });
      }
    })();
    return true; // 异步回复
  }

  if (type === 'retranslate') {
    startTranslation({
      tabId: sender.tab?.id,
      text: message.text,
      providerId: message.providerId,
      targetId: message.targetId,
      fresh: message.fresh === true, // 弹窗里的「重新翻译」：不用本机缓存
    });
    return false;
  }

  if (type === 'open-options') {
    // 视频翻译的报错（语言包没装等）直接打开设置页的视频卡片
    if (message.section === 'video' && sender.id === chrome.runtime.id) chrome.tabs.create({ url: chrome.runtime.getURL('src/options/options.html#video') });
    else chrome.runtime.openOptionsPage();
    return false;
  }

  // 划词弹窗的「下载更多语言…」：内容脚本没有 tabs 权限，由这里打开设置页的本机翻译卡片
  if (type === 'open-local-download') {
    AITrLocal.openDownloads();
    return false;
  }

  // 扩展图标弹窗里的入口：播放器拦掉右键、点不到视频菜单项时用它
  if (type === 'video-toggle') {
    if (message.tabId != null) toggleVideoCaptions({ tabId: message.tabId });
    return false;
  }

  /* ---------------------------------------------------------- 账户与托管翻译 */

  // 用户端页面只能通知核对状态；完整来源（含本地端口）与顶层框架均由后台核验。
  // 页面不能直接设置登录状态，也拿不到刷新返回的账户数据。
  if (type === 'account-web-changed') {
    if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || !sender.tab || !AITrEnv.isAccountPage(sender.url)) return false;
    AITrAccount.refresh()
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  // 账户操作只接受扩展自己的页面（设置页、弹窗、翻译面板）发来的消息，网页内容脚本不能调用。
  const fromExtensionPage = sender.id === chrome.runtime.id && String(sender.url || '').startsWith(chrome.runtime.getURL(''));
  const accountReply = (task) => {
    task.then((status) => sendResponse({ ok: true, status }))
      .catch((err) => sendResponse({ ok: false, error: String(err?.message || err), code: err?.code || null }));
    return true;
  };
  // 授权页开在发起页所在的窗口；弹窗没有标签页，落到当前窗口
  if (type === 'account-login' && fromExtensionPage) {
    return accountReply(AITrAccount.login({ windowId: sender.tab?.windowId, tabId: sender.tab?.id }));
  }
  // 回调页（src/auth/callback.html）交回授权结果：换取令牌后回到发起登录的页面
  if (type === 'account-callback' && fromExtensionPage && sender.tab) {
    finishLogin(String(message.url || ''), sender.tab)
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: String(err?.message || err), code: err?.code || null }));
    return true;
  }
  if (type === 'account-logout' && fromExtensionPage) return accountReply(AITrAccount.logout());
  // 设置页引导里的「免费试用」：安装时没领到（离线）时手动领取，并打开欢迎页
  if (type === 'account-guest' && fromExtensionPage) {
    // 开发版的「清除并模拟新安装」（fresh）：先让服务端重置本机网络的领取记录与浏览器标记
    // （服务端需设置 DEV_TRIAL_RESET=1），再像新安装一样领取并打开欢迎页。
    const fresh = Boolean(message.fresh) && AITrEnv.dev;
    return accountReply((fresh ? AITrAccount.devResetTrial() : Promise.resolve())
      .then(() => AITrAccount.claimGuest())
      .then((url) => {
        if (url) chrome.tabs.create({ url, windowId: sender.tab?.windowId });
        return AITrAccount.refresh();
      }));
  }
  if (type === 'account-refresh' && fromExtensionPage) return accountReply(AITrAccount.refresh());
  if (type === 'hosted-translate' && fromExtensionPage) {
    AITrAccount.translate({ texts: message.texts, target: message.target, source: message.source, glossary: message.glossary, surface: message.surface })
      .then((texts) => sendResponse({ ok: true, texts }))
      .catch((err) => sendResponse({ ok: false, error: String(err?.message || err), action: err?.action || null }));
    return true;
  }
  if (type === 'hosted-alternatives' && fromExtensionPage) {
    const { source, translation, start, end, target, note } = message;
    AITrAccount.alternatives({ source, translation, start, end, target, note })
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((err) => sendResponse({ ok: false, error: String(err?.message || err), action: err?.action || null }));
    return true;
  }
  if (type === 'hosted-read-image' && fromExtensionPage) {
    AITrAccount.readImageText({ image: message.image, purpose: message.purpose, surface: message.surface })
      .then((raw) => sendResponse({ ok: true, raw }))
      .catch((err) => sendResponse({ ok: false, error: String(err?.message || err), action: err?.action || null }));
    return true;
  }

  if (type === 'test-provider') {
    (async () => {
      try {
        const settings = await AITrSettings.loadSettings();
        const result = await AITrProviders.testConnection({
          settings,
          providerId: message.providerId,
        });
        sendResponse({ ok: true, ...result });
      } catch (err) {
        sendResponse({ ok: false, error: String(err?.message || err) });
      }
    })();
    return true; // 异步回复
  }

  return false;
});

/* 标签页关掉后清掉它的选区缓存 */
chrome.tabs.onRemoved.addListener((tabId) => {
  translationRuns.get(tabId)?.abort();
  translationRuns.delete(tabId);
  setPdfTab(tabId, false);
  for (const key of selections.keys()) {
    if (key.startsWith(`${tabId}:`)) selections.delete(key);
  }
});

/* ------------------------------------------------------------ 快捷键翻译 */

/** 取某个标签页最近一次上报的选中文字；缓存空了就直接问页面。 */
async function selectionForTab(tabId) {
  let best = null;
  for (const [key, value] of selections) {
    if (!key.startsWith(`${tabId}:`)) continue;
    if (!best || value.at > best.at) best = value;
  }
  if (best?.text) return best.text;
  // service worker 重启过，缓存就空了
  try {
    const reply = await chrome.tabs.sendMessage(tabId, { type: 'get-selection' }, { frameId: 0 });
    return reply?.text || '';
  } catch {
    return '';
  }
}

/** 快捷键没生效时，这里是唯一的线索来源，所以每个提前退出都要说明原因。 */
const shortcutLog = (reason) => console.info(t("[划词] 快捷键未触发翻译：$1", [reason]));

async function onShortcut(command, tab) {
  if (command !== 'translate-selection') return;

  const settings = await AITrSettings.loadSettings();
  if (!settings.shortcut) {
    shortcutLog(t("设置里已关闭「快捷键翻译」"));
    return;
  }

  // onCommand 会直接带上触发时的标签页，优先用它。
  // 不要用 tabs.query({ currentWindow: true })：service worker 没有所属窗口，
  // 那个筛选条件在这里不可靠，会查不到任何标签页。
  let tabId = tab?.id;
  if (tabId == null) {
    const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    tabId = active?.id;
  }
  if (tabId == null) {
    shortcutLog(t("拿不到当前标签页"));
    return;
  }

  // 先确保页面脚本在位，否则问不到选区（刚重载扩展、或标签页是旧的）
  if (!(await ensureContentScript(tabId))) {
    shortcutLog(t("浏览器不允许在这个页面运行扩展脚本。"));
    return;
  }

  const text = await selectionForTab(tabId);
  if (!text) {
    shortcutLog(t("当前没有选中任何文字"));
    return;
  }
  // 与右键菜单同一套规则
  if (!AITrLang.shouldOffer(text)) {
    shortcutLog(t("选中的内容没有可翻译的文字"));
    return;
  }

  await startTranslation({ tabId, text });
}

// 加一层保护：万一代码已更新而 Chrome 仍在用缓存的旧 manifest，
// chrome.commands 会是 undefined。直接在顶层访问会抛错并让整个
// service worker 加载失败，连右键菜单一起挂掉。
if (chrome.commands?.onCommand) {
  chrome.commands.onCommand.addListener((command, tab) => {
    onShortcut(command, tab).catch((err) => shortcutLog(String(err?.message || err)));
  });
} else {
  console.warn("[Huaci] chrome.commands is unavailable. Reload the extension to enable keyboard shortcuts.");
}
