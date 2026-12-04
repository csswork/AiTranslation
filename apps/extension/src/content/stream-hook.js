/**
 * 流媒体主世界字幕捕获脚本（manifest 以 world: "MAIN"、document_start 加载在
 * YouTube / Bilibili / Netflix / Coursera / Udemy / TED）。
 *
 * 为什么需要主世界脚本：
 *   1. 各大平台的播放器内部状态（YouTube movie_player、Bilibili __INITIAL_STATE__、
 *      Netflix manifest、Coursera/Udemy 课程 API、TED __NEXT_DATA__）只存在于页面主世界。
 *   2. 在页面主世界观察播放器自己发出的字幕请求，可以直接拿到带有效签名的字幕数据，
 *      不需要把任何凭据或任意网址交给后台代请求。
 *
 * 通信约定：只与同窗口隔离世界脚本通过 window.postMessage 交换数据；拉取字幕严格限制在各平台官方字幕域名。
 */
(() => {
  // manifest 每个框架只注入一次，不在 window 上留安装标记（网页能读到，等于暴露装了扩展）
  const UI_SOURCE = 'aitr-stream-ui';
  const HOOK_SOURCE = 'aitr-stream-hook';
  const host = String(location.hostname || '').toLowerCase();
  // 与 manifest 的 matches、lib/stream-subtitles.js 的 HOOK_HOSTS 一致
  const site = ({
    'www.youtube.com': 'youtube',
    'm.youtube.com': 'youtube',
    'music.youtube.com': 'youtube',
    'www.bilibili.com': 'bilibili',
    'www.netflix.com': 'netflix',
    'www.coursera.org': 'coursera',
    'www.udemy.com': 'udemy',
    'www.ted.com': 'ted',
  })[host] || '';
  if (!site) return;

  /** 最近捕获的字幕响应体：key → { site, videoId?, lang?, url, body, format, at } */
  const captionCache = new Map();
  /** 按视频 ID 记住 YouTube 播放器最近一次携带的 PO Token 参数，切换轨道时复用。 */
  const ytPotCache = new Map();
  /** 各站点按 videoId / page 缓存的轨道列表：key → tracks[] */
  const trackListCache = new Map();
  /** 正在等待某条字幕被播放器捕获的回调列表。 */
  const waiters = [];
  const MAX_CACHE = 32;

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
      if (site === 'youtube') return h === 'youtube.com' || h.endsWith('.youtube.com') || h.endsWith('.googlevideo.com');
      if (site === 'bilibili') return h === 'bilibili.com' || h.endsWith('.bilibili.com') || h.endsWith('.hdslb.com');
      if (site === 'netflix') return h === 'netflix.com' || h.endsWith('.netflix.com') || h.endsWith('.nflxvideo.net');
      if (site === 'coursera') return h === 'coursera.org' || h.endsWith('.coursera.org') || h.endsWith('.cloudfront.net');
      if (site === 'udemy') return h === 'udemy.com' || h.endsWith('.udemy.com') || h.endsWith('.udemycdn.com');
      if (site === 'ted') return h === 'ted.com' || h.endsWith('.ted.com') || h.endsWith('.tedcdn.com');
      return false;
    } catch {
      return false;
    }
  }

  function mergeTracks(key, incoming) {
    if (!Array.isArray(incoming) || !incoming.length) return;
    const prev = trackListCache.get(key) || [];
    const byId = new Map(prev.map((tr) => [tr.id, tr]));
    for (const tr of incoming) {
      if (!tr || !tr.id) continue;
      byId.set(tr.id, { ...(byId.get(tr.id) || {}), ...tr });
    }
    trackListCache.set(key, [...byId.values()]);
    trimCache(trackListCache);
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

  function waitForCapture(match, timeoutMs = 4500) {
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

  function detectFormat(body, hint = '') {
    if (hint) return hint;
    const s = String(body || '').trim();
    if (!s) return '';
    if (s.startsWith('WEBVTT')) return 'vtt';
    if (s.startsWith('<')) return (/<tt\b/i.test(s) || /\bbegin="/i.test(s)) ? 'ttml' : 'xml';
    if (s.startsWith('{')) return 'json';
    return 'vtt';
  }

  /* --------------------------------------------------- YouTube */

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

  const ytCacheKey = (videoId, lang, isAsr) => `yt:${videoId}:${String(lang || '').toLowerCase()}:${isAsr ? 'asr' : 'man'}`;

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
      captionCache.set(`yt:${v}:latest`, entry);
      trimCache(captionCache);
      notifyWaiters(entry);
    } catch { /* 忽略 */ }
  }

  function ytTracks() {
    const videoId = ytVideoId();
    let resp = null;
    try {
      const player = document.getElementById('movie_player');
      resp = player?.getPlayerResponse?.() || null;
    } catch { /* 忽略 */ }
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
    if (cached?.body) return { format: cached.format, body: cached.body };

    const direct = await fetchYouTubeWithUrl(track.baseUrl, videoId, track.lang, track.isAsr);
    if (direct) return direct;

    try {
      const player = document.getElementById('movie_player');
      if (player) {
        const captured = waitForCapture(
          (entry) => entry.site === 'youtube' && (!videoId || entry.videoId === videoId),
          4500
        );
        const ccBtn = player.querySelector('.ytp-subtitles-button');
        const wasOn = ccBtn?.getAttribute('aria-pressed') === 'true';
        let prevTrack = null;
        try { prevTrack = wasOn ? player.getOption?.('captions', 'track') : null; } catch { /* 忽略 */ }
        try { player.loadModule?.('captions'); } catch { /* 忽略 */ }
        if (ccBtn) {
          if (!wasOn) ccBtn.click();
          else {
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
        let hit;
        try {
          hit = await captured;
        } finally {
          // 只为了让播放器发出带签名的请求才动了 CC：还原用户原来的开关与轨道（YouTube 会记住 CC 开关）
          try {
            if (!wasOn && ccBtn?.getAttribute('aria-pressed') === 'true') ccBtn.click();
            else if (wasOn && prevTrack && typeof prevTrack === 'object' && Object.keys(prevTrack).length) {
              player.setOption?.('captions', 'track', prevTrack);
            }
          } catch { /* 忽略 */ }
        }
        if (hit?.body) {
          const wantLang = String(track.lang || '').toLowerCase().split('-')[0];
          const gotLang = String(hit.lang || '').toLowerCase().split('-')[0];
          if (!wantLang || !gotLang || wantLang === gotLang) return { format: hit.format, body: hit.body };
          const retry = await fetchYouTubeWithUrl(track.baseUrl, videoId, track.lang, track.isAsr);
          if (retry) return retry;
          return { format: hit.format, body: hit.body };
        }
      }
    } catch { /* 忽略 */ }

    const fallback = captionCache.get(`yt:${videoId}:latest`);
    if (fallback?.body) return { format: fallback.format, body: fallback.body };
    throw new Error('empty_track');
  }

  /* --------------------------------------------------- Bilibili */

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
          format: 'bili-json',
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
        trackListCache.set(`bili:${cid}`, normalizeBiliTracks(subs));
        trimCache(trackListCache);
      }
    } catch { /* 忽略 */ }
  }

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
    const cacheKey = `bili:${meta.cid}`;
    if (meta.cid && trackListCache.has(cacheKey)) {
      return { videoId: meta.videoId, tracks: trackListCache.get(cacheKey) };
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
            trackListCache.set(cacheKey, tracks);
            trimCache(trackListCache);
            return { videoId: meta.videoId, tracks };
          }
        } catch { /* 换下一个端点 */ }
      }
    }
    return { videoId: meta.videoId, tracks: [] };
  }

  /* --------------------------------------------------- Netflix */

  function netflixVideoId() {
    const m = /\/watch\/(\d+)/.exec(location.pathname);
    return m ? m[1] : '';
  }

  function extractNetflixUrl(downloadable) {
    if (!downloadable || typeof downloadable !== 'object') return '';
    const urls = downloadable.urls;
    if (Array.isArray(urls)) {
      const hit = urls.find((item) => typeof item === 'string' || item?.url);
      return typeof hit === 'string' ? hit : (hit?.url || '');
    }
    if (urls && typeof urls === 'object') {
      const first = Object.values(urls).find((v) => typeof v === 'string' && /^https?:\/\//i.test(v));
      if (first) return first;
    }
    if (typeof downloadable.url === 'string') return downloadable.url;
    return '';
  }

  function recordNetflixManifest(parsed) {
    try {
      const root = parsed?.result && typeof parsed.result === 'object' ? parsed.result : parsed;
      const list = Array.isArray(root?.timedtexttracks) ? root.timedtexttracks : null;
      if (!list || !list.length) return;
      const movieId = String(root.movieId || netflixVideoId() || 'latest');
      const preferredProfiles = ['webvtt-lssdh-ios8', 'dfxp-ls-sdh', 'simplesdh', 'imsc1.1', 'nflx-cmisc'];
      const tracks = [];
      for (let i = 0; i < list.length; i += 1) {
        const tr = list[i];
        if (!tr || tr.isNoneTrack || tr.hydrated === false) continue;
        const dl = tr.ttDownloadables;
        if (!dl || typeof dl !== 'object') continue;
        let chosenUrl = '';
        let chosenFormat = 'ttml';
        for (const profile of preferredProfiles) {
          if (!dl[profile]) continue;
          const u = extractNetflixUrl(dl[profile]);
          if (u) {
            chosenUrl = u;
            chosenFormat = profile.includes('webvtt') ? 'vtt' : 'ttml';
            break;
          }
        }
        if (!chosenUrl) {
          for (const [profile, obj] of Object.entries(dl)) {
            if (profile.includes('image') || profile.includes('bif')) continue;
            const u = extractNetflixUrl(obj);
            if (u) {
              chosenUrl = u;
              chosenFormat = profile.includes('webvtt') ? 'vtt' : 'ttml';
              break;
            }
          }
        }
        if (!chosenUrl) continue;
        const lang = String(tr.language || '').trim();
        const name = String(tr.languageDescription || lang || `Track ${i + 1}`);
        tracks.push({
          id: `nf:${movieId}:${tr.new_track_id || tr.trackId || `${lang}-${i}`}`,
          lang,
          name,
          isAsr: tr.trackType === 'ASSISTIVE' || tr.isForcedNarrative === true,
          baseUrl: chosenUrl,
          format: chosenFormat,
          isDefault: tr.isForcedNarrative !== true && tracks.length === 0,
        });
      }
      if (tracks.length) {
        mergeTracks(`nf:${movieId}`, tracks);
        mergeTracks('nf:latest', tracks);
      }
    } catch { /* 忽略 */ }
  }

  function recordNetflixSubtitleBody(urlStr, body) {
    const trimmed = String(body || '').trim();
    if (!trimmed) return;
    const isTtml = (trimmed.startsWith('<?xml') || trimmed.startsWith('<tt')) && (/<tt\b/i.test(trimmed) || /\bbegin="/i.test(trimmed));
    const isVtt = trimmed.startsWith('WEBVTT');
    if (!isTtml && !isVtt) return;
    const movieId = netflixVideoId() || 'latest';
    const langMatch = /\bxml:lang="([^"]+)"/i.exec(trimmed) || /\blang="([^"]+)"/i.exec(trimmed);
    const lang = langMatch ? langMatch[1] : '';
    const format = isVtt ? 'vtt' : 'ttml';
    const trackId = `nf:cap:${movieId}:${lang || 'current'}`;
    const entry = { site: 'netflix', videoId: movieId, lang, url: urlStr, body: trimmed, format, at: Date.now() };
    captionCache.set(trackId, entry);
    captionCache.set(`url:${urlStr}`, entry);
    captionCache.set(`nf:${movieId}:latest`, entry);
    trimCache(captionCache);
    mergeTracks(`nf:${movieId}`, [{
      id: trackId,
      lang,
      name: lang || 'Subtitles',
      isAsr: false,
      baseUrl: urlStr,
      format,
      isDefault: true,
    }]);
    notifyWaiters(entry);
  }

  /* --------------------------------------------------- Coursera / Udemy / TED */

  function recordCourseraResponse(urlStr, body) {
    const trimmed = String(body || '').trim();
    if (!trimmed) return;
    const pageKey = `coursera:${location.pathname}`;
    if (trimmed.startsWith('WEBVTT') || urlStr.includes('subtitleAssetProxy') || /\.vtt(\?|$)/i.test(urlStr)) {
      if (!trimmed.startsWith('WEBVTT')) return;
      const u = new URL(urlStr, location.href);
      const lang = u.searchParams.get('languageCode') || u.searchParams.get('lang') || '';
      const id = `coursera:vtt:${lang || u.pathname.slice(-24)}`;
      const entry = { site: 'coursera', url: u.href, lang, body: trimmed, format: 'vtt', at: Date.now() };
      captionCache.set(`url:${u.href}`, entry);
      captionCache.set(id, entry);
      trimCache(captionCache);
      mergeTracks(pageKey, [{ id, lang, name: lang || 'Subtitles', isAsr: false, baseUrl: u.href, format: 'vtt', isDefault: true }]);
      notifyWaiters(entry);
      return;
    }
    if (trimmed.startsWith('{') && trimmed.includes('subtitlesVtt')) {
      try {
        const json = JSON.parse(trimmed);
        const elements = Array.isArray(json?.elements) ? json.elements : [json];
        const found = [];
        for (const el of elements) {
          const map = el?.subtitlesVtt || el?.subtitles;
          if (!map || typeof map !== 'object') continue;
          for (const [lang, rawUrl] of Object.entries(map)) {
            if (typeof rawUrl !== 'string' || !rawUrl) continue;
            const fullUrl = new URL(rawUrl, location.origin).href;
            found.push({
              id: `coursera:${lang}`,
              lang,
              name: lang,
              isAsr: false,
              baseUrl: fullUrl,
              format: 'vtt',
              isDefault: lang === 'en',
            });
          }
        }
        if (found.length) mergeTracks(pageKey, found);
      } catch { /* 忽略 */ }
    }
  }

  function recordUdemyResponse(urlStr, body) {
    const trimmed = String(body || '').trim();
    if (!trimmed) return;
    const pageKey = `udemy:${location.pathname}`;
    if (trimmed.startsWith('WEBVTT')) {
      const u = new URL(urlStr, location.href);
      const id = `udemy:vtt:${u.pathname.slice(-28)}`;
      const entry = { site: 'udemy', url: u.href, body: trimmed, format: 'vtt', at: Date.now() };
      captionCache.set(`url:${u.href}`, entry);
      captionCache.set(id, entry);
      trimCache(captionCache);
      mergeTracks(pageKey, [{ id, lang: '', name: 'Subtitles', isAsr: false, baseUrl: u.href, format: 'vtt', isDefault: true }]);
      notifyWaiters(entry);
      return;
    }
    if (trimmed.startsWith('{') && trimmed.includes('"captions"')) {
      try {
        const json = JSON.parse(trimmed);
        const captions = json?.asset?.captions || json?.captions;
        if (!Array.isArray(captions)) return;
        const found = captions
          .filter((c) => c && c.url)
          .map((c, idx) => {
            const lang = String(c.locale_id || c.lang || '').replace(/_/g, '-');
            const name = String(c.video_label || c.title || lang || `Track ${idx + 1}`);
            return {
              id: `udemy:${c.id || idx}:${lang}`,
              lang,
              name,
              isAsr: /auto/i.test(name),
              baseUrl: String(c.url),
              format: 'vtt',
              isDefault: idx === 0,
            };
          });
        if (found.length) mergeTracks(pageKey, found);
      } catch { /* 忽略 */ }
    }
  }

  function recordTedResponse(urlStr, body) {
    const trimmed = String(body || '').trim();
    if (!trimmed) return;
    const pageKey = `ted:${location.pathname}`;
    if (trimmed.startsWith('WEBVTT')) {
      const u = new URL(urlStr, location.href);
      const langMatch = /\/subtitles\/([^/]+)\//i.exec(u.pathname);
      const lang = langMatch ? langMatch[1] : '';
      const id = `ted:vtt:${lang || u.pathname.slice(-24)}`;
      const entry = { site: 'ted', url: u.href, lang, body: trimmed, format: 'vtt', at: Date.now() };
      captionCache.set(`url:${u.href}`, entry);
      captionCache.set(id, entry);
      trimCache(captionCache);
      mergeTracks(pageKey, [{ id, lang, name: lang || 'Subtitles', isAsr: false, baseUrl: u.href, format: 'vtt', isDefault: true }]);
      notifyWaiters(entry);
    } else if (trimmed.startsWith('{') && urlStr.includes('/talks/subtitles/')) {
      const u = new URL(urlStr, location.href);
      const langMatch = /\/lang\/([^/?]+)/i.exec(u.pathname);
      const lang = langMatch ? langMatch[1] : '';
      const id = `ted:json:${lang || 'current'}`;
      const entry = { site: 'ted', url: u.href, lang, body: trimmed, format: 'ted-json', at: Date.now() };
      captionCache.set(`url:${u.href}`, entry);
      captionCache.set(id, entry);
      trimCache(captionCache);
      notifyWaiters(entry);
    }
  }

  function tedTracks() {
    const pageKey = `ted:${location.pathname}`;
    const found = [];
    try {
      const rawNext = window.__NEXT_DATA__ || JSON.parse(document.getElementById('__NEXT_DATA__')?.textContent || 'null');
      const videoData = rawNext?.props?.pageProps?.videoData;
      const playerData = typeof videoData?.playerData === 'string'
        ? JSON.parse(videoData.playerData)
        : (videoData?.playerData || null);
      const talkId = String(playerData?.id || videoData?.id || '');
      const introDurationMs = Math.round((Number(playerData?.introDuration) || 0) * 1000);
      const languages = Array.isArray(playerData?.languages) ? playerData.languages : [];
      if (talkId && languages.length) {
        for (let i = 0; i < languages.length; i += 1) {
          const item = languages[i];
          const code = String(item.languageCode || '').trim();
          if (!code) continue;
          found.push({
            id: `ted:talk:${talkId}:${code}`,
            lang: code,
            name: String(item.endonym || item.languageName || code),
            isAsr: false,
            baseUrl: `https://www.ted.com/talks/subtitles/id/${encodeURIComponent(talkId)}/lang/${encodeURIComponent(code)}`,
            format: 'ted-json',
            introDurationMs,
            isDefault: code === 'en',
          });
        }
      }
    } catch { /* 忽略 */ }
    if (found.length) mergeTracks(pageKey, found);
    return { videoId: pageKey, tracks: trackListCache.get(pageKey) || [] };
  }

  /* --------------------------------------------------- 网络与 JSON.parse 观察 */

  /**
   * 只看字幕与字幕清单请求，不碰视频分片和图片（媒体 CDN 上的大响应整份读成文字既费内存又无用）。
   * Netflix 的字幕和视频分片同在 nflxvideo.net、网址分不开，靠 isTextResponse 按类型与大小再筛一道。
   */
  const VTT_URL = /\.vtt(\?|$)/i;
  function shouldInspectUrl(urlStr) {
    if (!urlStr) return false;
    if (site === 'youtube') return urlStr.includes('/api/timedtext');
    if (site === 'bilibili') return urlStr.includes('/x/player/') || (urlStr.includes('hdslb.com') && /subtitle/i.test(urlStr));
    if (site === 'netflix') return urlStr.includes('nflxvideo.net') || urlStr.includes('timedtext');
    if (site === 'coursera') return urlStr.includes('subtitleAssetProxy') || urlStr.includes('onDemandLectureVideos') || VTT_URL.test(urlStr);
    if (site === 'udemy') return urlStr.includes('/lectures/') || VTT_URL.test(urlStr);
    if (site === 'ted') return urlStr.includes('/talks/subtitles/') || /\/subtitles\//i.test(urlStr) || VTT_URL.test(urlStr);
    return false;
  }

  /** 字幕与清单都是不大的文字；音视频、图片或超过上限的响应不读。 */
  const MAX_INSPECT_BYTES = 4 * 1024 * 1024;
  function isTextResponse(type, length) {
    if (/^(video|audio|image)\//i.test(String(type || ''))) return false;
    const n = Number(length);
    return !(Number.isFinite(n) && n > MAX_INSPECT_BYTES);
  }

  function inspectResponse(urlStr, text) {
    if (!urlStr || !text) return;
    if (site === 'youtube') recordTimedText(urlStr, text);
    else if (site === 'bilibili') {
      if (urlStr.includes('/x/player/')) recordBiliPlayer(urlStr, text);
      else if (urlStr.includes('hdslb.com') && (urlStr.includes('subtitle') || text.includes('"body"'))) {
        try {
          const u = new URL(urlStr, location.href);
          const entry = { site: 'bilibili', url: u.href, body: String(text), format: 'bili-json', at: Date.now() };
          captionCache.set(`bili:${u.pathname}`, entry);
          captionCache.set(`url:${u.href}`, entry);
          trimCache(captionCache);
          notifyWaiters(entry);
        } catch { /* 忽略 */ }
      }
    } else if (site === 'netflix') recordNetflixSubtitleBody(urlStr, text);
    else if (site === 'coursera') recordCourseraResponse(urlStr, text);
    else if (site === 'udemy') recordUdemyResponse(urlStr, text);
    else if (site === 'ted') recordTedResponse(urlStr, text);
  }

  // Netflix 播放器通过 JSON.parse 解码含 timedtexttracks 的视频清单
  if (site === 'netflix') {
    const origParse = JSON.parse;
    JSON.parse = function aitrJsonParse(text, reviver) {
      const value = origParse.call(this, text, reviver);
      if (typeof text === 'string' && text.includes('"timedtexttracks"')) {
        recordNetflixManifest(value);
      }
      return value;
    };
  }

  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function aitrFetch(...args) {
      const req = args[0];
      const urlStr = typeof req === 'string' ? req : req instanceof URL ? req.href : req?.url || '';
      const interesting = shouldInspectUrl(urlStr);
      const promise = origFetch.apply(this, args);
      if (interesting) {
        promise.then((res) => {
          if (!res || !res.ok) return;
          if (!isTextResponse(res.headers.get('content-type'), res.headers.get('content-length'))) return;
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
    const interesting = shouldInspectUrl(urlStr);
    // 同一个 XHR 对象可能反复 open/send，监听只挂一次
    if (interesting && !this.__aitrWatched) {
      this.__aitrWatched = true;
      this.addEventListener('load', () => {
        try {
          if (!shouldInspectUrl(this.__aitrUrl || '')) return;
          if (this.status >= 200 && this.status < 300 && (this.responseType === '' || this.responseType === 'text')
            && isTextResponse(this.getResponseHeader('content-type'), this.responseText.length)) {
            inspectResponse(this.responseURL || this.__aitrUrl || '', this.responseText);
          }
        } catch { /* 忽略 */ }
      });
    }
    return origSend.apply(this, args);
  };

  /* --------------------------------------------------- 通用官方字幕拉取 */

  async function fetchGenericSiteTrack(track) {
    if (track.id && captionCache.has(track.id)) {
      const c = captionCache.get(track.id);
      return { format: c.format, body: c.body, introDurationMs: track.introDurationMs || 0 };
    }
    if (track.baseUrl && captionCache.has(`url:${track.baseUrl}`)) {
      const c = captionCache.get(`url:${track.baseUrl}`);
      return { format: c.format, body: c.body, introDurationMs: track.introDurationMs || 0 };
    }
    if (!track.baseUrl || !allowedSubtitleUrl(track.baseUrl)) throw new Error('invalid_url');

    const u = new URL(track.baseUrl, location.href);
    const sameOrigin = u.origin === location.origin;
    let res = await origFetch.call(window, u.href, sameOrigin ? { credentials: 'include' } : {});
    if (!res.ok && sameOrigin) {
      res = await origFetch.call(window, u.href);
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.text();
    if (!body || !body.trim()) throw new Error('empty_track');
    const format = detectFormat(body, track.format || '');
    const entry = { site, url: u.href, body, format, at: Date.now() };
    captionCache.set(`url:${u.href}`, entry);
    if (track.id) captionCache.set(track.id, entry);
    trimCache(captionCache);
    return { format, body, introDurationMs: track.introDurationMs || 0 };
  }

  /* --------------------------------------------------- 与隔离世界脚本通信 */

  window.addEventListener('message', async (event) => {
    if (event.source !== window) return;
    const msg = event.data;
    if (!msg || msg.source !== UI_SOURCE || !msg.id) return;
    const reply = (payload) => window.postMessage({ source: HOOK_SOURCE, id: msg.id, ...payload }, '*');
    try {
      if (msg.type === 'get-tracks') {
        let result;
        if (site === 'youtube') result = ytTracks();
        else if (site === 'bilibili') result = await biliTracks();
        else if (site === 'netflix') {
          const mid = netflixVideoId() || 'latest';
          result = { videoId: mid, tracks: trackListCache.get(`nf:${mid}`) || trackListCache.get('nf:latest') || [] };
        } else if (site === 'coursera') {
          const key = `coursera:${location.pathname}`;
          result = { videoId: key, tracks: trackListCache.get(key) || [] };
        } else if (site === 'udemy') {
          const key = `udemy:${location.pathname}`;
          result = { videoId: key, tracks: trackListCache.get(key) || [] };
        } else if (site === 'ted') {
          result = tedTracks();
        } else {
          result = { videoId: location.pathname, tracks: [] };
        }
        reply({ ok: true, site, ...result });
      } else if (msg.type === 'fetch-track') {
        const tr = msg.track || {};
        const data = site === 'youtube' ? await fetchYouTubeTrack(tr) : await fetchGenericSiteTrack(tr);
        reply({ ok: true, ...data });
      } else {
        reply({ ok: false, error: 'unknown_action' });
      }
    } catch (err) {
      reply({ ok: false, error: String(err?.message || err) });
    }
  });
})();
