/**
 * 在线流媒体现成字幕轨（YouTube / Bilibili / HTML5 <track> / WebVTT / SRT）的纯逻辑工具：
 * 字幕解析、碎词断句合并、选轨策略、按播放进度优先的分批预翻译调度，以及时间轴二分查找。
 *
 * 不碰 DOM、网络与扩展 API，便于在 Node 里直接做单元测试；与 lang.js / transcript.js 一样不能使用 import / export。
 * 所有字幕条统一格式：{ index, start, end, text }，时间为视频毫秒整数。
 */
(() => {
  if (globalThis.AITrStreamSubtitles) return;

  const UNSPACED = /^(zh|ja|th|lo|km|my|bo)\b/i;
  const SENTENCE_END = /[.!?。！？…]["'”’）)\]]*$/;
  const DEFAULT_BATCH_CUES = 20;
  const DEFAULT_BATCH_CHARS = 1800;

  /** 解码字幕里常见的 HTML 实体（含数字实体）。 */
  function decodeEntities(raw) {
    return String(raw || '')
      .replace(/&#(\d+);/g, (_, n) => {
        const code = Number(n);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
      })
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
        const code = parseInt(hex, 16);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
      })
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&nbsp;/g, ' ');
  }

  /** 清理一条字幕里的标记、零宽字符与多余空白（保留句内单个空格）。 */
  function cleanText(raw) {
    return decodeEntities(String(raw || ''))
      .replace(/<[^>]+>/g, '')
      .replace(/[\u200b-\u200d\ufeff]/g, '')
      .replace(/\r?\n+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /** 判断语言是否为中文/日文等词间不加空格的文字。 */
  const isUnspaced = (lang) => UNSPACED.test(String(lang || ''));

  /** 规范化语言前缀，用来比对字幕轨语言与用户目标语言是否相同。 */
  function normalizeLang(code) {
    const raw = String(code || '').trim().toLowerCase().replace(/_/g, '-');
    if (!raw) return '';
    if (raw === 'zh-cn' || raw === 'zh-sg' || raw === 'zh-hans' || raw.startsWith('zh-hans-') || raw === 'ai-zh') return 'zh-hans';
    if (raw === 'zh-tw' || raw === 'zh-hk' || raw === 'zh-mo' || raw === 'zh-hant' || raw.startsWith('zh-hant-')) return 'zh-hant';
    if (raw.startsWith('ai-')) return normalizeLang(raw.slice(3));
    return raw.split('-')[0];
  }

  /** 识别当前网页所属流媒体站点类型：youtube / bilibili / netflix / coursera / udemy / ted / generic。 */
  function siteOf(url) {
    let parsed;
    try {
      parsed = new URL(String(url || ''));
    } catch {
      return '';
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    const host = parsed.hostname.toLowerCase();
    if (host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtube-nocookie.com' || host.endsWith('.youtube-nocookie.com')) {
      return 'youtube';
    }
    if (host === 'bilibili.com' || host.endsWith('.bilibili.com')) return 'bilibili';
    if (host === 'netflix.com' || host.endsWith('.netflix.com')) return 'netflix';
    if (host === 'coursera.org' || host.endsWith('.coursera.org')) return 'coursera';
    if (host === 'udemy.com' || host.endsWith('.udemy.com')) return 'udemy';
    if (host === 'ted.com' || host.endsWith('.ted.com')) return 'ted';
    return 'generic';
  }

  /** 从 YouTube 网址提取视频 ID（watch?v= / shorts/ / embed/ / live/）。 */
  function youtubeVideoId(url) {
    let parsed;
    try {
      parsed = new URL(String(url || ''));
    } catch {
      return '';
    }
    const v = parsed.searchParams.get('v');
    if (v && /^[\w-]{6,20}$/.test(v)) return v;
    const m = /^\/(?:shorts|embed|live)\/([\w-]{6,20})/.exec(parsed.pathname);
    return m ? m[1] : '';
  }

  /**
   * 规范化原始字幕条数组：过滤空条、按开始时间排序、补齐结束时间并消除微小重叠。
   * @param {Array<{start:number,end:number,text:string}>} list
   */
  function normalizeCues(list) {
    const valid = [];
    for (const item of list || []) {
      const text = cleanText(item?.text);
      const start = Math.max(0, Math.round(Number(item?.start) || 0));
      let end = Math.round(Number(item?.end) || 0);
      if (!text) continue;
      if (!Number.isFinite(end) || end <= start) end = start + 2500;
      valid.push({ start, end, text });
    }
    valid.sort((a, b) => a.start - b.start || a.end - b.end);

    // 合并起止几乎完全相同的重复条，裁剪前一条伸进下一条的尾部（留出干净切换边界）
    const out = [];
    for (const cue of valid) {
      const prev = out[out.length - 1];
      if (prev && Math.abs(prev.start - cue.start) < 80 && prev.text === cue.text) {
        prev.end = Math.max(prev.end, cue.end);
        continue;
      }
      if (prev && prev.end > cue.start) {
        // 两条几乎同时开始的并列字幕合进一条（常见于双人对话或画面标注）
        if (cue.start - prev.start < 250 && prev.text.length + cue.text.length < 140) {
          prev.text = `${prev.text} ${cue.text}`;
          prev.end = Math.max(prev.end, cue.end);
          continue;
        }
        prev.end = Math.max(prev.start + 120, cue.start);
      }
      out.push({ start: cue.start, end: Math.max(cue.end, cue.start + 120), text: cue.text });
    }
    return out.map((cue, index) => ({ index, ...cue }));
  }

  /**
   * 合并碎片化的自动生成字幕（如 YouTube ASR 每次只给两三个词或半句话）：
   * 遇到句末标点、停顿超过 gapMs、时长超过 maxMs 或字数超过上限时断句。
   */
  function mergeFragments(cues, { lang = '', gapMs = 800, maxMs = 6800, maxChars } = {}) {
    if (!cues.length) return [];
    const unspaced = isUnspaced(lang);
    const charLimit = maxChars || (unspaced ? 34 : 96);
    const out = [];
    let cur = null;

    const flush = () => {
      if (cur && cur.text) out.push(cur);
      cur = null;
    };

    for (const cue of cues) {
      if (!cur) {
        cur = { start: cue.start, end: cue.end, text: cue.text };
        if (SENTENCE_END.test(cur.text)) flush();
        continue;
      }
      const gap = cue.start - cur.end;
      const joined = unspaced ? `${cur.text}${cue.text}` : `${cur.text} ${cue.text}`;
      const span = Math.max(cur.end, cue.end) - cur.start;
      const shouldBreak = gap >= gapMs || span > maxMs || joined.length > charLimit;
      if (shouldBreak) {
        flush();
        cur = { start: cue.start, end: cue.end, text: cue.text };
      } else {
        cur.text = joined;
        cur.end = Math.max(cur.end, cue.end);
      }
      if (SENTENCE_END.test(cur.text)) flush();
    }
    flush();
    return normalizeCues(out);
  }

  /** 判断一组字幕是否高度碎片化（例如 YouTube 自动生成字幕 ASR），决定是否启用智能合句。 */
  function looksFragmented(cues, lang) {
    if (cues.length < 6) return false;
    const unspaced = isUnspaced(lang);
    let shortCount = 0;
    let punctuated = 0;
    for (const cue of cues) {
      if (cue.text.length <= (unspaced ? 14 : 36)) shortCount += 1;
      if (SENTENCE_END.test(cue.text)) punctuated += 1;
    }
    // 大多数条都很短、且没有完整句末标点时，合句能显著提升上下文翻译质量
    return shortCount / cues.length >= 0.55 && punctuated / cues.length < 0.45;
  }

  /**
   * 解析 YouTube timedtext?fmt=json3 返回的数据。
   * 支持人工字幕与自动生成（ASR）带 tOffsetMs 的逐词事件。
   */
  function parseYouTubeJson3(data, { lang = '', isAsr = false } = {}) {
    const parsed = typeof data === 'string' ? JSON.parse(data) : data;
    const events = Array.isArray(parsed?.events) ? parsed.events : [];
    const raw = [];
    for (let i = 0; i < events.length; i += 1) {
      const ev = events[i];
      if (!Array.isArray(ev?.segs) || !ev.segs.length) continue;
      const baseStart = Number(ev.tStartMs);
      if (!Number.isFinite(baseStart)) continue;
      const text = cleanText(ev.segs.map((s) => String(s?.utf8 || '')).join(''));
      if (!text) continue;
      const dur = Number(ev.dDurationMs);
      // 某些滚动字幕事件没有 dDurationMs，推到下一条有效事件或默认 3 秒
      let end = Number.isFinite(dur) && dur > 0 ? baseStart + dur : 0;
      if (!end) {
        for (let j = i + 1; j < events.length; j += 1) {
          if (Array.isArray(events[j]?.segs) && Number.isFinite(Number(events[j]?.tStartMs))) {
            end = Number(events[j].tStartMs);
            break;
          }
        }
        if (!end || end <= baseStart) end = baseStart + 3000;
      }
      raw.push({ start: baseStart, end, text });
    }
    const normalized = normalizeCues(raw);
    if (isAsr || looksFragmented(normalized, lang)) {
      return mergeFragments(normalized, { lang });
    }
    return normalized;
  }

  /** 兜底解析 YouTube timedtext XML（<text start="1.2" dur="2.3"> 或 srv3 <p t="1200" d="2300">）。 */
  function parseYouTubeXml(xml, { lang = '', isAsr = false } = {}) {
    const source = String(xml || '');
    const raw = [];
    // srv3 格式：<p t="1200" d="2300"><s>...</s></p>
    const pRe = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
    let m;
    while ((m = pRe.exec(source))) {
      const attrs = m[1];
      const t = /\bt="(\d+(?:\.\d+)?)"/.exec(attrs);
      const d = /\bd="(\d+(?:\.\d+)?)"/.exec(attrs);
      if (!t) continue;
      const start = Number(t[1]);
      const dur = d ? Number(d[1]) : 2800;
      const text = cleanText(m[2]);
      if (text) raw.push({ start, end: start + Math.max(120, dur), text });
    }
    if (!raw.length) {
      // 标准 timedtext XML：<text start="1.2" dur="2.3">...</text>
      const textRe = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
      while ((m = textRe.exec(source))) {
        const attrs = m[1];
        const s = /\bstart="(\d+(?:\.\d+)?)"/.exec(attrs);
        const d = /\bdur="(\d+(?:\.\d+)?)"/.exec(attrs);
        if (!s) continue;
        const start = Math.round(Number(s[1]) * 1000);
        const dur = d ? Math.round(Number(d[1]) * 1000) : 2800;
        const text = cleanText(m[2]);
        if (text) raw.push({ start, end: start + Math.max(120, dur), text });
      }
    }
    const normalized = normalizeCues(raw);
    if (isAsr || looksFragmented(normalized, lang)) {
      return mergeFragments(normalized, { lang });
    }
    return normalized;
  }

  /** 解析 Bilibili 字幕 JSON（{ body: [{ from, to, content }] }）。 */
  function parseBilibiliJson(data, { lang = '' } = {}) {
    const parsed = typeof data === 'string' ? JSON.parse(data) : data;
    const body = Array.isArray(parsed?.body) ? parsed.body : [];
    const raw = body.map((item) => ({
      start: Math.round((Number(item?.from) || 0) * 1000),
      end: Math.round((Number(item?.to) || 0) * 1000),
      text: item?.content || '',
    }));
    const normalized = normalizeCues(raw);
    if (looksFragmented(normalized, lang)) return mergeFragments(normalized, { lang });
    return normalized;
  }

  /**
   * 解析 Netflix 等平台使用的 TTML / DFXP 时间表达式 → 毫秒。
   * 支持：12345678t（按 tickRate 换算）、12.34s、500ms、1.5m、0.5h、HH:MM:SS.mmm、HH:MM:SS:ff（按 frameRate 换算）。
   */
  function parseTtmlTime(str, { tickRate = 10000000, frameRate = 24 } = {}) {
    const s = String(str || '').trim();
    if (!s) return NaN;
    const unit = /^(\d+(?:\.\d+)?)(h|m|s|ms|f|t)$/i.exec(s);
    if (unit) {
      const val = Number(unit[1]);
      const u = unit[2].toLowerCase();
      if (u === 't') return Math.round((val / (tickRate || 10000000)) * 1000);
      if (u === 'ms') return Math.round(val);
      if (u === 's') return Math.round(val * 1000);
      if (u === 'm') return Math.round(val * 60000);
      if (u === 'h') return Math.round(val * 3600000);
      if (u === 'f') return Math.round((val / (frameRate || 24)) * 1000);
    }
    const frames = /^(\d+):(\d{1,2}):(\d{2}):(\d{1,3})$/.exec(s);
    if (frames) {
      const base = ((Number(frames[1]) * 60 + Number(frames[2])) * 60 + Number(frames[3])) * 1000;
      return base + Math.round((Number(frames[4]) / (frameRate || 24)) * 1000);
    }
    return parseTimestamp(s);
  }

  /** 解析 Netflix 等平台的 TTML / DFXP XML 字幕。 */
  function parseTtml(xml, { lang = '' } = {}) {
    const source = String(xml || '');
    const tickMatch = /\bttp:tickRate="(\d+)"/i.exec(source) || /\btickRate="(\d+)"/i.exec(source);
    const frameMatch = /\bttp:frameRate="(\d+(?:\.\d+)?)"/i.exec(source) || /\bframeRate="(\d+(?:\.\d+)?)"/i.exec(source);
    const tickRate = tickMatch ? Number(tickMatch[1]) : 10000000;
    const frameRate = frameMatch ? Number(frameMatch[1]) : 24;
    const raw = [];
    const pRe = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
    let m;
    while ((m = pRe.exec(source))) {
      const attrs = m[1];
      const bMatch = /\bbegin="([^"]+)"/i.exec(attrs);
      if (!bMatch) continue;
      const eMatch = /\bend="([^"]+)"/i.exec(attrs);
      const dMatch = /\bdur="([^"]+)"/i.exec(attrs);
      const start = parseTtmlTime(bMatch[1], { tickRate, frameRate });
      if (!Number.isFinite(start)) continue;
      let end = eMatch ? parseTtmlTime(eMatch[1], { tickRate, frameRate }) : NaN;
      if (!Number.isFinite(end) && dMatch) {
        const dur = parseTtmlTime(dMatch[1], { tickRate, frameRate });
        if (Number.isFinite(dur)) end = start + dur;
      }
      if (!Number.isFinite(end) || end <= start) end = start + 2800;
      const body = m[2].replace(/<br\s*\/?>/gi, ' ');
      const text = cleanText(body);
      if (text) raw.push({ start, end, text });
    }
    const normalized = normalizeCues(raw);
    if (looksFragmented(normalized, lang)) return mergeFragments(normalized, { lang });
    return normalized;
  }

  /** 解析 TED 字幕 JSON（{ captions: [{ duration, content, startTime }] }，单位毫秒）。 */
  function parseTedJson(data, { lang = '', introDurationMs = 0 } = {}) {
    const parsed = typeof data === 'string' ? JSON.parse(data) : data;
    const list = Array.isArray(parsed?.captions) ? parsed.captions : [];
    const offset = Math.max(0, Math.round(Number(introDurationMs) || 0));
    const raw = list.map((item) => {
      const start = Math.round(Number(item?.startTime) || 0) + offset;
      const dur = Math.round(Number(item?.duration) || 2500);
      return { start, end: start + Math.max(120, dur), text: item?.content || '' };
    });
    const normalized = normalizeCues(raw);
    if (looksFragmented(normalized, lang)) return mergeFragments(normalized, { lang });
    return normalized;
  }

  /** 统一入口：根据 format 或文本内容自动选择合适的字幕解析器。 */
  function parseAuto(body, { format = '', lang = '', isAsr = false, introDurationMs = 0 } = {}) {
    const text = String(body || '').trim();
    if (!text) return [];
    if (format === 'bili-json') return parseBilibiliJson(text, { lang });
    if (format === 'ted-json') return parseTedJson(text, { lang, introDurationMs });
    if (format === 'ttml') return parseTtml(text, { lang });
    if (format === 'vtt' || format === 'srt') return parseVttOrSrt(text, { lang });
    if (format === 'xml') {
      if (/\bbegin="/i.test(text) && /<tt\b/i.test(text)) return parseTtml(text, { lang });
      return parseYouTubeXml(text, { lang, isAsr });
    }
    if (format === 'json3') return parseYouTubeJson3(text, { lang, isAsr });
    // 自动探测
    if (text.startsWith('{')) {
      const obj = JSON.parse(text);
      if (Array.isArray(obj?.events)) return parseYouTubeJson3(obj, { lang, isAsr });
      if (Array.isArray(obj?.body)) return parseBilibiliJson(obj, { lang });
      if (Array.isArray(obj?.captions)) return parseTedJson(obj, { lang, introDurationMs });
      return [];
    }
    if (text.startsWith('<')) {
      if (/<tt\b/i.test(text) || /\bbegin="/i.test(text)) return parseTtml(text, { lang });
      return parseYouTubeXml(text, { lang, isAsr });
    }
    return parseVttOrSrt(text, { lang });
  }

  /** 解析时间戳字符串：HH:MM:SS.mmm / MM:SS.mmm / HH:MM:SS,mmm → 毫秒。 */
  function parseTimestamp(str) {
    const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/.exec(String(str || '').trim());
    if (!m) return NaN;
    const h = m[1] ? Number(m[1]) : 0;
    const min = Number(m[2]);
    const sec = Number(m[3]);
    const ms = m[4] ? Number(m[4].padEnd(3, '0')) : 0;
    return ((h * 60 + min) * 60 + sec) * 1000 + ms;
  }

  /** 解析 WebVTT 与 SRT 文本字幕。 */
  function parseVttOrSrt(text, { lang = '' } = {}) {
    const blocks = String(text || '').replace(/^\ufeff/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split(/\n{2,}/);
    const raw = [];
    for (const block of blocks) {
      const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
      if (!lines.length) continue;
      if (/^(WEBVTT|NOTE|STYLE|REGION)\b/i.test(lines[0])) continue;
      const timeIdx = lines.findIndex((line) => line.includes('-->'));
      if (timeIdx < 0) continue;
      const parts = lines[timeIdx].split('-->');
      if (parts.length < 2) continue;
      const start = parseTimestamp(parts[0].trim());
      const end = parseTimestamp(parts[1].trim().split(/\s+/)[0]);
      if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
      const body = lines.slice(timeIdx + 1).join(' ');
      if (body) raw.push({ start, end, text: body });
    }
    const normalized = normalizeCues(raw);
    if (looksFragmented(normalized, lang)) return mergeFragments(normalized, { lang });
    return normalized;
  }

  /** 把浏览器原生 HTML5 TextTrackCueList 转成统一字幕条。 */
  function fromTextTrackCues(cueList, { lang = '' } = {}) {
    const raw = [];
    for (const cue of cueList || []) {
      const text = cue?.text;
      if (!text) continue;
      raw.push({
        start: Math.round((Number(cue.startTime) || 0) * 1000),
        end: Math.round((Number(cue.endTime) || 0) * 1000),
        text,
      });
    }
    const normalized = normalizeCues(raw);
    if (looksFragmented(normalized, lang)) return mergeFragments(normalized, { lang });
    return normalized;
  }

  /**
   * 按推荐顺序排列字幕轨（pickTrack 取第一项；首选轨为空时可顺位回退下一条）：
   * 1. 优先非目标语言的字幕轨（避免把中文字幕再翻成中文）；
   * 2. 同类轨道中，普通人工字幕优先于自动生成（ASR / AI）与电视台闭路占位轨（CC1 / DTVCC）；
   * 3. 全都是目标语言时保留原顺序回退。
   */
  function rankTracks(tracks, targetLang) {
    if (!Array.isArray(tracks) || !tracks.length) return [];
    const target = normalizeLang(targetLang);
    const score = (track) => {
      const lang = normalizeLang(track.lang);
      const sameTarget = Boolean(target && lang && (lang === target || (lang.startsWith('zh') && target.startsWith('zh') && lang === target)));
      const isAsr = track.isAsr === true || track.kind === 'asr';
      const isClosedCaptionStub = /\b(DTVCC\d*|CC\d)\b/i.test(String(track.name || ''));
      let s = 0;
      if (!sameTarget) s += 100;
      if (!isAsr && !isClosedCaptionStub) s += 20;
      else if (isAsr) s += 10;
      if (track.isDefault) s += 5;
      return s;
    };
    return [...tracks].sort((a, b) => score(b) - score(a));
  }

  function pickTrack(tracks, targetLang) {
    return rankTracks(tracks, targetLang)[0] || null;
  }

  /**
   * 将字幕条按句数和字符上限切分为多个连续批次，供并发预翻译调度。
   * 返回 [{ id, from, to, start, end, state: 'idle' }]（[from, to) 左闭右开）。
   */
  function createBatches(cues, { maxCues = DEFAULT_BATCH_CUES, maxChars = DEFAULT_BATCH_CHARS } = {}) {
    if (!Array.isArray(cues) || !cues.length) return [];
    const batches = [];
    let from = 0;
    let chars = 0;
    for (let i = 0; i < cues.length; i += 1) {
      const len = String(cues[i].text || '').length;
      const count = i - from;
      if (count > 0 && (count >= maxCues || chars + len > maxChars)) {
        batches.push({
          id: batches.length,
          from,
          to: i,
          start: cues[from].start,
          end: cues[i - 1].end,
          state: 'idle',
        });
        from = i;
        chars = 0;
      }
      chars += len;
    }
    if (from < cues.length) {
      batches.push({
        id: batches.length,
        from,
        to: cues.length,
        start: cues[from].start,
        end: cues[cues.length - 1].end,
        state: 'idle',
      });
    }
    return batches;
  }

  /**
   * 按视频当前播放时刻挑出下一个最应该翻译的待处理批次（state === 'idle'）：
   * 1. 包含 currentTimeMs 的批次最高优先；
   * 2. 其次是紧跟在 currentTimeMs 之后的最近批次（始终领先播放进度预翻）；
   * 3. 未来都翻完（或已在翻译）后，再回头补 currentTimeMs 之前最近的批次。
   *
   * 为省用量（点数 / 自带 Key）只翻播放位置附近：开始时间超出 aheadMs 的未来批次、
   * 结束时间早于 behindMs 的过去批次都不挑；播放往前走、拖动进度条时再由调用方重新调度。
   */
  const AHEAD_MS = 3 * 60 * 1000;
  const BEHIND_MS = 30 * 1000;
  function nextBatch(batches, currentTimeMs = 0, { aheadMs = AHEAD_MS, behindMs = BEHIND_MS } = {}) {
    const t = Math.max(0, Number(currentTimeMs) || 0);
    let currentHit = null;
    let bestAhead = null;
    let bestBehind = null;
    for (const batch of batches || []) {
      if (batch.state !== 'idle') continue;
      if (batch.start <= t && t <= batch.end) {
        currentHit = batch;
        break;
      }
      if (batch.start > t) {
        if (batch.start - t > aheadMs) continue;
        if (!bestAhead || batch.start < bestAhead.start) bestAhead = batch;
      } else if (t - batch.end > behindMs) {
        continue;
      } else if (!bestBehind || batch.end > bestBehind.end) {
        bestBehind = batch;
      }
    }
    return currentHit || bestAhead || bestBehind || null;
  }

  /**
   * 二分查找当前播放时间（毫秒）对应的字幕条。
   * 找不到精确命中时返回 null。
   */
  function findCueAt(cues, timeMs) {
    if (!Array.isArray(cues) || !cues.length) return null;
    const t = Number(timeMs);
    if (!Number.isFinite(t) || t < 0) return null;
    let lo = 0;
    let hi = cues.length - 1;
    let candidate = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (cues[mid].start <= t) {
        candidate = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (candidate >= 0 && t < cues[candidate].end) return cues[candidate];
    return null;
  }

  globalThis.AITrStreamSubtitles = {
    decodeEntities,
    cleanText,
    normalizeLang,
    siteOf,
    youtubeVideoId,
    normalizeCues,
    mergeFragments,
    parseYouTubeJson3,
    parseYouTubeXml,
    parseBilibiliJson,
    parseTtmlTime,
    parseTtml,
    parseTedJson,
    parseAuto,
    parseTimestamp,
    parseVttOrSrt,
    fromTextTrackCues,
    rankTracks,
    pickTrack,
    createBatches,
    nextBatch,
    findCueAt,
  };
})();
