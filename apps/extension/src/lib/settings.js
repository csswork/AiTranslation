/**
 * 平台定义 + 配置读写。与 lang.js 一样，不能使用 import / export。
 */
(() => {
  const t = (...args) => AITrI18n.t(...args);
  /** 标记稍后用 t() 翻译的文案，供提取脚本识别；运行时原样返回中文。 */
  const k = (key) => key;
  /**
   * 平台分两种形态：
   *   llm —— OpenAI 兼容的对话接口。能流式、能识图、能用提示词控制译文风格。
   *   mt  —— 传统机器翻译接口。文本进文本出，上面这些都没有。
   *   hosted —— 托管翻译：登录账户后用点数，由我们的服务完成翻译，不需要 API Key。
   *            支持文字和图片；模型及 Key 由服务端管理。
   *   local —— 本机翻译：浏览器内置的 Translator API（见 local.js），免费、文字不出本机。
   *            只能文本进文本出，语言包要先下载；浏览器不支持时不出现在平台列表里。
   * 请求形态完全不同，不少功能要按形态决定可用与否。
   */
  const PROVIDERS = {
    hosted: {
      id: 'hosted',
      label: k("点数翻译"),
      kind: 'hosted',
      hint: k("免费试用，或订阅后无限使用，不需要 API Key"),
      defaultBaseUrl: '',
      defaultModel: '',
      models: [],
      keyUrl: '',
      keyPrefix: '',
    },
    local: {
      id: 'local',
      label: k("本机翻译"),
      kind: 'local',
      hint: k("免费，文字不离开本机；只能翻译文字"),
      defaultBaseUrl: '',
      defaultModel: '',
      models: [],
      keyUrl: '',
      keyPrefix: '',
    },
    openai: {
      id: 'openai',
      label: 'ChatGPT',
      kind: 'llm',
      hint: k("OpenAI 官方接口"),
      defaultBaseUrl: 'https://api.openai.com/v1',
      // 翻译是高频短任务，默认用最便宜的 luna
      defaultModel: 'gpt-5.6-luna',
      models: ['gpt-5.6-luna', 'gpt-5.6-terra', 'gpt-5.6-sol', 'gpt-6-astra'],
      keyUrl: 'https://platform.openai.com/api-keys',
      keyPrefix: 'sk-',
    },
    deepseek: {
      id: 'deepseek',
      label: 'DeepSeek',
      kind: 'llm',
      hint: k("国内直连，价格更低"),
      // 官方文档给的 OpenAI 格式地址不带 /v1
      defaultBaseUrl: 'https://api.deepseek.com',
      defaultModel: 'deepseek-flash',
      models: ['deepseek-flash', 'deepseek-v4-pro'],
      keyUrl: 'https://platform.deepseek.com/api_keys',
      keyPrefix: 'sk-',
    },
    deepl: {
      id: 'deepl',
      label: 'DeepL',
      kind: 'mt',
      hint: k("译文质量好，不用选模型"),
      // 免费版和付费版域名不同，但免费 key 以 :fx 结尾，
      // 所以不让用户填地址，运行时按 key 判断（见 resolveProvider）。
      defaultBaseUrl: 'https://api-free.deepl.com',
      proBaseUrl: 'https://api.deepl.com',
      defaultModel: '',
      models: [],
      keyUrl: 'https://www.deepl.com/pro-api',
      keyPrefix: '',
    },
  };

  const PROVIDER_ORDER = ['hosted', 'local', 'openai', 'deepseek', 'deepl'];

  /**
   * 语音朗读：翻译面板译文右下角的小喇叭（请求见 tts.js）。与翻译平台无关，各语音平台单独保存 Key；
   * 打开开关且当前语音平台有 Key 时才显示喇叭。模型与音色都可以手填，列表只是常用值。
   */
  const TTS_PROVIDERS = {
    minimax: {
      id: 'minimax',
      label: 'MiniMax',
      defaultModel: 'speech-2.8-turbo',
      models: ['speech-2.8-turbo', 'speech-2.8-hd', 'speech-2.6-turbo', 'speech-2.6-hd', 'speech-02-turbo', 'speech-02-hd'],
      // 音色留空时按译文的语言选（见 tts.js 的 MINIMAX_VOICES）
      defaultVoice: '',
      voices: [
        'Chinese (Mandarin)_News_Anchor', 'Chinese (Mandarin)_Male_Announcer', 'Chinese (Mandarin)_Radio_Host',
        'Chinese (Mandarin)_Gentleman', 'Chinese (Mandarin)_Sweet_Lady', 'English_Graceful_Lady',
        'English_expressive_narrator', 'English_CalmWoman', 'Japanese_CalmLady', 'Japanese_KindLady', 'Korean_CalmLady',
      ],
      // 国际版与中国大陆版是两个平台，Key 不通用
      regions: {
        global: { baseUrl: 'https://api.minimax.io', keyUrl: 'https://platform.minimax.io/user-center/basic-information/interface-key' },
        cn: { baseUrl: 'https://api.minimaxi.com', keyUrl: 'https://platform.minimaxi.com/user-center/basic-information/interface-key' },
      },
    },
    elevenlabs: {
      id: 'elevenlabs',
      label: 'ElevenLabs',
      defaultModel: 'eleven_flash_v2_5',
      models: ['eleven_flash_v2_5', 'eleven_v4_turbo', 'eleven_v4', 'eleven_v3', 'eleven_multilingual_v2'],
      // 预置音色 George；音色 ID 在 ElevenLabs 的 Voices 页面复制
      defaultVoice: 'JBFqnCBsd6RMkjVDRZzb',
      voices: ['JBFqnCBsd6RMkjVDRZzb', 'EXAVITQu4vr4xnSDxMaL', '21m00Tcm4TlvDq8EDhwj', 'pNInz6obpgDQGcFmaJgB', 'XrExE9yKIg1WjnnlVkGX'],
      baseUrl: 'https://api.elevenlabs.io',
      keyUrl: 'https://elevenlabs.io/app/settings/api-keys',
    },
    gemini: {
      id: 'gemini',
      label: 'Google Gemini',
      defaultModel: 'gemini-3.8-flash-lite-tts',
      models: ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts', 'gemini-3.1-flash-tts-preview', 'gemini-2.5-pro-preview-tts'],
      defaultVoice: 'Kore',
      voices: [
        'Kore', 'Puck', 'Charon', 'Zephyr', 'Fenrir', 'Leda', 'Orus', 'Aoede', 'Callirrhoe', 'Autonoe',
        'Enceladus', 'Iapetus', 'Umbriel', 'Algieba', 'Despina', 'Erinome', 'Algenib', 'Rasalgethi', 'Laomedeia',
        'Achernar', 'Alnilam', 'Schedar', 'Gacrux', 'Pulcherrima', 'Achird', 'Zubenelgenubi', 'Vindemiatrix',
        'Sadachbia', 'Sadaltager', 'Sulafat',
      ],
      baseUrl: 'https://generativelanguage.googleapis.com',
      keyUrl: 'https://aistudio.google.com/apikey',
    },
    openai: {
      id: 'openai',
      label: 'OpenAI',
      // OpenAI 已公布这几个语音模型的下线日期（2027-01-06），到时在这里换成新模型
      defaultModel: 'gpt-4o-mini-tts',
      models: ['gpt-4o-mini-tts', 'tts-1', 'tts-1-hd'],
      defaultVoice: 'alloy',
      voices: ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer', 'verse', 'marin', 'cedar'],
      // Key 留空时用 ChatGPT 平台的 Key 与接口地址（见 resolveTts）
      baseUrl: 'https://api.openai.com/v1',
      keyUrl: 'https://platform.openai.com/api-keys',
    },
  };
  const TTS_ORDER = ['minimax', 'elevenlabs', 'gemini', 'openai'];

  /** 需要用户自带 API Key 的平台（各自保存一份 Key / 模型 / 地址配置）。 */
  const KEY_PROVIDERS = PROVIDER_ORDER.filter((id) => !['hosted', 'local'].includes(PROVIDERS[id].kind));
  /** 平台名：品牌名（ChatGPT、DeepSeek、DeepL）原样显示；「点数翻译」「本机翻译」是界面文案，要翻译。 */
  const providerLabel = (def) => (['hosted', 'local'].includes(def.kind) ? t(def.label) : def.label);

  /**
   * 语言 id → DeepL 的 target_lang 代码。
   * LLM 平台收的是自然语言描述（「简体中文」），传统翻译接口只认代码。
   * 这里的 id 与 TARGETS、以及翻译面板里的语言表用的是同一套。
   */
  const DEEPL_CODES = Object.fromEntries(Object.values(AITrLanguages.LANGUAGES).map((l) => [l.id, l.deepl]));

  /**
   * 支持图像理解的模型。识图必须用这些，普通文本模型会报错。
   * 与对话模型分开记：用户在设置里选的模型未必支持视觉。
   */
  const VISION_MODELS = {
    openai: ['gpt-5.6-luna', 'gpt-5.6-terra', 'gpt-6-astra'],
    deepseek: ['deepseek-flash'],
  };

  /** 某个平台识图该用哪个模型。 */
  function visionModel(providerId) {
    const list = VISION_MODELS[providerId] || [];
    return list[0] || '';
  }

  /**
   * 目标语言。`menu` 用于右键菜单标题（默认即「翻译成中文」），
   * `prompt` 是喂给模型的说法。
   */
  const TARGETS = AITrLanguages.LANGUAGES;

  /**
   * 视频实时字幕的识别语言。设备端识别不会自己判断语种，只能让用户选。
   * id 直接用作 SpeechRecognition.lang（BCP 47）。
   */
  const VIDEO_LANGS = Object.fromEntries(Object.values(TARGETS).map((language) => {
    const id = ({ 'zh-Hans': 'zh-CN', 'zh-Hant': 'zh-TW', en: 'en-US', pt: 'pt-BR' })[language.id] || language.id;
    return [id, { id, languageId: language.id }];
  }));

  /** 语言代码（en、zh-CN、ja-JP…）→ 识别语言；认不出返回 undefined。 */
  const langFor = (code) => {
    const languageId = code ? AITrLanguages.match(String(code)) : '';
    return languageId ? Object.values(VIDEO_LANGS).find((v) => v.languageId === languageId) : undefined;
  };

  const DEFAULTS = {
    schemaVersion: 2,
    uiLanguage: 'auto',
    provider: 'openai',
    target: AITrLanguages.browserTarget(),
    stream: true,
    showOriginal: true,
    // 自带 Key 的大模型与 DeepL 的译文加密缓存在本机，同样的内容再翻时直接用（见 cache.js）
    cache: true,
    floating: true, // 划词后在选区旁显示浮动按钮
    shortcut: true, // 快捷键翻译选中文字
    // 悬停单段翻译：鼠标停在一段上、单独轻点这个键就翻译这一段（content/hover.js）；off 关闭
    hoverKey: 'Alt',
    // 视频字幕是实验功能，默认关闭：关着的时候入口、菜单项与设置都不出现
    videoEnabled: false,
    // 识别语言：auto 按网页的语言选（9GAG 这类英文网站就是英语）；也可以固定一种。设备端识别不会自己判断语种
    videoLang: 'auto',
    // 视频字幕默认在本机识别；主动打开后声音发给浏览器云端服务（Chrome: Google；Edge: Azure）
    videoCloud: false,
    videoTranslate: true, // 把识别出的每一句翻译成目标语言，显示双语字幕
    // TikTok 页面上贴在视频右上角的「翻译视频」按钮（content/tiktok.js）；按钮上的 × 也会关掉它
    tiktokButton: true,
    // YouTube / Bilibili 播放器控制条里的「双语字幕」开关按钮（content/stream-subtitles.js）
    streamButton: true,
    // 在线流媒体双语字幕的默认显示模式：bilingual（双语）/ translation（仅译文）/ original（仅原文）
    streamMode: 'bilingual',
    // 在线流媒体双语字幕的字号缩放倍数（0.7–1.6）
    streamSize: 1,
    // 图片译文的背景：默认取文字周围的相近色；也可固定深色半透明、白、黑或自定义颜色
    imageFill: 'auto',
    imageFillColor: '#ffffff',
    // 右键翻译图片：auto 自动识别并翻译；select 先打开窗口让用户框选区域
    imageMode: 'auto',
    // 自动识别后先显示找到的文字形状，用户调整后再翻译（默认直接翻译）
    imageReview: false,
    // 自动识别时连音效字（画在画面里的拟声词）一起翻译：不覆盖原图，译文小字标在旁边
    imageSfx: false,
    // 框选的形状：矩形，或圆形（椭圆，按住 Shift 拖出正圆）
    imageShape: 'rect',
    // 整站翻译单独用的平台：空字符串表示跟随上面的翻译平台（见 siteProvider）
    siteProvider: '',
    // 第一次用会花钱的平台（点数、API Key）整站翻译时已经确认过用量提醒
    siteCostConfirmed: false,
    // 自愿分享功能使用情况（自带 Key / DeepL / 本机翻译的按天计数，见 usage.js），默认关闭
    shareUsage: false,
    openai: { apiKey: '', model: '', baseUrl: '' },
    deepseek: { apiKey: '', model: '', baseUrl: '' },
  };

  const IMAGE_FILLS = ['auto', 'dark', 'white', 'black', 'custom'];
  const HOVER_KEYS = ['Alt', 'Control', 'Shift', 'off']; // 与 lib/hover.js 的 KEYS 一致

  const str = (v) => (typeof v === 'string' ? v.trim() : '');

  /** 语音朗读的配置：开关、当前语音平台，以及每个语音平台各自的 Key / 模型 / 音色。 */
  function normalizeTts(raw) {
    const input = raw && typeof raw === 'object' ? raw : {};
    const out = {
      enabled: input.enabled === true,
      provider: TTS_PROVIDERS[input.provider] ? input.provider : TTS_ORDER[0],
    };
    for (const id of TTS_ORDER) {
      const conf = input[id] && typeof input[id] === 'object' ? input[id] : {};
      // voices：翻译面板喇叭旁按语言选的音色（语言 id → 音色），优先于 voice（所有语言的默认音色）
      const voices = {};
      if (conf.voices && typeof conf.voices === 'object') {
        for (const [lang, voice] of Object.entries(conf.voices)) {
          if (TARGETS[lang] && str(voice)) voices[lang] = str(voice).slice(0, 200);
        }
      }
      out[id] = { apiKey: str(conf.apiKey), model: str(conf.model), voice: str(conf.voice), voices };
      if (TTS_PROVIDERS[id].regions) out[id].region = conf.region === 'cn' ? 'cn' : 'global';
    }
    return out;
  }

  /** 把任意存储内容补齐成完整、可信的配置对象。 */
  function normalize(raw) {
    const input = raw && typeof raw === 'object' ? raw : {};
    const legacy = input.schemaVersion !== 2 && Object.keys(input).length > 0;
    const out = {
      schemaVersion: 2,
      uiLanguage: TARGETS[input.uiLanguage] ? input.uiLanguage : 'auto',
      provider: PROVIDERS[input.provider] ? input.provider : DEFAULTS.provider,
      target: TARGETS[input.target] ? input.target : legacy ? 'zh-Hans' : AITrLanguages.browserTarget(),
      stream: input.stream !== false,
      showOriginal: input.showOriginal !== false,
      cache: input.cache !== false,
      floating: input.floating !== false,
      shortcut: input.shortcut !== false,
      hoverKey: HOVER_KEYS.includes(input.hoverKey) ? input.hoverKey : DEFAULTS.hoverKey,
      videoEnabled: input.videoEnabled === true && !globalThis.AITrEnv?.firefox,
      videoLang: input.videoLang === 'auto' || VIDEO_LANGS[input.videoLang] ? input.videoLang : langFor(input.videoLang)?.id || DEFAULTS.videoLang,
      videoCloud: input.videoCloud === true,
      videoTranslate: input.videoTranslate !== false,
      tiktokButton: input.tiktokButton !== false,
      streamButton: input.streamButton !== false,
      streamMode: ['bilingual', 'translation', 'original'].includes(input.streamMode) ? input.streamMode : DEFAULTS.streamMode,
      streamSize: Number.isFinite(Number(input.streamSize))
        ? Math.round(Math.min(1.6, Math.max(0.7, Number(input.streamSize))) * 100) / 100
        : DEFAULTS.streamSize,
      imageFill: IMAGE_FILLS.includes(input.imageFill) ? input.imageFill : DEFAULTS.imageFill,
      imageFillColor: /^#[0-9a-f]{6}$/i.test(input.imageFillColor) ? input.imageFillColor.toLowerCase() : DEFAULTS.imageFillColor,
      imageMode: input.imageMode === 'select' ? 'select' : 'auto',
      imageReview: input.imageReview === true,
      imageSfx: input.imageSfx === true,
      imageShape: input.imageShape === 'ellipse' ? 'ellipse' : 'rect',
      siteProvider: PROVIDERS[input.siteProvider] ? input.siteProvider : '',
      siteCostConfirmed: input.siteCostConfirmed === true,
      shareUsage: input.shareUsage === true,
      tts: normalizeTts(input.tts),
    };
    for (const id of KEY_PROVIDERS) {
      const conf = input[id] && typeof input[id] === 'object' ? input[id] : {};
      out[id] = {
        apiKey: str(conf.apiKey),
        model: str(conf.model),
        baseUrl: str(conf.baseUrl).replace(/\/+$/, ''),
      };
    }
    return out;
  }

  async function loadSettings() {
    await AITrLanguages.ready;
    const stored = await chrome.storage.local.get('settings');
    return normalize(stored.settings);
  }

  /**
   * 先读后写的改动要排队：新安装时启动迁移与「默认用点数翻译」同时进行，
   * 迁移若读到空配置、又晚一步写回，会把刚设好的平台覆盖成默认值。
   * 只对同一个上下文（service worker）有效；设置页整份保存走 saveSettings。
   */
  let writeTask = Promise.resolve();
  const queued = (task) => {
    const next = writeTask.catch(() => {}).then(task);
    writeTask = next;
    return next;
  };

  function migrateSettings() {
    return queued(async () => {
      await AITrLanguages.ready;
      const stored = await chrome.storage.local.get('settings');
      if (stored.settings?.schemaVersion === 2) return;
      await saveSettings(normalize(stored.settings));
    });
  }

  async function saveSettings(next) {
    const settings = normalize(next);
    await chrome.storage.local.set({ settings });
    return settings;
  }

  function patchSettings(patch) {
    return queued(async () => {
      const current = await loadSettings();
      return saveSettings({ ...current, ...patch });
    });
  }

  /** 把配置 + 平台默认值合成一份「可以直接发请求」的参数。 */
  function resolveProvider(settings, id) {
    const def = PROVIDERS[id] || PROVIDERS[settings.provider] || PROVIDERS[DEFAULTS.provider];
    const conf = settings[def.id] || {};
    return {
      id: def.id,
      label: providerLabel(def),
      keyUrl: def.keyUrl,
      apiKey: str(conf.apiKey),
      kind: def.kind || 'llm',
      model: str(conf.model) || def.defaultModel,
      // DeepL 免费 key 以 :fx 结尾，付费 key 没有；两者域名不同。
      // 用户填的地址优先，其次按 key 自动判断。
      baseUrl:
        str(conf.baseUrl) ||
        (def.proBaseUrl && !str(conf.apiKey).endsWith(':fx')&& str(conf.apiKey)
          ? def.proBaseUrl
          : def.defaultBaseUrl),
      isCustomBaseUrl: Boolean(str(conf.baseUrl)) && str(conf.baseUrl) !== def.defaultBaseUrl,
    };
  }

  /**
   * 语音朗读当前平台「可以直接发请求」的参数。OpenAI 的 Key 留空时沿用 ChatGPT 平台的 Key 与接口地址。
   * 给了 languageId 时，这种语言单独选过的音色优先；voice 为空表示交给平台默认（MiniMax 按语言选）。
   */
  function resolveTts(settings, languageId) {
    const tts = settings?.tts || normalizeTts(null);
    const def = TTS_PROVIDERS[tts.provider] || TTS_PROVIDERS[TTS_ORDER[0]];
    const conf = tts[def.id] || {};
    const region = def.regions ? def.regions[conf.region] || def.regions.global : null;
    const chat = def.id === 'openai' && !conf.apiKey ? resolveProvider(settings, 'openai') : null;
    return {
      id: def.id,
      label: def.label,
      apiKey: str(conf.apiKey) || chat?.apiKey || '',
      model: str(conf.model) || def.defaultModel,
      voice: (languageId && conf.voices?.[languageId]) || str(conf.voice) || def.defaultVoice,
      baseUrl: region?.baseUrl || chat?.baseUrl || def.baseUrl,
      keyUrl: region?.keyUrl || def.keyUrl,
    };
  }
  /** 翻译面板显示朗读喇叭的条件：打开了开关，且当前语音平台有 Key。 */
  const ttsReady = (settings) => Boolean(settings?.tts?.enabled && resolveTts(settings).apiKey);

  const target = (settings) => TARGETS[settings.target] || TARGETS[DEFAULTS.target];
  const targetPrompt = (settings) => target(settings).prompt;
  const targetMenu = (settings) => AITrLanguages.label(target(settings).id);
  const providerKind = (id) => PROVIDERS[id]?.kind || 'llm';
  /** 只有 LLM 平台能识图；传统翻译接口只能文本进文本出。 */
  const supportsVision = (id) => ['llm', 'hosted'].includes(providerKind(id));
  /** 点词换说法：传统翻译接口和本机翻译只给一个译文，不支持；不支持时界面不出现可点的词。 */
  const supportsAlternatives = (id) => !['mt', 'local'].includes(providerKind(id));
  /** 只有 LLM 平台能流式输出。 */
  const supportsStreaming = (id) => providerKind(id) === 'llm';
  /** 传统翻译接口不需要选模型。 */
  const needsModel = (id) => providerKind(id) === 'llm';
  const deeplCode = (languageId) => DEEPL_CODES[languageId] || '';

  /** 整站翻译实际使用的平台：设置里单独选过就用它，否则跟随翻译平台。 */
  const siteProvider = (settings) => (PROVIDERS[settings?.siteProvider] ? settings.siteProvider : settings?.provider) || DEFAULTS.provider;

  const isHosted = (id) => providerKind(id) === 'hosted';
  const isLocal = (id) => providerKind(id) === 'local';
  /** 浏览器是否提供内置 Translator（Chrome 138+ 桌面版、Edge 148+）。 */
  const localSupported = () => typeof globalThis.Translator === 'function';

  // 不支持本机翻译的浏览器不列出它；已经选了它的用户仍然保留，翻译时提示原因。
  const providerList = (current) => PROVIDER_ORDER
    .filter((id) => !isLocal(id) || localSupported() || id === current)
    .map((id) => ({
      id,
      kind: PROVIDERS[id].kind,
      label: providerLabel(PROVIDERS[id]),
      hint: t(PROVIDERS[id].hint),
    }));
  const targetList = () => AITrLanguages.list();
  /**
   * 这次识别用的语言（总是一种具体的语言）。设置是 auto 时按 hint（网页的语言，如 tabs.detectLanguage 给的 en、zh-CN）选，
   * 选不出来用英语。auto 为真表示是自动选的。
   */
  const videoLang = (settings, hint = '') => {
    const auto = settings.videoLang === 'auto' || !VIDEO_LANGS[settings.videoLang];
    const value = (auto ? langFor(hint) : VIDEO_LANGS[settings.videoLang]) || VIDEO_LANGS['en-US'];
    return { ...value, auto, label: AITrLanguages.label(value.languageId) };
  };
  /** 识别语言 id（en-US、ja…）→ 带名字的识别语言；认不出返回 null。 */
  const videoLangById = (id) => (VIDEO_LANGS[id] ? { ...VIDEO_LANGS[id], label: AITrLanguages.label(VIDEO_LANGS[id].languageId) } : null);
  const videoLangList = () => [
    { id: 'auto', label: t("自动（按网页的语言）") },
    ...Object.values(VIDEO_LANGS).map((v) => ({ ...v, label: AITrLanguages.label(v.languageId) })),
  ];

  globalThis.AITrSettings = {
    PROVIDERS,
    PROVIDER_ORDER,
    KEY_PROVIDERS,
    isHosted,
    isLocal,
    localSupported,
    VISION_MODELS,
    visionModel,
    DEEPL_CODES,
    providerKind,
    supportsVision,
    supportsAlternatives,
    supportsStreaming,
    needsModel,
    deeplCode,
    TARGETS,
    DEFAULTS,
    normalize,
    loadSettings,
    migrateSettings,
    saveSettings,
    patchSettings,
    resolveProvider,
    targetPrompt,
    targetMenu,
    siteProvider,
    providerList,
    targetList,
    TTS_PROVIDERS,
    TTS_ORDER,
    normalizeTts,
    resolveTts,
    ttsReady,
    VIDEO_LANGS,
    videoLang,
    videoLangById,
    videoLangFor: (code) => langFor(code)?.id || '',
    videoLangList,
  };
})();
