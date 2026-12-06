/**
 * 在线流媒体现成字幕轨双语翻译（YouTube / Bilibili / HTML5 <track>）。
 *
 * 与整份视频离线转写（content/video-file.js）和实时语音识别（content/video.js）不同：
 * 这里直接读取视频平台现成的字幕轨（含 YouTube 自动字幕、B站字幕、通用 <track>），
 * 按当前播放进度分批预翻译（经 service worker 走现有 providers.js、本机缓存与用词偏好），
 * 在播放器上方按 video.currentTime 零延迟同步显示双语字幕，并支持点词换说法（word-picker.js）。
 *
 * 在非 YouTube / Bilibili 的普通网页上完全静默，只有用户主动触发或页面视频含字幕轨时才工作。
 */
(() => {
  if (globalThis.__aitrStreamSubtitlesLoaded) return;
  globalThis.__aitrStreamSubtitlesLoaded = true;

  const t = (...args) => AITrI18n.t(...args);
  const S = globalThis.AITrSettings;
  const Lib = globalThis.AITrStreamSubtitles;
  const Req = globalThis.AITrRequests;
  const life = globalThis.AITrLifecycle;

  const UI_SOURCE = 'aitr-stream-ui';
  const HOOK_SOURCE = 'aitr-stream-hook';
  const HIDE_STYLE_ID = 'aitr-stream-hide-native';
  const BTN_ID = 'aitr-stream-toggle-btn';
  const HINT_KEY = 'streamHintSeen';
  const CONCURRENCY = 2;
  const MAX_TRACK_CHARS = 8 * 1024 * 1024;
  const MODE_ORDER = ['bilingual', 'translation', 'original'];

  const KNOWN_SITES = new Set(['youtube', 'bilibili', 'netflix', 'coursera', 'udemy', 'ted']);
  const site = Lib.siteOf(location.href);
  const isKnownSite = KNOWN_SITES.has(site);

  /* --------------------------------------------------- 与主世界 hook 通信 */

  let reqSeq = 0;
  function callHook(payload, timeoutMs = 8000) {
    if (!isKnownSite) return Promise.resolve({ ok: false, error: 'not_supported' });
    const id = `aitr-${Date.now()}-${++reqSeq}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        window.removeEventListener('message', onMsg);
        resolve({ ok: false, error: 'timeout' });
      }, timeoutMs);
      function onMsg(event) {
        if (event.source !== window) return;
        const data = event.data;
        if (!data || data.source !== HOOK_SOURCE || data.id !== id) return;
        clearTimeout(timer);
        window.removeEventListener('message', onMsg);
        resolve(data);
      }
      window.addEventListener('message', onMsg);
      window.postMessage({ source: UI_SOURCE, id, ...payload }, '*');
    });
  }

  /* --------------------------------------------------- 通用 <video> 与原生 <track> 读取 */

  /** 右键菜单给的视频地址对应的那个 <video>；对不上返回 null。 */
  function matchVideo(srcUrl) {
    if (!srcUrl) return null;
    return [...document.querySelectorAll('video')].find((v) => v.currentSrc === srcUrl || v.src === srcUrl
      || [...v.querySelectorAll('source')].some((s) => s.src === srcUrl)) || null;
  }

  function findVideo(srcUrl = '') {
    const hit = matchVideo(srcUrl);
    if (hit) return hit;
    const videos = [...document.querySelectorAll('video')];
    const area = (v) => {
      const r = v.getBoundingClientRect();
      return r.width * r.height;
    };
    const score = (v) => (v.paused ? 0 : 1e9) + area(v);
    return videos.filter((v) => area(v) > 0).sort((a, b) => score(b) - score(a))[0] || videos[0] || null;
  }

  function nativeTrackList(video) {
    if (!video) return [];
    const list = [];
    const domTracks = [...video.querySelectorAll('track')];
    domTracks.forEach((el, idx) => {
      const kind = (el.kind || 'subtitles').toLowerCase();
      if (kind !== 'subtitles' && kind !== 'captions') return;
      if (!el.src) return;
      list.push({
        id: `dom:${idx}:${el.srclang || ''}`,
        source: 'dom-track',
        lang: el.srclang || '',
        name: el.label || el.srclang || t('字幕 $1', [idx + 1]),
        isAsr: false,
        baseUrl: el.src,
        isDefault: el.default === true,
        trackEl: el,
      });
    });
    if (video.textTracks && video.textTracks.length) {
      for (let i = 0; i < video.textTracks.length; i += 1) {
        const tt = video.textTracks[i];
        if (tt.kind !== 'subtitles' && tt.kind !== 'captions') continue;
        // 避免和上面的 <track> 重复
        if (list.some((item) => item.trackEl?.track === tt)) continue;
        list.push({
          id: `tt:${i}:${tt.language || ''}`,
          source: 'text-track',
          lang: tt.language || '',
          name: tt.label || tt.language || t('字幕 $1', [list.length + 1]),
          isAsr: false,
          isDefault: tt.mode === 'showing',
          textTrack: tt,
        });
      }
    }
    return list;
  }

  /**
   * 原生字幕轨只读浏览器按页面自身 CORS 规则加载好的 TextTrack，不自己去取 <track src>：
   * src 是网页随便写的地址，Firefox 的内容脚本请求带扩展的 <all_urls> 权限、能绕过 CORS，
   * 自己取就成了替网页代请求任意网址（内网、别的站）。
   */
  async function loadNativeTrackCues(track) {
    const tt = track.textTrack || track.trackEl?.track;
    if (!tt) return [];
    if (tt.mode === 'disabled') tt.mode = 'hidden';
    // 浏览器异步加载 <track> 最多等 2.5 秒
    const deadline = Date.now() + 2500;
    while ((!tt.cues || !tt.cues.length) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 120));
    }
    return Lib.fromTextTrackCues(tt.cues || [], { lang: track.lang });
  }

  /* --------------------------------------------------- 隐藏 / 恢复平台原生字幕 */

  const NATIVE_HIDE_CSS = {
    youtube: '.ytp-caption-window-container { opacity: 0 !important; pointer-events: none !important; }',
    bilibili: '.bpx-player-subtitle-panel { opacity: 0 !important; pointer-events: none !important; }',
    netflix: '.player-timedtext { opacity: 0 !important; pointer-events: none !important; }',
    coursera: '.vjs-text-track-display { opacity: 0 !important; pointer-events: none !important; }',
    udemy: '[class*="captions-display--captions-container"], .vjs-text-track-display { opacity: 0 !important; pointer-events: none !important; }',
    ted: '.vjs-text-track-display, [data-testid="captions-container"] { opacity: 0 !important; pointer-events: none !important; }',
  };

  let suppressedTracks = [];
  function suppressNativeSubtitles(on, video) {
    const existing = document.getElementById(HIDE_STYLE_ID);
    if (on) {
      if (!existing && NATIVE_HIDE_CSS[site]) {
        const style = document.createElement('style');
        style.id = HIDE_STYLE_ID;
        style.textContent = NATIVE_HIDE_CSS[site];
        (document.head || document.documentElement).appendChild(style);
      }
      if (video?.textTracks) {
        for (let i = 0; i < video.textTracks.length; i += 1) {
          const tt = video.textTracks[i];
          if (tt.mode === 'showing') {
            suppressedTracks.push(tt);
            tt.mode = 'hidden';
          }
        }
      }
    } else {
      existing?.remove();
      for (const tt of suppressedTracks) {
        try { if (tt.mode === 'hidden') tt.mode = 'showing'; } catch { /* 忽略 */ }
      }
      suppressedTracks = [];
    }
  }

  /* --------------------------------------------------- 浮层样式与 UI */

  const OVERLAY_STYLE = `
    [hidden] { display: none !important; }
    .layer {
      position: absolute; inset: 0; overflow: visible;
      pointer-events: none;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC",
                   "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
    }
    .bar {
      position: absolute; top: 10px; left: 10px; max-width: calc(100% - 20px);
      display: flex; align-items: center; flex-wrap: wrap; gap: 5px;
      padding: 4px 6px 4px 10px; border-radius: 999px;
      background: rgba(14, 15, 20, 0.82); color: #fff;
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35);
      border: 1px solid rgba(255, 255, 255, 0.14);
      font-size: 12px; line-height: 1.3;
      pointer-events: auto;
      opacity: 0.92; transition: opacity 0.2s ease;
    }
    .bar.quiet { opacity: 0.22; }
    .bar.quiet:hover, .bar.quiet:focus-within { opacity: 0.96; }
    .dot { width: 7px; height: 7px; border-radius: 50%; background: #4ade80; flex: none; }
    .bar.busy .dot { background: #a5b4fc; animation: pulse 1.3s ease-in-out infinite; }
    .bar.error .dot { background: #f87171; }
    @keyframes pulse { 50% { opacity: 0.28; } }
    .stat { max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
    .track {
      max-width: 148px; font: inherit; font-size: 11.5px; color: #fff;
      background: rgba(255, 255, 255, 0.14); border: 1px solid rgba(255, 255, 255, 0.2);
      border-radius: 999px; padding: 2px 7px; cursor: pointer;
    }
    .track option { color: #111; background: #fff; }
    .btn {
      all: unset; display: inline-flex; align-items: center; justify-content: center;
      padding: 2px 8px; border-radius: 999px; cursor: pointer; white-space: nowrap;
      font-size: 11.5px; font-weight: 520; color: #fff;
      background: rgba(255, 255, 255, 0.14);
    }
    .btn:hover { background: rgba(255, 255, 255, 0.26); }
    .btn.primary { background: #4a4fc0; }
    .btn.primary:hover { background: #5a5fd0; }
    .btn:focus-visible, .track:focus-visible { outline: 2px solid #a5b4fc; outline-offset: 1px; }
    .close { width: 20px; height: 20px; padding: 0; font-size: 14px; line-height: 1; }

    .sub {
      position: absolute; left: 50%; bottom: 11%;
      transform: translateX(-50%);
      box-sizing: border-box;
      width: max-content; max-width: 88%;
      padding: 0.34em 0.78em 0.38em;
      border-radius: 0.42em;
      background: rgba(10, 10, 14, 0.78);
      color: #fff;
      font-size: var(--fs, 20px); line-height: 1.42; text-align: center;
      text-shadow: 0 1px 2px rgba(0, 0, 0, 0.7);
      white-space: normal; overflow-wrap: anywhere;
      pointer-events: auto;
      user-select: text;
    }
    .tr { font-weight: 560; }
    .orig { font-size: 0.72em; font-weight: 420; opacity: 0.8; margin-top: 0.14em; }
    .orig.solo { font-size: 1em; opacity: 0.96; margin-top: 0; font-weight: 520; }
    .tr .wp-w:hover { background: rgba(139, 142, 240, 0.34); box-shadow: 0 0 0 2px rgba(139, 142, 240, 0.34); }
    .tr .wp-w.wp-picked { background: rgba(139, 142, 240, 0.48); box-shadow: 0 0 0 2px rgba(139, 142, 240, 0.48); }
    .orig mark.wp-mark { background: rgba(139, 142, 240, 0.42); color: #fff; }
    .wp-mount { position: fixed; inset: 0; pointer-events: none; z-index: 2147483647; }
    @media (prefers-reduced-motion: reduce) { .bar.busy .dot { animation: none; } }
  `;

  /* --------------------------------------------------- 运行时状态 */

  let settings = S.normalize(null);
  let active = false;
  let video = null;
  let currentUrl = location.href;
  let currentVideoId = '';
  let tracks = [];
  let selectedTrack = null;
  let cues = [];
  let translations = []; // index → string | null
  let machines = [];     // index → string | null（保留机器译文，供换说法恢复）
  let batches = [];
  let activeCueIndex = -1;
  let mode = 'bilingual';
  let sizeScale = 1;
  let runToken = 0;
  let inflight = 0;
  let abortController = null;
  let lastError = '';
  let lastAction = null;

  let ui = null;
  let picker = null;
  let currentUnit = null;
  let rafId = 0;
  let playerButton = null;
  let fallbackButtonHost = null;

  function modeLabel(m) {
    if (m === 'translation') return t('仅译文');
    if (m === 'original') return t('仅原文');
    return t('双语');
  }

  function updateButtonState() {
    if (playerButton) {
      const tip = active ? t('关闭双语字幕') : t('开启双语字幕');
      playerButton.setAttribute('aria-pressed', String(active));
      playerButton.classList.toggle('aitr-on', active);
      playerButton.dataset.tip = tip;
      playerButton.title = tip;
      playerButton.setAttribute('aria-label', tip);
    }
    if (fallbackButtonHost) {
      const btn = fallbackButtonHost.shadowRoot?.querySelector('.go');
      if (btn) {
        btn.classList.toggle('on', active);
        btn.querySelector('span').textContent = active ? t('双语字幕已开') : t('双语字幕');
      }
    }
  }

  function ensureOverlay() {
    if (ui) return ui;
    const host = document.createElement('div');
    host.id = 'aitr-stream-subtitles';
    host.style.cssText = 'all: initial; position: fixed !important; z-index: 2147483646 !important; pointer-events: none !important; margin: 0 !important;';
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = OVERLAY_STYLE;
    const layer = document.createElement('div');
    layer.className = 'layer';
    const bar = document.createElement('div');
    bar.className = 'bar';
    const dot = document.createElement('i');
    dot.className = 'dot';
    dot.setAttribute('aria-hidden', 'true');
    const stat = document.createElement('span');
    stat.className = 'stat';
    const trackSelect = document.createElement('select');
    trackSelect.className = 'track';
    trackSelect.hidden = true;
    const modeBtn = document.createElement('button');
    modeBtn.className = 'btn mode';
    modeBtn.type = 'button';
    const smallerBtn = document.createElement('button');
    smallerBtn.className = 'btn smaller';
    smallerBtn.type = 'button';
    smallerBtn.textContent = 'A−';
    const largerBtn = document.createElement('button');
    largerBtn.className = 'btn larger';
    largerBtn.type = 'button';
    largerBtn.textContent = 'A+';
    const retryBtn = document.createElement('button');
    retryBtn.className = 'btn retry primary';
    retryBtn.type = 'button';
    retryBtn.hidden = true;
    const closeBtn = document.createElement('button');
    closeBtn.className = 'btn close';
    closeBtn.type = 'button';
    closeBtn.textContent = '×';
    bar.append(dot, stat, trackSelect, modeBtn, smallerBtn, largerBtn, retryBtn, closeBtn);

    const sub = document.createElement('div');
    sub.className = 'sub';
    sub.hidden = true;
    const tr = document.createElement('div');
    tr.className = 'tr';
    const orig = document.createElement('div');
    orig.className = 'orig';
    sub.append(tr, orig);
    const wpMount = document.createElement('div');
    wpMount.className = 'wp-mount';
    layer.append(bar, sub);
    root.append(style, layer, wpMount);

    trackSelect.setAttribute('aria-label', t('字幕轨道'));
    modeBtn.textContent = modeLabel(mode);
    modeBtn.title = t('切换显示模式（双语 / 仅译文 / 仅原文）');
    smallerBtn.title = t('缩小字幕');
    largerBtn.title = t('放大字幕');
    retryBtn.textContent = t('重试');
    closeBtn.title = t('关闭双语字幕');
    closeBtn.setAttribute('aria-label', closeBtn.title);

    trackSelect.addEventListener('change', () => {
      const picked = tracks.find((item) => item.id === trackSelect.value);
      if (picked && picked.id !== selectedTrack?.id) startTrack(picked);
    });
    modeBtn.addEventListener('click', () => {
      const idx = (MODE_ORDER.indexOf(mode) + 1) % MODE_ORDER.length;
      mode = MODE_ORDER[idx];
      modeBtn.textContent = modeLabel(mode);
      S.patchSettings({ streamMode: mode }).catch(() => {});
      renderCurrentCue(true);
    });
    const bumpSize = (delta) => {
      sizeScale = Math.round(Math.min(1.6, Math.max(0.7, sizeScale + delta)) * 100) / 100;
      S.patchSettings({ streamSize: sizeScale }).catch(() => {});
      syncPosition();
    };
    smallerBtn.addEventListener('click', () => bumpSize(-0.1));
    largerBtn.addEventListener('click', () => bumpSize(0.1));
    retryBtn.addEventListener('click', () => {
      if (lastAction === 'options') {
        chrome.runtime.sendMessage({ type: 'open-options' }).catch(() => {});
        return;
      }
      if (!cues.length && selectedTrack) startTrack(selectedTrack);
      else if (!tracks.length) loadAndStart();
      else {
        for (const b of batches) if (b.state === 'error') b.state = 'idle';
        lastError = '';
        lastAction = null;
        updateBar();
        kickScheduler();
      }
    });
    closeBtn.addEventListener('click', () => stop());

    // 点字幕译文的词时，若视频在播放先暂停，避免选译法时字幕跳走
    tr.addEventListener('pointerdown', (event) => {
      if (event.target?.classList?.contains('wp-w') && video && !video.paused) {
        try { video.pause(); } catch { /* 忽略 */ }
      }
    });

    // 接入点词换说法（与双语阅读、划词弹窗、PDF 共用 word-picker.js）
    if (globalThis.AITrWordPicker) {
      picker = globalThis.AITrWordPicker.create({
        root,
        mount: wpMount,
        target: () => settings.target,
        enabled: () => S.supportsAlternatives(settings.provider),
        units: () => {
          const all = [];
          if (currentUnit) all.push(currentUnit);
          // 其余已翻好的字幕也暴露给全文替换，换完直接同步回 translations[]
          for (let i = 0; i < cues.length; i += 1) {
            if (i === activeCueIndex || !translations[i]) continue;
            const idx = i;
            all.push({
              node: { replaceChildren() {}, set textContent(v) { translations[idx] = String(v || ''); } },
              text: cues[idx].text,
              out: translations[idx],
              machine: machines[idx] || translations[idx],
              _cueIndex: idx,
            });
          }
          return all;
        },
        request: async ({ source, translation, start, end, target, noteId }) => {
          const reply = await Req.request({
            type: 'alternatives',
            source,
            translation,
            start,
            end,
            targetId: target,
            providerId: settings.provider,
            noteId,
          });
          if (!reply?.ok) throw new Error(reply?.error || t('获取其他译法失败'));
          return { source: reply.source, options: reply.options };
        },
        remember: async (entry) => {
          const reply = await chrome.runtime.sendMessage({ type: 'terms-remember', ...entry }).catch(() => null);
          return reply?.ok ? reply.entry : null;
        },
        forget: async (id) => {
          await chrome.runtime.sendMessage({ type: 'terms-forget', id }).catch(() => {});
        },
        onChange: (unit) => {
          if (typeof unit._cueIndex === 'number' && unit._cueIndex >= 0) {
            translations[unit._cueIndex] = unit.out;
          }
        },
      });
    }

    mountHost(host);
    ui = { host, root, layer, bar, stat, trackSelect, modeBtn, retryBtn, sub, tr, orig };
    return ui;
  }

  function mountHost(host) {
    const fs = document.fullscreenElement;
    const parent = (fs && fs.nodeType === 1) ? fs : (document.body || document.documentElement);
    if (host.parentNode !== parent) parent.appendChild(host);
  }

  function syncPosition() {
    if (!ui || !active) return;
    mountHost(ui.host);
    const fs = document.fullscreenElement;
    if (fs) {
      ui.host.style.setProperty('left', '0px', 'important');
      ui.host.style.setProperty('top', '0px', 'important');
      ui.host.style.setProperty('width', '100%', 'important');
      ui.host.style.setProperty('height', '100%', 'important');
      ui.host.style.setProperty('display', 'block', 'important');
      const base = Math.max(18, Math.min(34, Math.round(innerWidth * 0.022)));
      ui.sub.style.setProperty('--fs', `${Math.round(base * sizeScale)}px`);
      return;
    }
    if (!video || !video.isConnected) {
      video = findVideo();
    }
    if (!video) {
      ui.host.style.setProperty('display', 'none', 'important');
      return;
    }
    const r = video.getBoundingClientRect();
    if (r.width < 120 || r.height < 80 || r.bottom <= 0 || r.top >= innerHeight) {
      ui.host.style.setProperty('display', 'none', 'important');
      return;
    }
    ui.host.style.setProperty('display', 'block', 'important');
    ui.host.style.setProperty('left', `${Math.round(r.left)}px`, 'important');
    ui.host.style.setProperty('top', `${Math.round(r.top)}px`, 'important');
    ui.host.style.setProperty('width', `${Math.round(r.width)}px`, 'important');
    ui.host.style.setProperty('height', `${Math.round(r.height)}px`, 'important');
    const base = Math.max(14, Math.min(28, Math.round(r.width * 0.023)));
    ui.sub.style.setProperty('--fs', `${Math.round(base * sizeScale)}px`);
  }

  function updateTrackSelect() {
    if (!ui) return;
    if (tracks.length <= 1) {
      ui.trackSelect.hidden = true;
      return;
    }
    ui.trackSelect.hidden = false;
    ui.trackSelect.replaceChildren(...tracks.map((item) => {
      const opt = document.createElement('option');
      opt.value = item.id;
      opt.textContent = item.isAsr ? t('$1（自动）', [item.name]) : item.name;
      opt.selected = item.id === selectedTrack?.id;
      return opt;
    }));
  }

  function updateBar(customText = '', tone = '') {
    if (!ui) return;
    const total = batches.length;
    const done = batches.filter((b) => b.state === 'done').length;
    const busy = inflight > 0 || tone === 'busy';
    ui.bar.classList.toggle('busy', busy && !lastError);
    ui.bar.classList.toggle('error', Boolean(lastError) || tone === 'error');
    // 只翻播放位置附近（Lib.nextBatch 的窗口），done 不会追上 total；没有在翻的批次就算安静
    ui.bar.classList.toggle('quiet', !busy && !lastError && total > 0);
    if (lastError) {
      ui.stat.textContent = lastError;
      ui.retryBtn.textContent = lastAction === 'options' ? t('去设置') : t('重试');
      ui.retryBtn.hidden = false;
    } else {
      ui.retryBtn.hidden = true;
      if (customText) {
        ui.stat.textContent = customText;
      } else if (inflight > 0 && done < total) {
        ui.stat.textContent = t('正在翻译字幕 $1/$2…', [done, total]);
      } else {
        ui.stat.textContent = t('双语字幕');
      }
    }
  }

  function renderCurrentCue(force = false) {
    if (!ui || !active) return;
    if (!video || !cues.length) {
      ui.sub.hidden = true;
      activeCueIndex = -1;
      currentUnit = null;
      return;
    }
    const timeMs = Math.round((video.currentTime || 0) * 1000);
    const cue = Lib.findCueAt(cues, timeMs);
    const nextIndex = cue ? cue.index : -1;
    const trText = nextIndex >= 0 ? (translations[nextIndex] || '') : '';
    if (!force && nextIndex === activeCueIndex && currentUnit?.out === trText) return;

    activeCueIndex = nextIndex;
    if (!cue) {
      ui.sub.hidden = true;
      currentUnit = null;
      return;
    }
    ui.sub.hidden = false;
    const showTr = mode !== 'original' && Boolean(trText);
    const showOrig = mode !== 'translation' || !trText;

    ui.tr.hidden = !showTr;
    ui.orig.hidden = !showOrig;
    ui.orig.classList.toggle('solo', !showTr);
    ui.orig.textContent = cue.text;
    ui.orig.dir = 'auto';

    if (showTr) {
      ui.tr.dir = globalThis.AITrLanguages?.LANGUAGES?.[settings.target]?.dir || 'auto';
      currentUnit = {
        node: ui.tr,
        src: ui.orig,
        text: cue.text,
        out: trText,
        machine: machines[cue.index] || trText,
        _cueIndex: cue.index,
      };
      if (picker) picker.paint(currentUnit);
      else ui.tr.textContent = trText;
    } else {
      ui.tr.textContent = '';
      currentUnit = null;
    }
  }

  /* --------------------------------------------------- 进度优先的分批预翻译 */

  function kickScheduler() {
    if (!active || !batches.length || !abortController) return;
    const token = runToken;
    while (inflight < CONCURRENCY) {
      const nowMs = Math.round((video?.currentTime || 0) * 1000);
      const batch = Lib.nextBatch(batches, nowMs);
      if (!batch) break;
      batch.state = 'loading';
      inflight += 1;
      updateBar();
      translateBatch(batch, token);
    }
  }

  async function translateBatch(batch, token) {
    const signal = abortController?.signal;
    const slice = cues.slice(batch.from, batch.to);
    const sourceTexts = slice.map((c) => c.text);
    try {
      // 1. 先查本机加密缓存（毫秒级命中，重复看同一视频不花钱、不发请求）
      let cached = null;
      if (Req?.lookupBatch) {
        cached = await Req.lookupBatch({
          texts: sourceTexts,
          surface: 'stream', // 管理端与视频实时字幕、整份视频翻译分开统计
          providerId: settings.provider,
          targetId: settings.target,
        }, { signal }).catch(() => null);
      }
      if (token !== runToken || signal?.aborted) return;

      const missingIndices = [];
      const missingTexts = [];
      for (let i = 0; i < sourceTexts.length; i += 1) {
        const hit = Array.isArray(cached) ? cached[i] : null;
        if (typeof hit === 'string' && hit.trim()) {
          const idx = batch.from + i;
          translations[idx] = hit;
          machines[idx] = hit;
        } else {
          missingIndices.push(batch.from + i);
          missingTexts.push(sourceTexts[i]);
        }
      }
      if (missingTexts.length < sourceTexts.length) renderCurrentCue(true);

      // 2. 只把未命中缓存的句子打包送去翻译
      if (missingTexts.length) {
        const reply = await Req.request({
          type: 'translate-batch',
          texts: missingTexts,
          surface: 'stream',
          providerId: settings.provider,
          targetId: settings.target,
        }, { signal });
        if (token !== runToken || signal?.aborted) return;
        if (!reply?.ok) {
          const err = new Error(reply?.error || t('字幕翻译失败'));
          err.action = reply?.action || null;
          throw err;
        }
        const results = Array.isArray(reply.texts) ? reply.texts : [];
        for (let j = 0; j < missingIndices.length; j += 1) {
          const idx = missingIndices[j];
          const text = String(results[j] || '').trim();
          if (text) {
            translations[idx] = text;
            machines[idx] = text;
          }
        }
      }
      batch.state = 'done';
      if (lastError && batch.state === 'done') {
        lastError = '';
        lastAction = null;
      }
      renderCurrentCue(true);
    } catch (err) {
      if (token !== runToken || signal?.aborted || err?.name === 'AbortError') return;
      batch.state = 'error';
      lastError = String(err?.message || err);
      lastAction = err?.action || null;
    } finally {
      if (token === runToken) {
        inflight = Math.max(0, inflight - 1);
        updateBar();
        if (!lastError) kickScheduler();
      }
    }
  }

  /* --------------------------------------------------- 加载字幕轨并启动 */

  function cancelWork() {
    runToken += 1;
    inflight = 0;
    abortController?.abort();
    abortController = null;
  }

  async function startTrack(track, fallbacks = []) {
    cancelWork();
    const token = runToken;
    abortController = new AbortController();
    selectedTrack = track;
    cues = [];
    translations = [];
    machines = [];
    batches = [];
    activeCueIndex = -1;
    currentUnit = null;
    lastError = '';
    lastAction = null;
    updateTrackSelect();
    updateBar(t('正在读取字幕轨…'), 'busy');
    suppressNativeSubtitles(true, video);

    try {
      let parsed = [];
      if (track.source === 'dom-track' || track.source === 'text-track') {
        parsed = await loadNativeTrackCues(track);
      } else {
        const res = await callHook({ type: 'fetch-track', track: { ...track, videoId: currentVideoId } }, 10000);
        if (token !== runToken) return;
        if (!res?.ok || !res.body) throw new Error(res?.error || 'empty_track');
        // 回复经 window.postMessage 传来，网页也能伪造；字幕文件不会这么大，过大的不解析、不送去翻译
        if (typeof res.body !== 'string' || res.body.length > MAX_TRACK_CHARS) throw new Error('track_too_large');
        parsed = Lib.parseAuto(res.body, {
          format: res.format,
          lang: track.lang,
          isAsr: track.isAsr,
          introDurationMs: res.introDurationMs || track.introDurationMs || 0,
        });
      }
      if (token !== runToken) return;
      if (!parsed.length) {
        if (fallbacks.length) {
          await startTrack(fallbacks[0], fallbacks.slice(1));
          return;
        }
        lastError = t('这条字幕轨里没有可翻译的文字');
        updateBar('', 'error');
        return;
      }
      cues = parsed;
      translations = new Array(cues.length).fill('');
      machines = new Array(cues.length).fill('');
      batches = Lib.createBatches(cues);
      suppressNativeSubtitles(true, video);
      renderCurrentCue(true);
      updateBar();
      kickScheduler();
    } catch {
      if (token !== runToken) return;
      if (fallbacks.length) {
        await startTrack(fallbacks[0], fallbacks.slice(1));
        return;
      }
      lastError = t('读取字幕轨失败，请稍后重试');
      updateBar('', 'error');
    }
  }

  async function discoverTracks(targetVideo) {
    let found = [];
    let vid = '';
    if (isKnownSite) {
      // 刚切页时播放器数据可能延迟几百毫秒，短重试一次
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const res = await callHook({ type: 'get-tracks' }, 5000);
        if (res?.ok) {
          vid = res.videoId || '';
          if (Array.isArray(res.tracks) && res.tracks.length) {
            found = res.tracks;
            break;
          }
        }
        if (attempt === 0) await new Promise((r) => setTimeout(r, 450));
      }
    }
    const native = nativeTrackList(targetVideo);
    if (!found.length) {
      found = native;
    } else if (native.length && (site === 'coursera' || site === 'udemy' || site === 'ted')) {
      // 课程/演讲平台同时存在 API 轨道与原生 <track> 时按语言去重补齐
      const have = new Set(found.map((tr) => Lib.normalizeLang(tr.lang)).filter(Boolean));
      for (const tr of native) {
        const norm = Lib.normalizeLang(tr.lang);
        if (!norm || !have.has(norm)) found.push(tr);
      }
    }
    return { videoId: vid || Lib.youtubeVideoId(location.href) || location.pathname, tracks: found };
  }

  /** preset：右键分流时已经找好的 { video, videoId, tracks }，不再重复查找。 */
  async function loadAndStart(srcUrl = '', preset = null) {
    cancelWork();
    const token = runToken;
    settings = await S.loadSettings();
    mode = MODE_ORDER.includes(settings.streamMode) ? settings.streamMode : 'bilingual';
    sizeScale = Number(settings.streamSize) || 1;
    video = preset?.video || findVideo(srcUrl);
    active = true;
    ensureOverlay();
    ui.modeBtn.textContent = modeLabel(mode);
    updateButtonState();
    syncPosition();
    startTickLoop();
    updateBar(t('正在查找字幕轨…'), 'busy');

    const { videoId, tracks: found } = preset || await discoverTracks(video);
    if (token !== runToken || !active) return;
    currentVideoId = videoId;
    tracks = found;
    updateTrackSelect();
    if (!tracks.length) {
      lastError = t('当前视频没有可用的字幕轨');
      updateBar('', 'error');
      return;
    }
    const ranked = Lib.rankTracks ? Lib.rankTracks(tracks, settings.target) : [Lib.pickTrack(tracks, settings.target) || tracks[0]];
    await startTrack(ranked[0], ranked.slice(1, 3));
  }

  function stop() {
    cancelWork();
    active = false;
    cues = [];
    translations = [];
    machines = [];
    batches = [];
    tracks = [];
    selectedTrack = null;
    activeCueIndex = -1;
    currentUnit = null;
    lastError = '';
    lastAction = null;
    stopTickLoop();
    suppressNativeSubtitles(false, video);
    if (ui) {
      ui.host.remove();
      ui = null;
      picker = null;
    }
    updateButtonState();
  }

  /* --------------------------------------------------- 播放进度同步与切视频检测 */

  let boundVideo = null;
  function onSeeked() {
    if (!active) return;
    renderCurrentCue(true);
    kickScheduler();
  }
  function onTimeUpdate() {
    if (!active) return;
    renderCurrentCue(false);
    // 播放往前走，窗口跟着前移：补上新进入窗口的批次（出错时等用户点重试）
    if (!lastError) kickScheduler();
  }

  function bindVideoEvents(v) {
    if (boundVideo === v) return;
    if (boundVideo) {
      boundVideo.removeEventListener('seeked', onSeeked);
      boundVideo.removeEventListener('timeupdate', onTimeUpdate);
    }
    boundVideo = v;
    if (boundVideo) {
      boundVideo.addEventListener('seeked', onSeeked, { passive: true });
      boundVideo.addEventListener('timeupdate', onTimeUpdate, { passive: true });
    }
  }

  // 每帧都 querySelectorAll + 排序找视频太费：当前视频还在页面里时最多每秒重找一次（换了正在播的视频也能跟上）
  let lastFindAt = 0;
  function tick() {
    if (!active || life?.signal.aborted) { rafId = 0; return; }
    const now = performance.now();
    if (!video?.isConnected || now - lastFindAt > 1000) {
      lastFindAt = now;
      const v = findVideo();
      if (v && v !== video) video = v;
    }
    bindVideoEvents(video);
    syncPosition();
    renderCurrentCue(false);
    rafId = requestAnimationFrame(tick);
  }

  function startTickLoop() {
    if (rafId) return;
    rafId = requestAnimationFrame(tick);
  }

  function stopTickLoop() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    bindVideoEvents(null);
  }

  function checkNavigationChange() {
    if (location.href === currentUrl) return;
    currentUrl = location.href;
    if (!active) return;
    if (site === 'youtube') {
      const nextId = Lib.youtubeVideoId(location.href);
      if (!nextId) { stop(); return; }
      if (nextId !== currentVideoId) loadAndStart();
    } else if (site === 'netflix') {
      if (!/\/watch\/\d+/.test(location.pathname)) { stop(); return; }
      loadAndStart();
    } else if (isKnownSite) {
      loadAndStart();
    } else {
      stop();
    }
  }

  /* --------------------------------------------------- 播放器内置开关按钮（YouTube / B站） */

  /** 纯 DOM 建带辨识度的双语翻译徽章图标（文/A），避免与 YouTube 原生 CC 图标撞脸，且不触发 Trusted Types。 */
  function createSubIcon() {
    const NS = 'http://www.w3.org/2000/svg';
    const badge = document.createElement('span');
    badge.className = 'aitr-sub-badge';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2.1');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    // 经典的「文 / A」双语翻译符号，与 YouTube 原生 CC 方框明显区分
    const paths = [
      'M3 5h9',
      'M7.5 3v2',
      'M10.5 5c-.7 3.8-2.9 6.6-6.5 8.5',
      'M5.2 8.2c1.2 1.8 3 3.4 5.3 4.5',
      'M13.5 20l3.7-9 3.8 9',
      'M14.7 17.2h5.1',
    ];
    for (const d of paths) {
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    }
    badge.appendChild(svg);
    return badge;
  }

  function ensurePlayerButtonStyle() {
    if (document.getElementById('aitr-stream-btn-style')) return;
    const style = document.createElement('style');
    style.id = 'aitr-stream-btn-style';
    style.textContent = `
      #${BTN_ID}.ytp-button {
        display: inline-flex !important; align-items: center !important; justify-content: center !important;
        width: 44px !important; min-width: 40px !important; height: 100% !important;
        padding: 0 !important; margin: 0 !important; flex: none !important;
        position: relative !important; vertical-align: top !important;
        color: #fff !important; opacity: 1 !important; background: transparent !important;
      }
      #${BTN_ID} .aitr-sub-badge {
        display: inline-flex !important; align-items: center !important; justify-content: center !important;
        width: 28px !important; height: 22px !important; border-radius: 6px !important;
        background: rgba(99, 102, 241, 0.28) !important;
        border: 1.5px solid rgba(165, 180, 252, 0.85) !important;
        color: #fff !important; box-sizing: border-box !important;
        transition: background-color 0.15s, border-color 0.15s, transform 0.12s;
      }
      #${BTN_ID}:hover .aitr-sub-badge {
        background: rgba(99, 102, 241, 0.58) !important;
        border-color: #c7d2fe !important;
      }
      #${BTN_ID}.aitr-on .aitr-sub-badge {
        background: #6366f1 !important;
        border-color: #a5b4fc !important;
        box-shadow: 0 0 0 2px rgba(99, 102, 241, 0.35) !important;
      }
      #${BTN_ID} .aitr-sub-badge svg {
        width: 15px !important; height: 15px !important; flex: none !important;
        padding: 0 !important; margin: 0 !important;
        display: block !important; pointer-events: none !important;
      }
      #${BTN_ID}[data-tip]::before {
        content: attr(data-tip);
        position: absolute; left: 50%; bottom: calc(100% + 10px);
        transform: translateX(-50%) translateY(4px);
        padding: 5px 9px; border-radius: 6px; white-space: nowrap;
        background: rgba(18, 19, 26, 0.94); color: #fff;
        border: 1px solid rgba(255, 255, 255, 0.14);
        box-shadow: 0 4px 14px rgba(0, 0, 0, 0.4);
        font: 500 12px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
        opacity: 0; pointer-events: none; transition: opacity 0.14s ease, transform 0.14s ease;
        z-index: 2147483647;
      }
      #${BTN_ID}[data-tip]:hover::before, #${BTN_ID}[data-tip]:focus-visible::before {
        opacity: 1; transform: translateX(-50%) translateY(0);
      }
      #${BTN_ID}.aitr-pulse .aitr-sub-badge {
        animation: aitr-sub-pulse 1.5s ease-out 3;
      }
      @keyframes aitr-sub-pulse {
        0% { box-shadow: 0 0 0 0 rgba(129, 140, 248, 0.85); }
        70% { box-shadow: 0 0 0 10px rgba(129, 140, 248, 0); }
        100% { box-shadow: 0 0 0 0 rgba(129, 140, 248, 0); }
      }
      #${BTN_ID}.bpx-player-ctrl-btn {
        display: inline-flex !important; align-items: center !important; justify-content: center !important;
        width: 38px !important; height: 24px !important; margin-right: 4px !important;
        cursor: pointer; color: #fff !important; opacity: 1 !important; position: relative;
      }
      #${BTN_ID}.aitr-ctrl-btn {
        all: unset; display: inline-flex !important; align-items: center !important; justify-content: center !important;
        min-width: 36px !important; height: 32px !important; padding: 0 4px !important; margin: 0 4px !important;
        cursor: pointer !important; color: #fff !important; position: relative !important;
        flex: none !important; vertical-align: middle !important;
      }
      @media (prefers-reduced-motion: reduce) { #${BTN_ID}.aitr-pulse .aitr-sub-badge { animation: none; } }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  /* --------------------------------------------------- 首次发现引导气泡（只显示一次） */

  let hintHost = null;
  let hintTimer = 0;
  let hintChecked = false;

  function dismissHint(markSeen = true) {
    clearTimeout(hintTimer);
    hintTimer = 0;
    hintHost?.remove();
    hintHost = null;
    playerButton?.classList.remove('aitr-pulse');
    if (markSeen) {
      try { chrome.storage.local.set({ [HINT_KEY]: true }).catch(() => {}); } catch { /* 忽略 */ }
    }
  }

  async function maybeShowHint() {
    if (hintChecked || hintHost || !playerButton || active || life?.signal.aborted) return;
    hintChecked = true;
    let seen = false;
    try {
      const stored = await chrome.storage.local.get(HINT_KEY);
      seen = stored?.[HINT_KEY] === true;
    } catch {
      return;
    }
    if (seen || !playerButton?.isConnected || active || life?.signal.aborted) return;

    const r = playerButton.getBoundingClientRect();
    if (r.width < 10 || r.height < 10) return;

    playerButton.classList.add('aitr-pulse');
    const host = document.createElement('div');
    host.id = 'aitr-stream-hint';
    host.style.cssText = 'all: initial; position: fixed !important; z-index: 2147483647 !important; pointer-events: auto !important; margin: 0 !important;';
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = `
      .tip {
        position: relative; display: inline-flex; align-items: center; gap: 8px;
        padding: 7px 9px 7px 11px; border-radius: 9px;
        background: rgba(20, 22, 32, 0.95); color: #fff;
        border: 1px solid rgba(165, 180, 252, 0.45);
        box-shadow: 0 8px 26px rgba(0, 0, 0, 0.45);
        font: 500 12.5px/1.35 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
        white-space: nowrap;
        animation: in 0.22s ease-out;
      }
      @keyframes in { from { opacity: 0; transform: translateY(6px); } }
      .dot { width: 7px; height: 7px; border-radius: 50%; background: #818cf8; flex: none; }
      .x {
        all: unset; display: inline-grid; place-items: center; width: 18px; height: 18px;
        border-radius: 50%; cursor: pointer; color: rgba(255, 255, 255, 0.72); font-size: 14px; line-height: 1;
      }
      .x:hover { background: rgba(255, 255, 255, 0.16); color: #fff; }
      .arrow {
        position: absolute; bottom: -6px; width: 10px; height: 10px;
        background: rgba(20, 22, 32, 0.95);
        border-right: 1px solid rgba(165, 180, 252, 0.45);
        border-bottom: 1px solid rgba(165, 180, 252, 0.45);
        transform: rotate(45deg);
      }
    `;
    const tip = document.createElement('div');
    tip.className = 'tip';
    const dot = document.createElement('i');
    dot.className = 'dot';
    dot.setAttribute('aria-hidden', 'true');
    const text = document.createElement('span');
    text.textContent = t('点这里开启双语字幕');
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'x';
    close.textContent = '×';
    close.title = t('知道了');
    close.setAttribute('aria-label', close.title);
    close.addEventListener('click', (e) => { e.stopPropagation(); dismissHint(true); });
    const arrow = document.createElement('span');
    arrow.className = 'arrow';
    arrow.setAttribute('aria-hidden', 'true');
    tip.append(dot, text, close, arrow);
    root.append(style, tip);
    (document.body || document.documentElement).appendChild(host);
    hintHost = host;

    const placeTip = () => {
      if (!hintHost || !playerButton?.isConnected) return;
      const rect = playerButton.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      const tipW = tip.offsetWidth || 168;
      const tipH = tip.offsetHeight || 34;
      const anchorX = rect.left + rect.width / 2;
      const left = Math.max(12, Math.min(innerWidth - tipW - 12, anchorX - tipW / 2));
      const top = Math.max(12, rect.top - tipH - 12);
      host.style.setProperty('left', `${Math.round(left)}px`, 'important');
      host.style.setProperty('top', `${Math.round(top)}px`, 'important');
      arrow.style.left = `${Math.round(Math.max(14, Math.min(tipW - 24, anchorX - left - 5)))}px`;
    };
    placeTip();
    // YouTube 自动播放开关等相邻按钮常晚几百毫秒渲染，补一次对齐确保箭头指正按钮中心
    setTimeout(placeTip, 500);
    setTimeout(placeTip, 1200);

    // 8 秒后自动收起并记为已看过，不反复打扰
    hintTimer = setTimeout(() => dismissHint(true), 8000);
  }

  function removePlayerButton() {
    dismissHint(false);
    document.getElementById(BTN_ID)?.remove();
    playerButton = null;
    fallbackButtonHost?.remove();
    fallbackButtonHost = null;
  }

  /** 找到 YouTube 当前可见主播放器的控制栏锚点（避开隐藏的预览播放器 / 迷你播放器）。 */
  function findYouTubeControlAnchor() {
    const v = findVideo();
    const roots = [
      v?.closest?.('#movie_player, .html5-video-player'),
      document.getElementById('movie_player'),
      ...document.querySelectorAll('.html5-video-player'),
    ].filter(Boolean);
    const seen = new Set();
    for (const root of roots) {
      if (seen.has(root)) continue;
      seen.add(root);
      const pr = root.getBoundingClientRect();
      if (pr.width < 200 || pr.height < 120) continue;
      // 优先紧贴 CC 字幕按钮左侧，兼容 YouTube 2025/2026 的 .ytp-right-controls-left 与经典 .ytp-right-controls
      const cc = root.querySelector('.ytp-subtitles-button');
      if (cc?.parentElement) return { container: cc.parentElement, before: cc };
      const right = root.querySelector('.ytp-right-controls-left, .ytp-right-controls');
      if (right) return { container: right, before: right.firstChild };
    }
    return null;
  }

  /** 为 Netflix / Coursera / Udemy / TED 查找播放器控制条内的合适锚点。 */
  function findSiteControlAnchor() {
    const v = findVideo();
    if (site === 'netflix') {
      if (!/\/watch\/\d+/.test(location.pathname)) return null;
      const subBtn = document.querySelector('[data-uia="control-audio-subtitle"]');
      if (subBtn?.parentElement) return { container: subBtn.parentElement, before: subBtn };
      const bar = document.querySelector('.watch-video--bottom-controls-container [data-uia="controls-standard"]');
      if (bar) return { container: bar, before: bar.lastElementChild };
      return null;
    }
    if (site === 'coursera') {
      const scope = v?.closest?.('.video-js, .rc-VideoPlayer, .c-video-container') || document;
      const target = scope.querySelector('.vjs-subs-caps-button, .vjs-captions-button, .vjs-fullscreen-control');
      if (target?.parentElement) return { container: target.parentElement, before: target };
      const bar = scope.querySelector('.vjs-control-bar');
      if (bar) return { container: bar, before: bar.lastElementChild };
      return null;
    }
    if (site === 'udemy') {
      const scope = v?.closest?.('[class*="video-player--"], .video-js') || document;
      const target = scope.querySelector('[data-purpose="captions-dropdown-button"], .vjs-subs-caps-button, .vjs-captions-button');
      if (target?.parentElement) return { container: target.parentElement, before: target };
      const bar = scope.querySelector('[data-purpose="video-control-bar"], .vjs-control-bar');
      if (bar) return { container: bar, before: bar.lastElementChild };
      return null;
    }
    if (site === 'ted') {
      const scope = v?.closest?.('.video-js, [class*="Player"], [data-testid*="player" i]') || document;
      const target = scope.querySelector('.vjs-subs-caps-button, .vjs-captions-button, button[aria-label*="Subtitles" i], button[aria-label*="Captions" i]');
      if (target?.parentElement) return { container: target.parentElement, before: target };
      const bar = scope.querySelector('.vjs-control-bar');
      if (bar) return { container: bar, before: bar.lastElementChild };
      return null;
    }
    return null;
  }

  /** 控制条暂未找到时（如站点改版、TED 轻量播放器），在可见视频右上角放一个不遮挡控制栏的轻量开关。 */
  function placeCornerFallbackButton() {
    const v = findVideo();
    if (!v || document.fullscreenElement) {
      fallbackButtonHost?.remove();
      fallbackButtonHost = null;
      return;
    }
    if (site === 'netflix' && !/\/watch\/\d+/.test(location.pathname)) {
      fallbackButtonHost?.remove();
      fallbackButtonHost = null;
      return;
    }
    const r = v.getBoundingClientRect();
    if (r.width < 260 || r.height < 160 || r.bottom <= 0 || r.top >= innerHeight) {
      fallbackButtonHost?.remove();
      fallbackButtonHost = null;
      return;
    }
    if (!fallbackButtonHost || !fallbackButtonHost.isConnected) {
      const host = document.createElement('div');
      host.id = 'aitr-stream-fallback-btn';
      host.style.cssText = 'all: initial; position: fixed !important; top: 0; left: 0; z-index: 2147483645 !important; display: block !important;';
      const root = host.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      style.textContent = `
        .go {
          all: unset; display: inline-flex; align-items: center; gap: 5px;
          padding: 5px 10px 5px 8px; border-radius: 999px; cursor: pointer;
          background: rgba(20, 22, 32, 0.82); color: #fff;
          border: 1.5px solid rgba(165, 180, 252, 0.78);
          box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
          font: 600 12px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
        }
        .go:hover { background: rgba(74, 79, 192, 0.92); border-color: #c7d2fe; }
        .go.on { background: #6366f1; border-color: #a5b4fc; }
        .go svg { width: 14px; height: 14px; flex: none; }
      `;
      const go = document.createElement('button');
      go.type = 'button';
      go.className = 'go';
      go.appendChild(createSubIcon().firstChild);
      const label = document.createElement('span');
      label.textContent = active ? t('双语字幕已开') : t('双语字幕');
      go.appendChild(label);
      go.addEventListener('click', (e) => {
        e.stopPropagation();
        dismissHint(true);
        if (active) stop(); else loadAndStart();
      });
      root.append(style, go);
      (document.body || document.documentElement).appendChild(host);
      fallbackButtonHost = host;
      updateButtonState();
    }
    const btnW = fallbackButtonHost.shadowRoot?.querySelector('.go')?.offsetWidth || 88;
    const top = Math.max(8, r.top + 12);
    const left = Math.max(8, Math.min(innerWidth, r.right) - btnW - 12);
    fallbackButtonHost.style.setProperty('transform', `translate(${Math.round(left)}px, ${Math.round(top)}px)`, 'important');
  }

  function placePlayerButton() {
    if (!isKnownSite || life?.signal.aborted) return;
    if (settings.streamButton === false) {
      removePlayerButton();
      return;
    }
    ensurePlayerButtonStyle();

    if (site === 'youtube') {
      const anchor = findYouTubeControlAnchor();
      if (anchor) {
        if (!anchor.container.contains(playerButton)) {
          removePlayerButton();
          const btn = document.createElement('button');
          btn.id = BTN_ID;
          btn.type = 'button';
          btn.className = 'ytp-button';
          btn.appendChild(createSubIcon());
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            dismissHint(true);
            if (active) stop(); else loadAndStart();
          });
          anchor.container.insertBefore(btn, anchor.before || anchor.container.firstChild);
          playerButton = btn;
          updateButtonState();
          maybeShowHint();
        }
        return;
      }
    } else if (site === 'bilibili') {
      const v = findVideo();
      const scope = v?.closest?.('.bpx-player-container') || document;
      const controls = scope.querySelector('.bpx-player-control-bottom-right');
      if (controls) {
        if (!controls.contains(playerButton)) {
          removePlayerButton();
          const btn = document.createElement('div');
          btn.id = BTN_ID;
          btn.className = 'bpx-player-ctrl-btn';
          btn.setAttribute('role', 'button');
          btn.tabIndex = 0;
          btn.appendChild(createSubIcon());
          const toggle = (e) => {
            e.stopPropagation();
            dismissHint(true);
            if (active) stop(); else loadAndStart();
          };
          btn.addEventListener('click', toggle);
          btn.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') toggle(e); });
          controls.insertBefore(btn, controls.firstChild);
          playerButton = btn;
          updateButtonState();
          maybeShowHint();
        }
        return;
      }
    } else {
      const anchor = findSiteControlAnchor();
      if (anchor) {
        fallbackButtonHost?.remove();
        fallbackButtonHost = null;
        if (!anchor.container.contains(playerButton)) {
          removePlayerButton();
          const btn = document.createElement('button');
          btn.id = BTN_ID;
          btn.type = 'button';
          btn.className = 'aitr-ctrl-btn';
          btn.appendChild(createSubIcon());
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            dismissHint(true);
            if (active) stop(); else loadAndStart();
          });
          anchor.container.insertBefore(btn, anchor.before || anchor.container.lastElementChild);
          playerButton = btn;
          updateButtonState();
          maybeShowHint();
        }
        return;
      }
      // 控制栏未渲染或收起时（如 Netflix 自动收起控制条、TED 轻量页）：提供视频右上角轻量按钮
      if (!active) placeCornerFallbackButton();
      else {
        fallbackButtonHost?.remove();
        fallbackButtonHost = null;
      }
    }
  }

  /* --------------------------------------------------- 响应后台与弹窗消息 */

  function onMessage(message, _sender, sendResponse) {
    const type = message?.type;
    if (type === 'stream-subtitles-probe') {
      const v = findVideo();
      const nativeCount = nativeTrackList(v).length;
      const onWatchPage = (site === 'youtube' && Boolean(Lib.youtubeVideoId(location.href) || v))
        || (site === 'netflix' && (/\/watch\/\d+/.test(location.pathname) || Boolean(v)))
        || (isKnownSite && Boolean(v))
        || nativeCount > 0;
      sendResponse({
        supported: onWatchPage,
        active,
        site,
        nativeCount,
      });
      return false;
    }
    if (type === 'stream-subtitles-toggle') {
      if (active) {
        stop();
        sendResponse({ handled: true, active: false });
        return false;
      }
      // 扩展弹窗的按钮：用户明确要双语字幕，没有字幕轨也在浮层上说明
      if (message.force === true) {
        loadAndStart();
        sendResponse({ handled: true, active: true });
        return false;
      }
      // 右键「翻译这个视频」：先确认这个视频真有字幕轨才接手，否则回 handled: false，
      // 由后台照常走整份视频翻译或实时字幕，不在没有字幕的视频上走进死胡同
      (async () => {
        const srcUrl = String(message.srcUrl || '');
        // 普通网页只看被右键的那个视频；平台页的视频常是 blob 地址，对不上时取正在看的那个
        const v = matchVideo(srcUrl) || (isKnownSite || !srcUrl ? findVideo() : null);
        const found = v || isKnownSite ? await discoverTracks(v) : { tracks: [] };
        if (active) {
          sendResponse({ handled: true, active: true });
          return;
        }
        if (!found.tracks.length) {
          sendResponse({ handled: false });
          return;
        }
        sendResponse({ handled: true, active: true });
        loadAndStart(srcUrl, { video: v, videoId: found.videoId, tracks: found.tracks });
      })().catch(() => sendResponse({ handled: false }));
      return true; // 异步回复
    }
    return false;
  }

  /* --------------------------------------------------- 启动与生命周期清理 */

  async function init() {
    await AITrI18n.ready;
    settings = await S.loadSettings();
    mode = MODE_ORDER.includes(settings.streamMode) ? settings.streamMode : 'bilingual';
    sizeScale = Number(settings.streamSize) || 1;

    try {
      chrome.runtime.onMessage.addListener(onMessage);
      life?.onRetire(() => {
        chrome.runtime.onMessage.removeListener(onMessage);
        stop();
        removePlayerButton();
      });
    } catch { /* 扩展已更新 */ }

    // 监听设置变更（切换平台、目标语言或按钮开关）
    try {
      const onStorage = (changes, area) => {
        if (area !== 'local' || !changes.settings) return;
        const prev = settings;
        settings = S.normalize(changes.settings.newValue);
        if (prev.streamButton !== settings.streamButton) placePlayerButton();
        if (active && (prev.target !== settings.target || prev.provider !== settings.provider)) {
          if (selectedTrack) startTrack(selectedTrack);
        }
      };
      chrome.storage.onChanged.addListener(onStorage);
      life?.onRetire(() => chrome.storage.onChanged.removeListener(onStorage));
    } catch { /* 忽略 */ }

    const opts = { passive: true, signal: life?.signal };
    document.addEventListener('fullscreenchange', () => syncPosition(), opts);
    window.addEventListener('resize', () => syncPosition(), opts);
    window.addEventListener('scroll', () => syncPosition(), { capture: true, passive: true, signal: life?.signal });

    if (isKnownSite) {
      window.addEventListener('yt-navigate-finish', () => {
        checkNavigationChange();
        setTimeout(placePlayerButton, 400);
      }, opts);
      window.addEventListener('popstate', () => {
        checkNavigationChange();
        setTimeout(placePlayerButton, 400);
      }, opts);

      placePlayerButton();
      const timer = setInterval(() => {
        if (life?.signal.aborted) { clearInterval(timer); return; }
        checkNavigationChange();
        placePlayerButton();
      }, 1500);
      life?.onRetire(() => clearInterval(timer));
    }
  }

  init().catch(() => {});
})();
