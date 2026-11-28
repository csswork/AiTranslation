/**
 * 「视频翻译」页（见 docs/extension/video-file-translation.md）：翻好的视频列表、播放器和整篇双语字幕，
 * 以及正在翻的视频与进度。记录来自 lib/video-library.js（本机 IndexedDB），进度问后台（video-file-jobs）。
 * 地址里的 #id 选中那一条（右下角卡片、浮层的「新页面看」都这样打开）。
 * 外观跟双语阅读页一致：配色与明暗读 chrome.storage.local 的 readerStyle（两页共用，见 reader/theme.css）。
 * 列表粘在左侧，每行可以删除（原位置留几秒「撤销」）；字幕列表里的译文可以直接改，改动存回记录（editCue）。
 */
(() => {
  const t = (...args) => AITrI18n.t(...args);
  const Library = globalThis.AITrVideoLibrary;
  const $ = (id) => document.getElementById(id);
  const el = {
    bar: $('bar'), schemeButton: $('schemeButton'),
    runningWrap: $('runningWrap'), running: $('running'), list: $('list'), empty: $('empty'), total: $('total'),
    detail: $('detail'), placeholder: $('placeholder'), stage: $('stage'), video: $('video'),
    caption: $('caption'), captionTr: $('captionTr'), captionOrig: $('captionOrig'),
    title: $('title'), titleOrig: $('titleOrig'), info: $('info'), source: $('source'), warning: $('warning'), fileNote: $('fileNote'),
    cues: $('cues'),
  };
  /** 两句之间停顿不到这么久就留着上一句，免得字幕一闪一闪。 */
  const HOLD_MS = 600;
  /** 用户自己滚过页面后，这么久之内字幕列表不自动跟着播放滚。 */
  const MANUAL_MS = 4000;
  const UNDO_MS = 6000;

  let entries = [];
  let current = null;
  let objectUrl = '';
  let lastCue = -2;
  let runningIds = '';
  /** 正在改的那一句：{ index, before }。 */
  let editing = null;
  let baseTitle = document.title;

  const clock = (ms) => {
    const s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  const safeUrl = (url) => (/^https?:\/\//i.test(String(url || '')) ? url : '');
  /** 标题有译文且与原文不同时：译文为主，原文在下面小字。 */
  const titles = (entry) => {
    const orig = entry.title || '';
    const tr = entry.titleTr && entry.titleTr !== orig ? entry.titleTr : '';
    return { main: tr || orig || t("视频"), orig: tr ? orig : '' };
  };
  const node = (tag, className, text) => {
    const item = document.createElement(tag);
    if (className) item.className = className;
    if (text != null) { item.textContent = text; item.dir = 'auto'; }
    return item;
  };
  const button = (className, text) => {
    const item = node('button', className, text);
    item.type = 'button';
    return item;
  };

  /* ---------------------------------------------------------------- 外观（与阅读页共用 readerStyle） */

  const STYLE_KEY = 'readerStyle';
  const PALETTES = ['paper', 'white', 'sepia', 'green'];
  const SCHEMES = ['system', 'light', 'dark'];
  const systemDark = matchMedia('(prefers-color-scheme: dark)');
  let look = { palette: 'paper', scheme: 'system' };

  function applyLook() {
    const root = document.documentElement;
    root.dataset.palette = look.palette;
    root.dataset.scheme = look.scheme === 'system' ? (systemDark.matches ? 'dark' : 'light') : look.scheme;
    const label = { system: t("外观：跟随系统"), light: t("外观：浅色"), dark: t("外观：深色") }[look.scheme];
    el.schemeButton.dataset.scheme = look.scheme;
    el.schemeButton.title = label;
    el.schemeButton.setAttribute('aria-label', label);
  }
  async function storedStyle() {
    try { return (await chrome.storage.local.get(STYLE_KEY))[STYLE_KEY] || {}; } catch { return {}; }
  }
  function readLook(value) {
    // 阅读页旧版只有一个「主题」：auto、night 是明暗，其余是配色
    if (value?.theme && !value.palette && !value.scheme) {
      value = { palette: ['white', 'sepia', 'green'].includes(value.theme) ? value.theme : 'paper',
        scheme: value.theme === 'auto' ? 'system' : value.theme === 'night' ? 'dark' : 'light' };
    }
    look = { palette: PALETTES.includes(value?.palette) ? value.palette : 'paper', scheme: SCHEMES.includes(value?.scheme) ? value.scheme : 'system' };
    applyLook();
  }
  applyLook();
  storedStyle().then(readLook);
  systemDark.addEventListener('change', applyLook);
  chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes[STYLE_KEY]) readLook(changes[STYLE_KEY].newValue); });
  el.schemeButton.addEventListener('click', async () => {
    const scheme = SCHEMES[(SCHEMES.indexOf(look.scheme) + 1) % SCHEMES.length];
    look = { ...look, scheme };
    applyLook();
    const stored = await storedStyle();
    chrome.storage.local.set({ [STYLE_KEY]: { ...stored, palette: look.palette, scheme } }).catch(() => {});
  });

  // 顶栏与粘住的播放器有多高：左侧列表、播放器贴在顶栏下面，字幕列表滚到当前句时留出这两段
  const rootStyle = document.documentElement.style;
  new ResizeObserver(() => rootStyle.setProperty('--bar-h', `${el.bar.offsetHeight}px`)).observe(el.bar);
  new ResizeObserver(() => rootStyle.setProperty('--stage-h', `${Math.round(el.stage.getBoundingClientRect().height)}px`)).observe(el.stage);

  /* ---------------------------------------------------------------- 列表 */

  let undoTimer = 0;

  function renderList() {
    clearTimeout(undoTimer);
    el.empty.hidden = entries.length > 0;
    el.total.textContent = entries.length ? t("$1 个", [entries.length]) : '';
    el.list.replaceChildren(...entries.map((entry) => {
      const li = node('li', 'item');
      li.dataset.id = entry.id;
      li.classList.toggle('current', entry.id === current?.id);
      const open = button('item-open');
      if (entry.id === current?.id) open.setAttribute('aria-current', 'true');
      const when = new Date(entry.createdAt).toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      const name = titles(entry);
      open.append(node('span', 'item-title', name.main));
      if (name.orig) open.append(node('span', 'item-original', name.orig));
      open.append(node('span', 'item-meta', t("$1 · $2 · $3 句", [when, clock(entry.duration), entry.cues?.length || 0])));
      open.addEventListener('click', () => {
        if (decodeURIComponent(location.hash.slice(1)) === entry.id) select(entry.id);
        else location.hash = entry.id;
      });
      const remove = button('item-del', '×');
      remove.title = t("删除");
      remove.setAttribute('aria-label', t("删除「$1」", [name.main]));
      remove.addEventListener('click', () => removeEntry(entry, li));
      li.append(open, remove);
      return li;
    }));
  }

  /** 删除后在原位置留一行「撤销」，几秒后消失；撤销时记录和视频文件原样放回。 */
  async function removeEntry(entry, row) {
    const pos = [...el.list.children].indexOf(row);
    const blob = await Library.getFile(entry.id).catch(() => null);
    const record = await Library.get(entry.id).catch(() => null) || entry;
    try {
      await Library.remove(entry.id);
    } catch {
      return;
    }
    const wasCurrent = entry.id === current?.id;
    entries = entries.filter((item) => item.id !== entry.id);
    if (wasCurrent) {
      history.replaceState(null, '', location.pathname);
      await select('');
    }
    const undo = node('li', 'item undo');
    undo.append(node('span', 'item-meta', t("已删除「$1」", [titles(entry).main])));
    const back = button('link', t("撤销"));
    back.addEventListener('click', async () => {
      clearTimeout(undoTimer);
      await Library.restore(record, blob).catch(() => {});
      entries = await Library.list().catch(() => entries);
      if (wasCurrent) location.hash = entry.id;
      renderList();
    });
    undo.append(back);
    // 删的是正在看的那条时列表已经重画过：撤销行放回原来的位置
    if (row.isConnected) row.replaceWith(undo);
    else el.list.insertBefore(undo, el.list.children[pos] || null);
    el.empty.hidden = entries.length > 0 || el.list.children.length > 0;
    el.total.textContent = entries.length ? t("$1 个", [entries.length]) : '';
    clearTimeout(undoTimer);
    undoTimer = setTimeout(renderList, UNDO_MS);
  }

  /* ---------------------------------------------------------------- 正在翻译 */

  function progressText(p) {
    if (!p) return t("准备中…");
    switch (p.phase) {
      case 'download': return t("正在读取视频…");
      case 'decode': return t("正在提取声音…");
      case 'recognize':
        return p.mode === 'audio' ? t("正在由 OpenAI 识别语音…")
          : t("正在按$1识别语音（$2 / $3 秒）…", [p.lang || '', Math.round((p.done || 0) / 1000), Math.round((p.total || 0) / 1000)]);
      case 'detect': return t("正在判断视频说的是什么语言（试听：$1）…", [(p.langs || []).join('、')]);
      case 'translate': return t("正在翻译字幕…");
      default: return t("准备中…");
    }
  }

  /** 等用户选语言的那一路：装了语言包的可选，没装的灰掉。 */
  function picker(job) {
    const wrap = node('div', 'pick');
    const select = document.createElement('select');
    select.setAttribute('aria-label', t("视频说的语言"));
    const { options = [], guess = '' } = job.needLang;
    for (const item of options) {
      const option = document.createElement('option');
      option.value = item.id;
      option.textContent = item.installed ? item.label : t("$1（还没下载语言包）", [item.label]);
      option.disabled = !item.installed;
      select.append(option);
    }
    const usable = options.filter((item) => item.installed);
    select.value = usable.some((item) => item.id === guess) ? guess : usable[0]?.id || '';
    const go = button('btn small primary', t("开始识别"));
    go.addEventListener('click', () => chrome.runtime.sendMessage({ type: 'video-file-choose', id: job.id, lang: select.value }).then(pollRunning, () => {}));
    const more = node('a', 'more', t("下载更多语言包"));
    more.href = '../options/options.html#video';
    more.target = '_blank';
    wrap.append(select, go, more);
    return wrap;
  }

  /** 正在翻的每一条只在状态变了时重画，免得每秒刷新把用户正在选的下拉框冲掉。 */
  const jobRows = new Map();
  function jobRow(job) {
    const p = job.progress;
    const sig = JSON.stringify([job.title, Boolean(job.needLang), p?.phase, p?.langs, p?.lang, Math.round((p?.done || 0) / 1000), Math.round((p?.loaded || 0) / 1e5)]);
    const known = jobRows.get(job.id);
    if (known && known.sig === sig) return known.li;
    const li = node('li', 'item job');
    const row = node('div', 'row');
    const cancel = button('btn small', t("取消"));
    cancel.addEventListener('click', () => chrome.runtime.sendMessage({ type: 'video-file-cancel', id: job.id }).then(pollRunning, () => {}));
    row.append(node('span', 'item-title', job.title || t("视频")), cancel);
    li.append(row);
    if (job.needLang) {
      li.append(node('span', 'state', t("听不出视频说的是什么语言，请选一个：")), picker(job));
    } else {
      const track = node('div', 'track');
      const fill = document.createElement('i');
      const ratio = (p?.phase === 'recognize' || p?.phase === 'detect') && p.mode !== 'audio' && p.total ? p.done / p.total
        : p?.phase === 'download' && p.total ? p.loaded / p.total : p?.phase === 'translate' ? 1 : 0;
      fill.style.width = `${Math.round(Math.min(1, ratio) * 100)}%`;
      track.append(fill);
      li.append(node('span', 'state', progressText(p)), track);
    }
    jobRows.set(job.id, { sig, li });
    return li;
  }

  async function pollRunning() {
    let jobs = [];
    try {
      const reply = await chrome.runtime.sendMessage({ type: 'video-file-jobs' });
      jobs = reply?.jobs || [];
    } catch {
      /* 后台正在重启 */
    }
    el.runningWrap.hidden = jobs.length === 0;
    const rows = jobs.map(jobRow);
    for (const id of [...jobRows.keys()]) if (!jobs.some((job) => job.id === id)) jobRows.delete(id);
    if (rows.length !== el.running.children.length || rows.some((li, i) => el.running.children[i] !== li)) el.running.replaceChildren(...rows);
    const ids = jobs.map((job) => job.id).join(',');
    if (ids !== runningIds) {
      const finished = runningIds && runningIds.split(',').some((id) => !ids.includes(id));
      runningIds = ids;
      if (finished) await load();
    }
  }

  /* ---------------------------------------------------------------- 播放与字幕 */

  /** 现在该显示哪一句：两句之间的短停顿里留着上一句。 */
  function cueAt(ms) {
    const cues = current?.cues || [];
    const index = cues.findIndex((cue) => ms >= cue.start && ms < cue.end);
    if (index >= 0) return index;
    const prev = cues.findLastIndex((cue) => cue.end <= ms);
    return prev >= 0 && ms - cues[prev].end < HOLD_MS ? prev : -1;
  }

  function showCaption() {
    if (!current) return;
    const index = cueAt(el.video.currentTime * 1000);
    if (index !== lastCue) showCue(index);
  }

  /** 画面字幕与列表高亮换到第 index 句（-1 是没有字幕）。 */
  function showCue(index) {
    lastCue = index;
    const cue = current.cues[index];
    el.caption.hidden = !cue;
    el.captionTr.textContent = cue?.tr || '';
    el.captionOrig.textContent = cue && cue.text !== cue.tr ? cue.text : '';
    for (const row of el.cues.querySelectorAll('.cue.on')) row.classList.remove('on');
    const row = el.cues.children[index];
    row?.classList.add('on');
    if (row && !el.video.paused) follow(row);
  }

  // 自动滚动：当前句还在看得见的地方就不动，滚出去了才一次翻到它（连同上一句停在播放器下方），
  // 不再每换一句就挪一点；用户自己滚过页面、或正在改译文时先不跟。
  let manualAt = 0;
  let autoScrolling = false;
  addEventListener('wheel', () => { manualAt = Date.now(); }, { passive: true });
  addEventListener('touchmove', () => { manualAt = Date.now(); }, { passive: true });
  addEventListener('scroll', () => { if (!autoScrolling) manualAt = Date.now(); }, { passive: true });
  addEventListener('scrollend', () => { autoScrolling = false; });
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

  function follow(row) {
    if (editing || Date.now() - manualAt < MANUAL_MS) return;
    const top = el.bar.offsetHeight + el.stage.getBoundingClientRect().height;
    const rect = row.getBoundingClientRect();
    if (rect.top >= top && rect.bottom <= innerHeight - 12) return;
    const prev = row.previousElementSibling;
    const lead = prev ? Math.min(prev.getBoundingClientRect().height + 2, (innerHeight - top) / 3) : 0;
    const y = Math.max(0, scrollY + rect.top - top - 8 - lead);
    if (Math.abs(y - scrollY) < 2) return;
    autoScrolling = true;
    scrollTo({ top: y, behavior: reduceMotion.matches ? 'auto' : 'smooth' });
    setTimeout(() => { autoScrolling = false; }, 1500); // 没有 scrollend 的情况
  }

  function seek(cue, play = true) {
    // 稍微往后一点：start / 1000 换回毫秒可能变成 start - 0.000…1，落在上一句
    el.video.currentTime = (cue.start + 20) / 1000;
    if (play) el.video.play().catch(() => {});
  }

  /** 一句的「已修改 · 恢复原译文」。 */
  function editedNote(index) {
    const cue = current.cues[index];
    if (typeof cue.mt !== 'string') return null;
    const wrap = node('div', 'edited');
    wrap.append(node('span', '', t("已修改")));
    const revert = button('link', t("恢复原译文"));
    revert.title = cue.mt;
    revert.addEventListener('click', (event) => {
      event.stopPropagation();
      saveCue(index, '');
    });
    wrap.append(revert);
    return wrap;
  }

  function cueRow(cue, index) {
    const li = node('li', 'cue');
    const time = button('t', clock(cue.start));
    time.setAttribute('aria-label', t("从 $1 开始播放", [clock(cue.start)]));
    const body = node('div', 'body');
    const tr = node('div', 'tr', cue.tr);
    tr.contentEditable = 'plaintext-only';
    tr.spellcheck = false;
    tr.setAttribute('role', 'textbox');
    tr.setAttribute('aria-label', t("第 $1 句译文（可修改）", [index + 1]));
    body.append(tr);
    if (cue.text && cue.text !== cue.tr) body.append(node('div', 'orig', cue.text));
    const note = editedNote(index);
    if (note) body.append(note);
    li.append(time, body);
    return li;
  }

  /** 改好一句：存回记录，再按存下的结果刷新这一行和画面上的字幕。空着就恢复成机器译文。 */
  async function saveCue(index, text) {
    const entry = current;
    if (!entry) return;
    const clean = String(text).replace(/\s+/g, ' ').trim();
    const saved = await Library.editCue(entry.id, index, clean).catch(() => null);
    if (!saved || current !== entry) return;
    entry.cues[index] = saved;
    const row = el.cues.children[index];
    if (row && !(editing && editing.index === index)) row.replaceWith(Object.assign(cueRow(saved, index), { className: row.className }));
    if (index === lastCue) { lastCue = -2; showCaption(); }
  }

  el.cues.addEventListener('click', (event) => {
    const row = event.target.closest('.cue');
    if (!row || event.target.closest('.tr, .link')) return;
    const cue = current?.cues[[...el.cues.children].indexOf(row)];
    if (cue) seek(cue);
  });
  el.cues.addEventListener('focusin', (event) => {
    const tr = event.target.closest('.tr');
    if (!tr) return;
    const index = [...el.cues.children].indexOf(tr.closest('.cue'));
    editing = { index, before: tr.textContent };
    // 改的时候停在这一句，画面上就是这句的字幕
    el.video.pause();
    seek(current.cues[index], false);
    showCue(index);
  });
  el.cues.addEventListener('input', (event) => {
    const tr = event.target.closest('.tr');
    if (!tr || !editing) return;
    if (editing.index === lastCue) el.captionTr.textContent = tr.textContent;
  });
  el.cues.addEventListener('keydown', (event) => {
    const tr = event.target.closest('.tr');
    if (!tr || !editing || event.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      tr.blur();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      tr.textContent = editing.before;
      tr.blur();
    }
  });
  el.cues.addEventListener('focusout', (event) => {
    const tr = event.target.closest('.tr');
    if (!tr || !editing) return;
    const { index, before } = editing;
    editing = null;
    const text = tr.textContent;
    if (text.replace(/\s+/g, ' ').trim() === before.replace(/\s+/g, ' ').trim()) {
      tr.textContent = current.cues[index].tr;
      if (index === lastCue) el.captionTr.textContent = current.cues[index].tr;
      return;
    }
    saveCue(index, text);
  });

  async function select(id) {
    const entry = entries.find((item) => item.id === id) || null;
    if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = ''; }
    current = entry;
    lastCue = -2;
    editing = null;
    renderList();
    el.detail.hidden = !entry;
    el.placeholder.hidden = Boolean(entry);
    if (!entry) {
      document.title = baseTitle;
      el.video.removeAttribute('src');
      el.video.load();
      el.cues.replaceChildren();
      return;
    }

    const name = titles(entry);
    document.title = `${name.main} · ${t("视频翻译")}`;
    el.title.textContent = name.main;
    el.titleOrig.textContent = name.orig;
    el.titleOrig.hidden = !name.orig;
    el.info.textContent = t("$1 · 共 $2 句", [clock(entry.duration), entry.cues.length]);
    const page = safeUrl(entry.pageUrl) || safeUrl(entry.srcUrl);
    el.source.hidden = !page;
    if (page) el.source.href = page;
    el.warning.hidden = !entry.warning;
    el.warning.textContent = entry.warning || '';

    const blob = await Library.getFile(entry.id).catch(() => null);
    if (current !== entry) return;
    objectUrl = blob ? URL.createObjectURL(blob) : '';
    el.fileNote.hidden = Boolean(blob);
    el.video.src = objectUrl || safeUrl(entry.srcUrl);
    el.cues.replaceChildren(...entry.cues.map(cueRow));
    scrollTo({ top: 0 });
    showCaption();
  }

  async function load() {
    entries = await Library.list().catch(() => []);
    const id = decodeURIComponent(location.hash.slice(1));
    const keep = current?.id && entries.some((entry) => entry.id === current.id) ? current.id : '';
    const next = entries.some((entry) => entry.id === id) ? id : keep || entries[0]?.id || '';
    // 后台翻完一条时重读列表：正在看的这条不重新加载（不打断播放和正在改的译文）
    if (current && next === current.id) {
      current = entries.find((entry) => entry.id === next);
      renderList();
      return;
    }
    await select(next);
  }

  el.video.addEventListener('timeupdate', showCaption);
  el.video.addEventListener('seeked', showCaption);
  const tick = () => { if (!el.video.paused) showCaption(); requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  window.addEventListener('hashchange', () => select(decodeURIComponent(location.hash.slice(1))));

  AITrI18n.ready.then(async () => {
    baseTitle = document.title;
    applyLook();
    await load();
    await pollRunning();
    setInterval(pollRunning, 1000);
  });
})();
