/**
 * 语音朗读的请求层：把一段译文交给所选语音平台（MiniMax、ElevenLabs、Google Gemini、OpenAI），
 * 拿回一段可以直接播放的音频 Blob。与 lang.js 一样，不能使用 import / export。
 *
 * 平台定义、Key 与开关在 settings.js（TTS_PROVIDERS / resolveTts / ttsReady）。
 * 只在扩展自己的页面里调用（目前是翻译面板），直接请求平台接口，不经过我们的服务器，
 * 也不进本机译文缓存与使用记录。
 */
(() => {
  const t = (...args) => AITrI18n.t(...args);

  class SpeechError extends Error {
    constructor(message, action) {
      super(message);
      this.name = 'SpeechError';
      this.action = action || null;
    }
  }

  /** 一次最多读这么多字：OpenAI 的上限是 4096，其余平台给到 5000，避免一次花掉太多用量。 */
  const MAX_CHARS = { openai: 4096 };
  const maxChars = (id) => MAX_CHARS[id] || 5000;

  /** 译文语言 → MiniMax 的 language_boost；没有对应的交给它自动判断。 */
  const MINIMAX_LANGS = {
    'zh-Hans': 'Chinese', 'zh-Hant': 'Chinese', en: 'English', ja: 'Japanese', ko: 'Korean',
    es: 'Spanish', pt: 'Portuguese', fr: 'French', de: 'German', it: 'Italian', nl: 'Dutch',
    ru: 'Russian', uk: 'Ukrainian', pl: 'Polish', tr: 'Turkish', ar: 'Arabic', fa: 'Persian',
    hi: 'Hindi', id: 'Indonesian', vi: 'Vietnamese', th: 'Thai',
  };

  /**
   * 音色留空时按译文语言选的 MiniMax 系统音色（国际版与中国大陆版都有）。
   * 没有列出的语言用英语音色，配合 language_boost 读。
   */
  const MINIMAX_VOICES = {
    'zh-Hans': 'Chinese (Mandarin)_News_Anchor', 'zh-Hant': 'Chinese (Mandarin)_News_Anchor',
    en: 'English_Graceful_Lady', ja: 'Japanese_CalmLady', ko: 'Korean_CalmLady',
    es: 'Spanish_SereneWoman', pt: 'Portuguese_SereneWoman', fr: 'French_FemaleAnchor',
    de: 'German_SweetLady', it: 'Italian_Narrator', nl: 'Dutch_kindhearted_girl',
    ru: 'Russian_AmbitiousWoman', uk: 'Ukrainian_CalmWoman', pl: 'Polish_female_1_sample1',
    tr: 'Turkish_CalmWoman', ar: 'Arabic_CalmWoman', hi: 'hindi_female_1_v2',
    id: 'Indonesian_CalmWoman', vi: 'Vietnamese_kindhearted_girl', th: 'Thai_female_1_sample1',
  };
  const MINIMAX_FALLBACK_VOICE = 'English_Graceful_Lady';

  /**
   * 喇叭旁音色下拉里列出的 MiniMax 系统音色，按译文语言分（取自官方系统音色表，偏播音、讲述类）。
   * 名字能从 ID 看出来的只写 ID，看不出来的写成 [ID, 名字]。没有列出的语言用英语音色。
   * 英语的国际版与中国大陆版音色不同，分开列。
   */
  const MINIMAX_LIBRARY = {
    'zh-Hans': ['Chinese (Mandarin)_News_Anchor', 'Chinese (Mandarin)_Male_Announcer', 'Chinese (Mandarin)_Radio_Host',
      'Chinese (Mandarin)_Gentleman', 'Chinese (Mandarin)_Sweet_Lady', 'Chinese (Mandarin)_Wise_Women'],
    en: ['English_Graceful_Lady', 'English_expressive_narrator', 'English_CalmWoman', ['English_Trustworth_Man', 'Trustworthy Man'],
      'English_Gentle-voiced_man', ['English_Steadymentor', 'Steady Mentor'], ['English_Wiselady', 'Wise Lady']],
    'en@cn': ['English_Graceful_Lady', 'English_Trustworthy_Man', 'English_Diligent_Man'],
    ja: ['Japanese_CalmLady', 'Japanese_KindLady', 'Japanese_DependableWoman', 'Japanese_GentleButler',
      'Japanese_OptimisticYouth', 'Japanese_InnocentBoy'],
    ko: ['Korean_CalmLady', 'Korean_GentleWoman', 'Korean_CalmGentleman', 'Korean_SoothingLady',
      'Korean_WiseTeacher', 'Korean_IntellectualMan'],
    es: ['Spanish_Narrator', 'Spanish_SereneWoman', 'Spanish_CaptivatingStoryteller', ['Spanish_Wiselady', 'Wise Lady'],
      ['Spanish_Steadymentor', 'Steady Mentor'], ['Spanish_Jovialman', 'Jovial Man']],
    pt: ['Portuguese_Narrator', 'Portuguese_SereneWoman', ['Portuguese_Wiselady', 'Wise Lady'],
      ['Portuguese_Steadymentor', 'Steady Mentor'], ['Portuguese_Jovialman', 'Jovial Man'], 'Portuguese_GentleTeacher'],
    fr: ['French_FemaleAnchor', 'French_MaleNarrator', ['French_Female_News Anchor', 'Female News Anchor'],
      ['French_Male_Speech_New', 'Level-Headed Man'], 'French_CasualMan', 'French_MovieLeadFemale'],
    de: ['German_SweetLady', 'German_FriendlyMan', 'German_PlayfulMan'],
    it: ['Italian_Narrator', 'Italian_BraveHeroine', 'Italian_WanderingSorcerer', 'Italian_DiligentLeader'],
    nl: ['Dutch_kindhearted_girl', 'Dutch_bossy_leader'],
    ru: ['Russian_AmbitiousWoman', 'Russian_ReliableMan', 'Russian_BrightHeroine', 'Russian_AttractiveGuy'],
    uk: ['Ukrainian_CalmWoman', 'Ukrainian_WiseScholar'],
    pl: [['Polish_female_1_sample1', 'Calm Woman'], ['Polish_female_2_sample3', 'Casual Woman'],
      ['Polish_male_1_sample4', 'Male Narrator'], ['Polish_male_2_sample3', 'Male Anchor']],
    tr: ['Turkish_CalmWoman', ['Turkish_Trustworthyman', 'Trustworthy Man']],
    ar: ['Arabic_CalmWoman', 'Arabic_FriendlyGuy'],
    hi: [['hindi_female_1_v2', 'News Anchor'], ['hindi_female_2_v1', 'Tranquil Woman'], ['hindi_male_1_v2', 'Trustworthy Advisor']],
    id: ['Indonesian_CalmWoman', 'Indonesian_CaringMan', 'Indonesian_GentleGirl', 'Indonesian_ReservedYoungMan', 'Indonesian_SweetGirl'],
    vi: ['Vietnamese_kindhearted_girl'],
    th: [['Thai_female_1_sample1', 'Confident Woman'], ['Thai_female_2_sample2', 'Energetic Woman'],
      ['Thai_male_1_sample8', 'Serene Man'], ['Thai_male_2_sample2', 'Friendly Man']],
  };
  MINIMAX_LIBRARY['zh-Hant'] = MINIMAX_LIBRARY['zh-Hans'];

  /** ElevenLabs 的预置音色：取不到账户里的音色列表时用。 */
  const ELEVENLABS_PRESETS = [
    ['JBFqnCBsd6RMkjVDRZzb', 'George'], ['EXAVITQu4vr4xnSDxMaL', 'Sarah'], ['21m00Tcm4TlvDq8EDhwj', 'Rachel'],
    ['pNInz6obpgDQGcFmaJgB', 'Adam'], ['XrExE9yKIg1WjnnlVkGX', 'Matilda'],
  ];

  /** 「Japanese_CalmLady」→「Calm Lady」：去掉语言前缀，拆开驼峰与下划线。 */
  function prettyVoice(id) {
    const rest = String(id).includes('_') ? String(id).slice(String(id).indexOf('_') + 1) : String(id);
    return rest.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\b[a-z]/g, (ch) => ch.toUpperCase()).trim();
  }
  const entry = (item) => (Array.isArray(item) ? { id: item[0], label: item[1] } : { id: item, label: prettyVoice(item) });

  /** ElevenLabs 账户里的音色（含自己克隆、收藏的），按 Key 记在内存里，一个页面只取一次。 */
  const elevenCache = new Map();
  async function elevenVoices(provider) {
    if (!elevenCache.has(provider.apiKey)) {
      elevenCache.set(provider.apiKey, (async () => {
        const response = await fetch(`${provider.baseUrl}/v1/voices`, { headers: { 'xi-api-key': provider.apiKey } });
        if (!response.ok) throw new Error(String(response.status));
        const data = await response.json();
        const list = (data?.voices || [])
          .filter((v) => v?.voice_id)
          .map((v) => ({ id: String(v.voice_id), label: String(v.name || v.voice_id) }));
        if (!list.length) throw new Error('empty');
        return list;
      })().catch((err) => {
        elevenCache.delete(provider.apiKey); // 失败的不记，下次再试
        throw err;
      }));
    }
    return elevenCache.get(provider.apiKey);
  }

  /**
   * 喇叭旁音色下拉的候选：{ id, label } 列表。MiniMax 按译文语言列系统音色；
   * ElevenLabs 取账户里的音色（取不到用预置音色）；Gemini、OpenAI 的音色不分语言，全部列出。
   */
  async function voiceOptions(settings, languageId) {
    const provider = AITrSettings.resolveTts(settings);
    const def = AITrSettings.TTS_PROVIDERS[provider.id];
    if (provider.id === 'minimax') {
      const cn = settings?.tts?.minimax?.region === 'cn';
      const list = (cn && MINIMAX_LIBRARY[`${languageId}@cn`]) || MINIMAX_LIBRARY[languageId]
        || (cn ? MINIMAX_LIBRARY['en@cn'] : MINIMAX_LIBRARY.en);
      return list.map(entry);
    }
    if (provider.id === 'elevenlabs') {
      if (provider.apiKey) {
        try {
          return await elevenVoices(provider);
        } catch {
          // 没有读取音色的权限或网络不通：退回预置音色
        }
      }
      return ELEVENLABS_PRESETS.map(entry);
    }
    return def.voices.map((id) => ({ id, label: id }));
  }

  /** 音色的显示名：在候选里找得到就用候选的名字，否则用 ID。 */
  const voiceLabel = (id, options = []) => options.find((o) => o.id === id)?.label || (id.includes('_') ? prettyVoice(id) : id);

  /** 语言 id → ISO 639-1（ElevenLabs 的 language_code）。 */
  const isoCode = (languageId) => String(languageId || '').split('-')[0].toLowerCase();

  /** 某次朗读实际用的音色（MiniMax 留空时随语言变）。 */
  function voiceFor(provider, languageId) {
    if (provider.voice) return provider.voice;
    if (provider.id === 'minimax') return MINIMAX_VOICES[languageId] || MINIMAX_FALLBACK_VOICE;
    return '';
  }

  function failureFor(status, detail, provider) {
    const tail = detail ? `（${detail}）` : '';
    switch (status) {
      case 401:
      case 403:
        return new SpeechError(t("$1 的 API Key 无效或没有权限$2", [provider.label, tail]), 'open-options');
      case 402:
        return new SpeechError(t("$1 账户余额不足$2", [provider.label, tail]), 'open-options');
      case 404:
        return new SpeechError(t("找不到语音模型或音色，请检查设置$1", [tail]), 'open-options');
      case 429:
        return new SpeechError(t("请求太频繁或额度已用尽，稍后再试$1", [tail]));
      default:
        if (status >= 500) return new SpeechError(t("$1 服务端错误（$2）$3", [provider.label, status, tail]));
        return new SpeechError(t("语音合成失败（$1）$2", [status, tail]), status === 400 || status === 422 ? 'open-options' : null);
    }
  }

  /** 各平台错误体的说明文字：OpenAI / Gemini 的 error.message，ElevenLabs 的 detail。 */
  async function readDetail(response) {
    let text = '';
    try {
      text = await response.text();
      const data = JSON.parse(text);
      const detail = data?.detail;
      return String(
        data?.error?.message || (typeof detail === 'string' ? detail : detail?.message) || data?.message || ''
      ).slice(0, 300);
    } catch {
      return text.slice(0, 300);
    }
  }

  async function post(url, { headers, body, signal, provider }) {
    let response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
        signal,
      });
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      throw new SpeechError(t("连不上 $1：$2", [provider.label, err?.message || err]));
    }
    if (!response.ok) throw failureFor(response.status, await readDetail(response), provider);
    return response;
  }

  function hexToBytes(hex) {
    const clean = String(hex || '').replace(/[^0-9a-f]/gi, '');
    const bytes = new Uint8Array(clean.length >> 1);
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(clean.substr(i * 2, 2), 16);
    return bytes;
  }

  function base64ToBytes(b64) {
    const bin = atob(String(b64 || ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  /** 给 16 位单声道 PCM 加上 WAV 文件头，浏览器才能直接播放。 */
  function pcmToWav(pcm, sampleRate = 24000) {
    const header = new DataView(new ArrayBuffer(44));
    const text = (offset, value) => [...value].forEach((ch, i) => header.setUint8(offset + i, ch.charCodeAt(0)));
    text(0, 'RIFF'); header.setUint32(4, 36 + pcm.length, true); text(8, 'WAVE');
    text(12, 'fmt '); header.setUint32(16, 16, true); header.setUint16(20, 1, true); header.setUint16(22, 1, true);
    header.setUint32(24, sampleRate, true); header.setUint32(28, sampleRate * 2, true);
    header.setUint16(32, 2, true); header.setUint16(34, 16, true);
    text(36, 'data'); header.setUint32(40, pcm.length, true);
    return new Blob([header.buffer, pcm], { type: 'audio/wav' });
  }

  const isRiff = (bytes) => bytes.length > 12 && String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF';

  /* -------------------------------------------------------------- 各平台 */

  /** MiniMax T2A v2：HTTP 200 也可能是业务错误，看 base_resp；音频是十六进制字符串。 */
  async function minimax({ provider, text, languageId, signal }) {
    const response = await post(`${provider.baseUrl}/v1/t2a_v2`, {
      provider, signal,
      headers: { Authorization: `Bearer ${provider.apiKey}` },
      body: {
        model: provider.model,
        text,
        stream: false,
        output_format: 'hex',
        language_boost: MINIMAX_LANGS[languageId] || 'auto',
        voice_setting: { voice_id: voiceFor(provider, languageId), speed: 1, vol: 1, pitch: 0 },
        audio_setting: { sample_rate: 32000, bitrate: 128000, format: 'mp3', channel: 1 },
      },
    });
    const data = await response.json().catch(() => null);
    const code = data?.base_resp?.status_code;
    if (code) {
      const detail = data.base_resp.status_msg || '';
      if (code === 1004) throw failureFor(401, detail, provider);
      if (code === 1008) throw failureFor(402, detail, provider);
      if (code === 1002 || code === 1039) throw failureFor(429, detail, provider);
      throw new SpeechError(t("语音合成失败（$1）$2", [code, detail ? `（${detail}）` : '']), code === 2013 ? 'open-options' : null);
    }
    const bytes = hexToBytes(data?.data?.audio);
    if (!bytes.length) throw new SpeechError(t("$1 没有返回音频", [provider.label]));
    return new Blob([bytes], { type: 'audio/mpeg' });
  }

  /** ElevenLabs：直接返回 mp3 字节。multilingual_v2 不接受 language_code。 */
  async function elevenlabs({ provider, text, languageId, signal }) {
    const body = { text, model_id: provider.model };
    if (languageId && !/multilingual_v2/.test(provider.model)) body.language_code = isoCode(languageId);
    const url = `${provider.baseUrl}/v1/text-to-speech/${encodeURIComponent(voiceFor(provider, languageId))}?output_format=mp3_44100_128`;
    const response = await post(url, {
      provider, signal, body,
      headers: { 'xi-api-key': provider.apiKey, Accept: 'audio/mpeg' },
    });
    const blob = await response.blob();
    if (!blob.size) throw new SpeechError(t("$1 没有返回音频", [provider.label]));
    return new Blob([blob], { type: 'audio/mpeg' });
  }

  /**
   * Google Gemini TTS（generateContent，只要音频）。语言由模型自己判断。
   * 新模型默认返回带 WAV 头的音频，老模型返回裸 PCM（audio/L16;rate=24000），两种都接。
   * 音色写法新旧文档不一样：先用 prebuiltVoiceConfig.voiceName，参数被拒再换 voiceConfig.voice。
   */
  async function gemini({ provider, text, signal }) {
    const url = `${provider.baseUrl}/v1beta/models/${encodeURIComponent(provider.model)}:generateContent`;
    const body = (voiceConfig) => ({
      contents: [{ role: 'user', parts: [{ text }] }],
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig } },
    });
    const headers = { 'x-goog-api-key': provider.apiKey };
    let response;
    try {
      response = await post(url, { provider, signal, headers, body: body({ prebuiltVoiceConfig: { voiceName: provider.voice } }) });
    } catch (err) {
      if (!/prebuilt|voice_?config|Unknown name/i.test(err?.message || '')) throw err;
      response = await post(url, { provider, signal, headers, body: body({ voice: provider.voice }) });
    }
    const data = await response.json().catch(() => null);
    const part = data?.candidates?.[0]?.content?.parts?.find((p) => p?.inlineData?.data);
    if (!part) throw new SpeechError(t("$1 没有返回音频", [provider.label]));
    const { mimeType = '', data: b64 } = part.inlineData;
    const bytes = base64ToBytes(b64);
    if (isRiff(bytes) || /wav/i.test(mimeType)) return new Blob([bytes], { type: 'audio/wav' });
    if (/mpeg|mp3/i.test(mimeType)) return new Blob([bytes], { type: 'audio/mpeg' });
    const rate = Number(/rate=(\d+)/i.exec(mimeType)?.[1]) || 24000;
    return pcmToWav(bytes, rate);
  }

  /** OpenAI /audio/speech：直接返回 mp3 字节。 */
  async function openai({ provider, text, signal }) {
    const response = await post(`${provider.baseUrl}/audio/speech`, {
      provider, signal,
      headers: { Authorization: `Bearer ${provider.apiKey}` },
      body: { model: provider.model, input: text, voice: provider.voice, response_format: 'mp3' },
    });
    const blob = await response.blob();
    if (!blob.size) throw new SpeechError(t("$1 没有返回音频", [provider.label]));
    return new Blob([blob], { type: 'audio/mpeg' });
  }

  const ENGINES = { minimax, elevenlabs, gemini, openai };

  /**
   * 把文字合成为语音。languageId 是译文的语言（翻译面板的目标语言），
   * 用来给 MiniMax 选音色和语言、给 ElevenLabs 指定语言。
   * 返回 { blob, key }：key 标识「同一段文字、同一平台模型音色」，调用方可据此复用上一次的音频。
   */
  async function synthesize({ settings, text, languageId, signal }) {
    const provider = AITrSettings.resolveTts(settings, languageId);
    if (!provider.apiKey) throw new SpeechError(t("还没有填写 $1 的 API Key", [provider.label]), 'open-options');
    const input = String(text || '').trim().slice(0, maxChars(provider.id));
    if (!input) throw new SpeechError(t("没有可以朗读的文字"));
    const blob = await ENGINES[provider.id]({ provider, text: input, languageId, signal });
    return { blob, key: cacheKey(settings, input, languageId) };
  }

  /** 同一段文字、同一平台模型音色 → 同一个 key；不含 Key 本身。 */
  function cacheKey(settings, text, languageId) {
    const provider = AITrSettings.resolveTts(settings, languageId);
    const input = String(text || '').trim().slice(0, maxChars(provider.id));
    return JSON.stringify([provider.id, provider.baseUrl, provider.model, voiceFor(provider, languageId), languageId || '', input]);
  }

  globalThis.AITrTts = {
    SpeechError, synthesize, cacheKey, maxChars, voiceFor, pcmToWav, voiceOptions, voiceLabel, prettyVoice,
    MINIMAX_VOICES, MINIMAX_LIBRARY,
  };
})();
