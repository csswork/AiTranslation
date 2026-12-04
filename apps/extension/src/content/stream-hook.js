/**
 * 流媒体主世界字幕捕获脚本（manifest 以 world: "MAIN"、document_start 只加载在 YouTube 与 Bilibili）。
 *
 * 为什么需要主世界脚本：
 *   1. YouTube 的 movie_player.getPlayerResponse() / ytInitialPlayerResponse 与 Bilibili 的 __INITIAL_STATE__
 *      只存在于页面主世界，隔离世界的内容脚本读不到。
 *   2. YouTube 近年对 /api/timedtext 做 PO Token（pot）校验：在页面主世界观察播放器自己发出的请求，
 *      可以直接拿到已签名的字幕数据，不需要把任何凭据或网址交给后台。
 *
 * 通信约定：只与同窗口隔离世界脚本通过 window.postMessage 交换数据；拉取字幕只允许官方字幕域名。
 */
(() => {
  if (window.__aitrStreamHookInstalled) return;
  window.__aitrStreamHookInstalled = true;

  const UI_SOURCE = 'aitr-stream-ui';
  const HOOK_SOURCE = 'aitr-stream-hook';
  const host = String(location.hostname || '').toLowerCase();
  const isYouTube = host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtube-nocookie.com' || host.endsWith('.youtube-nocookie.com');
  const isBilibili = host === 'bilibili.com' || host.endsWith('.bilibili.com');
  if (!isYouTube && !isBilibili) return;

  /** 最近捕获的字幕响应体：key → { url, body, format, at } */
  const captionCache = new Map();
  /** 按视频 ID 记住播放器最近一次发出 /api/timedtext 时携带的 PO Token 参数，切换其他轨道时可直接复用。 */
  const ytPotCache = new Map();
  /** B站最近捕获的播放器字幕列表：cid → tracks[] */
  const biliTracksCache = new Map();
  /** 正在等待某个视频字幕被播放器捕获的回调列表。 */
  const waiters = [];
  const MAX_CACHE = 24;

  function trimCache(map) {
    while (map.size > MAX_CACHE) {
      const first = map.keys().next().value;
      map.delete(first);
    }
  }

  function allowedSubtitleUrl(rawUrl) {
    try {
      const u = new URL(rawUrl, location.href);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
      const h = u.hostname.toLowerCase();
      if (isYouTube) return h === 'youtube.com' || h.endsWith('.youtube.com') || h.endsWith('.googlevideo.com');
      if (isBilibili) return h === 'bilibili.com' || h.endsWith('.bilibili.com') || h.endsWith('.hdslb.com');
      return false;
    } catch {
      return false;
    }
  }

  function ytVideoId() {
    try {
      const player = document.getElementById('movie_player');
      const id = player?.getVideoData?.()?.video_id || player?.getPlayerResponse?.()?.videoDetails?.videoId;
      if (id) return String(id);
    } catch { /* 忽略 */ }
    try {
      const u = new URL(location.href);
      const v = u.searchParams.get('v');
      if (v) return v;
      const m = /^\/(?:shorts|embed|live)\/([\w-]{6,20})/.exec(u.pathname);
      if (m) return m[1];
    } catch { /* 忽略 */ }
    return '';
  }

  function ytCacheKey(videoId, lang, isAsr) {
    return `yt:${videoId}:${String(lang || '').toLowerCase()}:${isAsr ? 'asr' : 'man'}`;
  }

  function notifyWaiters(entry) {
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      const w = waiters[i];
      if (w.match(entry)) {
        waiters.splice(i, 1);
        clearTimeout(w.timer);
        w.resolve(entry);
      }
    }
  }

  function waitForCapture(match, timeoutMs = 3800) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const idx = waiters.indexOf(item);
        if (idx >= 0) waiters.splice(idx, 1);
        resolve(null);
      }, timeoutMs);
      const item = { match, resolve, timer };
      waiters.push(item);
    });
  }

  function recordTimedText(urlStr, body) {
    try {
      const u = new URL(urlStr, location.href);
      if (!u.pathname.includes('/api/timedtext')) return;
      const v = u.searchParams.get('v') || ytVideoId();
      const pot = u.searchParams.get('pot');
      if (v && pot) {
        ytPotCache.set(v, { pot, potc: u.searchParams.get('potc') || '', at: Date.now() });
        trimCache(ytPotCache);
      }
      if (!body || !String(body).trim()) return;
      const lang = u.searchParams.get('tlang') || u.searchParams.get('lang') || '';
      const isAsr = u.searchParams.get('kind') === 'asr';
      const format = String(body).trim().startsWith('{') ? 'json3' : 'xml';
      const entry = { site: 'youtube', videoId: v, lang, isAsr, url: u.href, body: String(body), format, at: Date.now() };
      captionCache.set(ytCacheKey(v, lang, isAsr), entry);
      // 同时存一个按视频兜底的键，方便拿不到具体 lang 时匹配
      captionCache.set(`yt:${v}:latest`, entry);
      trimCache(captionCache);
      notifyWaiters(entry);
    } catch { /* 忽略 */ }
  }

  function normalizeBiliTracks(list) {
    if (!Array.isArray(list)) return [];
    return list
      .filter((item) => item && item.subtitle_url)
      .map((item, idx) => {
        const rawUrl = String(item.subtitle_url);
        const url = rawUrl.startsWith('//') ? `https:${rawUrl}` : rawUrl.replace(/^http:\/\//i, 'https://');
        const lang = String(item.lan || '').trim();
        const isAsr = lang.startsWith('ai-') || Number(item.ai_type) === 1 || Number(item.type) === 1;
        return {
          id: `bili:${item.id_str || item.id || idx}:${lang}`,
          lang,
          name: String(item.lan_doc || lang || `Track ${idx + 1}`),
          isAsr,
          baseUrl: url,
          isDefault: idx === 0,
        };
      });
  }

  function recordBiliPlayer(urlStr, body) {
    if (!body) return;
    try {
      const u = new URL(urlStr, location.href);
      if (!u.pathname.includes('/x/player/')) return;
      const json = JSON.parse(body);
      const subs = json?.data?.subtitle?.subtitles;
      const cid = String(u.searchParams.get('cid') || json?.data?.cid || '');
      if (Array.isArray(subs) && cid) {
        biliTracksCache.set(cid, normalizeBiliTracks(subs));
        trimCache(biliTracksCache);
      }
    } catch { /* 忽略 */ }
  }

  function recordBiliSubtitle(urlStr, body) {
    if (!body || !String(body).trim().startsWith('{')) return;
    try {
      const u = new URL(urlStr, location.href);
      if (!u.hostname.endsWith('.hdslb.com')) return;
      const key = `bili:${u.pathname}`;
      const entry = { site: 'bilibili', url: u.href, body: String(body), format: 'bili-json', at: Date.now() };
      captionCache.set(key, entry);
      trimCache(captionCache);
      notifyWaiters(entry);
    } catch { /* 忽略 */ }
  }

  function inspectResponse(urlStr, text) {
    if (!urlStr || !text) return;
    if (isYouTube && urlStr.includes('/api/timedtext')) {
      recordTimedText(urlStr, text);
    } else if (isBilibili) {
      if (urlStr.includes('/x/player/')) recordBiliPlayer(urlStr, text);
      else if (urlStr.includes('hdslb.com') && (urlStr.includes('subtitle') || text.includes('"body"'))) {
        recordBiliSubtitle(urlStr, text);
      }
    }
  }

  /* --------------------------------------------------- 轻量观察 fetch / XHR */
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function aitrFetch(...args) {
      const req = args[0];
      const urlStr = typeof req === 'string' ? req : req?.url || '';
      const interesting = (isYouTube && urlStr.includes('/api/timedtext'))
        || (isBilibili && (urlStr.includes('/x/player/') || urlStr.includes('hdslb.com')));
      const promise = origFetch.apply(this, args);
      if (interesting) {
        promise.then((res) => {
          if (!res || !res.ok) return;
          try {
            res.clone().text().then((txt) => inspectResponse(res.url || urlStr, txt)).catch(() => {});
          } catch { /* 忽略 */ }
        }, () => {});
      }
      return promise;
    };
  }

  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function aitrOpen(method, url, ...rest) {
    this.__aitrUrl = typeof url === 'string' ? url : String(url || '');
    return origOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function aitrSend(...args) {
    const urlStr = this.__aitrUrl || '';
    const interesting = (isYouTube && urlStr.includes('/api/timedtext'))
      || (isBilibili && (urlStr.includes('/x/player/') || urlStr.includes('hdslb.com')));
    if (interesting) {
      this.addEventListener('load', () => {
        try {
          if (this.status >= 200 && this.status < 300 && (this.responseType === '' || this.responseType === 'text')) {
            inspectResponse(this.responseURL || urlStr, this.responseText);
          }
        } catch { /* 忽略 */ }
      });
    }
    return origSend.apply(this, args);
  };

  /* --------------------------------------------------- YouTube 字幕列表与拉取 */

  function ytTracks() {
    const videoId = ytVideoId();
    let resp = null;
    try {
      const player = document.getElementById('movie_player');
      resp = player?.getPlayerResponse?.() || null;
    } catch { /* 忽略 */ }
    // 只有当 ytInitialPlayerResponse 属于当前视频时才拿来兜底，避免 SPA 切页读到旧视频
    if (!resp?.captions && window.ytInitialPlayerResponse) {
      const initId = window.ytInitialPlayerResponse?.videoDetails?.videoId || '';
      if (!videoId || !initId || initId === videoId) resp = window.ytInitialPlayerResponse;
    }
    const rawTracks = resp?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
    const list = Array.isArray(rawTracks) ? rawTracks : [];
    const tracks = list
      .filter((tr) => tr && tr.baseUrl)
      .map((tr, idx) => {
        const name = tr.name?.simpleText
          || (Array.isArray(tr.name?.runs) ? tr.name.runs.map((r) => r.text).join('') : '')
          || tr.languageCode
          || `Track ${idx + 1}`;
        const isAsr = tr.kind === 'asr';
        return {
          id: tr.vssId || `yt:${tr.languageCode || idx}:${isAsr ? 'asr' : 'man'}`,
          vssId: tr.vssId || '',
          lang: String(tr.languageCode || ''),
          name: String(name),
          isAsr,
          baseUrl: String(tr.baseUrl),
          isDefault: idx === 0,
        };
      });
    return { videoId, tracks };
  }

  async function fetchYouTubeWithUrl(baseUrl, videoId, lang, isAsr) {
    if (!baseUrl || !allowedSubtitleUrl(baseUrl)) return null;
    try {
      const u = new URL(baseUrl, location.href);
      u.searchParams.set('fmt', 'json3');
      const potInfo = ytPotCache.get(videoId);
      if (potInfo?.pot && !u.searchParams.get('pot')) {
        u.searchParams.set('pot', potInfo.pot);
        if (potInfo.potc) u.searchParams.set('potc', potInfo.potc);
      }
      const res = await origFetch.call(window, u.href, { credentials: 'include' });
      if (res.ok) {
        const body = await res.text();
        if (body && body.trim()) {
          const format = body.trim().startsWith('{') ? 'json3' : 'xml';
          captionCache.set(ytCacheKey(videoId, lang, isAsr), {
            site: 'youtube', videoId, lang, isAsr, url: u.href, body, format, at: Date.now(),
          });
          trimCache(captionCache);
          return { format, body };
        }
      }
    } catch { /* 继续走播放器兜底 */ }
    return null;
  }

  async function fetchYouTubeTrack(track) {
    const videoId = track.videoId || ytVideoId();
    const key = ytCacheKey(videoId, track.lang, track.isAsr);
    const cached = captionCache.get(key);
    if (cached && cached.body) {
      return { format: cached.format, body: cached.body };
    }

    // 1. 直接用页面主世界身份拉取 json3（若已抓到本视频的 pot 令牌一并带上）
    const direct = await fetchYouTubeWithUrl(track.baseUrl, videoId, track.lang, track.isAsr);
    if (direct) return direct;

    // 2. PO Token 兜底：通过播放器原生 CC 按钮 / captions API 触发一次合法的 /api/timedtext 请求并捕获
    try {
      const player = document.getElementById('movie_player');
      if (player) {
        const captured = waitForCapture(
          (entry) => entry.site === 'youtube' && (!videoId || entry.videoId === videoId),
          4500
        );
        const ccBtn = player.querySelector('.ytp-subtitles-button');
        const wasOn = ccBtn?.getAttribute('aria-pressed') === 'true';
        try { player.loadModule?.('captions'); } catch { /* 忽略 */ }
        if (ccBtn) {
          if (!wasOn) {
            ccBtn.click();
          } else {
            // 原本就开着但早于脚本捕获：短暂关再开以触发带 pot 的新请求
            ccBtn.click();
            await new Promise((r) => setTimeout(r, 120));
            ccBtn.click();
          }
        }
        try {
          player.setOption?.('captions', 'track', {
            languageCode: track.lang,
            ...(track.vssId ? { vssId: track.vssId } : {}),
            ...(track.isAsr ? { kind: 'asr' } : {}),
          });
        } catch { /* 忽略 */ }
        const hit = await captured;
        if (hit?.body) {
          // 如果捕获到的正好是目标语言直接返回；否则用刚拿到的 pot 再拉一次目标轨道
          const wantLang = String(track.lang || '').toLowerCase().split('-')[0];
          const gotLang = String(hit.lang || '').toLowerCase().split('-')[0];
          if (!wantLang || !gotLang || wantLang === gotLang) {
            return { format: hit.format, body: hit.body };
          }
          const retry = await fetchYouTubeWithUrl(track.baseUrl, videoId, track.lang, track.isAsr);
          if (retry) return retry;
          return { format: hit.format, body: hit.body };
        }
      }
    } catch { /* 忽略 */ }

    // 3. 若刚捕获到了本视频的任意字幕作为最后回退
    const fallback = captionCache.get(`yt:${videoId}:latest`);
    if (fallback?.body) return { format: fallback.format, body: fallback.body };

    throw new Error('empty_track');
  }

  /* --------------------------------------------------- Bilibili 字幕列表与拉取 */

  function biliVideoMeta() {
    const state = window.__INITIAL_STATE__ || {};
    const videoData = state.videoData || {};
    const epInfo = state.epInfo || {};
    const p = Number(state.p) || Number(new URLSearchParams(location.search).get('p')) || 1;
    const pageInfo = Array.isArray(videoData.pages) ? (videoData.pages[p - 1] || videoData.pages[0]) : null;
    let bvid = videoData.bvid || epInfo.bvid || '';
    let aid = videoData.aid || epInfo.aid || '';
    let cid = pageInfo?.cid || videoData.cid || epInfo.cid || '';
    try {
      const info = window.player?.getVideoInfo?.();
      if (info?.bvid) bvid = info.bvid;
      if (info?.aid) aid = info.aid;
      if (info?.cid) cid = info.cid;
    } catch { /* 忽略 */ }
    if (!bvid) {
      const m = /\/video\/(BV[\w]+)/i.exec(location.pathname);
      if (m) bvid = m[1];
    }
    return { bvid: String(bvid || ''), aid: String(aid || ''), cid: String(cid || ''), videoId: `${bvid || aid}:${cid}` };
  }

  async function biliTracks() {
    const meta = biliVideoMeta();
    if (meta.cid && biliTracksCache.has(meta.cid)) {
      return { videoId: meta.videoId, tracks: biliTracksCache.get(meta.cid) };
    }
    if (meta.cid && (meta.bvid || meta.aid)) {
      const query = meta.bvid
        ? `bvid=${encodeURIComponent(meta.bvid)}&cid=${encodeURIComponent(meta.cid)}`
        : `aid=${encodeURIComponent(meta.aid)}&cid=${encodeURIComponent(meta.cid)}`;
      for (const endpoint of ['https://api.bilibili.com/x/player/wbi/v2', 'https://api.bilibili.com/x/player/v2']) {
        try {
          const res = await origFetch.call(window, `${endpoint}?${query}`, { credentials: 'include' });
          if (!res.ok) continue;
          const json = await res.json();
          const subs = json?.data?.subtitle?.subtitles;
          if (Array.isArray(subs)) {
            const tracks = normalizeBiliTracks(subs);
            biliTracksCache.set(meta.cid, tracks);
            trimCache(biliTracksCache);
            return { videoId: meta.videoId, tracks };
          }
        } catch { /* 换下一个端点 */ }
      }
    }
    return { videoId: meta.videoId, tracks: [] };
  }

  async function fetchBiliTrack(track) {
    if (!track.baseUrl || !allowedSubtitleUrl(track.baseUrl)) throw new Error('invalid_url');
    const u = new URL(track.baseUrl, location.href);
    const key = `bili:${u.pathname}`;
    const cached = captionCache.get(key);
    if (cached?.body) return { format: 'bili-json', body: cached.body };

    const res = await origFetch.call(window, u.href);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.text();
    if (!body || !body.trim()) throw new Error('empty_track');
    captionCache.set(key, { site: 'bilibili', url: u.href, body, format: 'bili-json', at: Date.now() });
    trimCache(captionCache);
    return { format: 'bili-json', body };
  }

  /* --------------------------------------------------- 与隔离世界脚本通信 */

  window.addEventListener('message', async (event) => {
    if (event.source !== window) return;
    const msg = event.data;
    if (!msg || msg.source !== UI_SOURCE || !msg.id) return;
    const reply = (payload) => window.postMessage({ source: HOOK_SOURCE, id: msg.id, ...payload }, '*');
    try {
      if (msg.type === 'get-tracks') {
        const result = isYouTube ? ytTracks() : await biliTracks();
        reply({ ok: true, site: isYouTube ? 'youtube' : 'bilibili', ...result });
      } else if (msg.type === 'fetch-track') {
        const data = isYouTube ? await fetchYouTubeTrack(msg.track || {}) : await fetchBiliTrack(msg.track || {});
        reply({ ok: true, ...data });
      } else {
        reply({ ok: false, error: 'unknown_action' });
      }
    } catch (err) {
      reply({ ok: false, error: String(err?.message || err) });
    }
  });
})();
