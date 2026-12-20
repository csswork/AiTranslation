(async () => {
  await AITrI18n.ready;
  const t = (...args) => AITrI18n.t(...args);
  /** 标记稍后用 t() 翻译的文案，供提取脚本识别。 */
  const k = (key) => key;
  const S = globalThis.AITrSettings;
  const C = globalThis.AITrCredits;
  const ACCOUNT_KEY = 'accountStatus'; // 与 lib/account.js 的 STATUS_KEY 一致
  const $ = (id) => document.getElementById(id);
  // 外部链接按运行环境取；未打包的开发版本在页脚标出连接的本机用户端
  $('privacyLink').href = AITrEnv.links.privacy;
  if (AITrEnv.firefox) {
    $('videoEnabled').closest('section').hidden = true;
    $('pageVideos').hidden = true; // Firefox 没有 offscreen 文档，做不了整份视频翻译
  }
  if (AITrEnv.dev) {
    $('envBadge').textContent = `DEV · ${new URL(AITrEnv.accountOrigin).host}`;
    $('envBadge').title = AITrEnv.accountOrigin;
    $('envBadge').hidden = false;
  }
  const el = {
    cards: $('providerCards'),
    apiKey: $('apiKey'),
    toggleKey: $('toggleKey'),
    keyLink: $('keyLink'),
    model: $('model'),
    modelField: $('modelField'),
    advanced: $('advanced'),
    modelList: $('modelList'),
    modelHelp: $('modelHelp'),
    baseUrl: $('baseUrl'),
    baseUrlHelp: $('baseUrlHelp'),
    test: $('test'),
    testResult: $('testResult'),
    target: $('target'),
    uiLanguage: $('uiLanguage'),
    targetPreview: $('targetPreview'),
    stream: $('stream'),
    streamHelp: $('streamHelp'),
    showOriginal: $('showOriginal'),
    cache: $('cache'),
    cacheCount: $('cacheCount'),
    shareUsage: $('shareUsage'),
    reviewDialog: $('reviewDialog'),
    reviewRate: $('reviewRate'),
    reviewLater: $('reviewLater'),
    reviewNever: $('reviewNever'),
    usagePendingCount: $('usagePendingCount'),
    usagePendingToggle: $('usagePendingToggle'),
    usagePendingList: $('usagePendingList'),
    usageShared: $('usageShared'),
    cacheClear: $('cacheClear'),
    floating: $('floating'),
    imageMode: $('imageMode'),
    hoverKey: $('hoverKey'),
    imageDirect: $('imageDirect'),
    imageSfx: $('imageSfx'),
    shortcut: $('shortcut'),
    shortcutKey: $('shortcutKey'),
    shortcutHint: $('shortcutHint'),
    editShortcut: $('editShortcut'),
    status: $('status'),
    manage: $('manage'),
    visionNote: $('visionNote'),
    ruleCount: $('ruleCount'),
    termList: $('termList'),
    termCount: $('termCount'),
    termClear: $('termClear'),
    siteProvider: $('siteProvider'),
    siteList: $('siteList'),
    siteCount: $('siteCount'),
    siteClear: $('siteClear'),
    videoEnabled: $('videoEnabled'),
    videoOptions: $('videoOptions'),
    videoCard: $('video'),
    videoEngine: $('videoEngine'),
    videoLang: $('videoLang'),
    packLang: $('packLang'),
    packList: $('packList'),
    installLang: $('installLang'),
    langState: $('langState'),
    videoCloud: $('videoCloud'),
    videoTranslate: $('videoTranslate'),
    streamButton: $('streamButton'),
    tiktokButton: $('tiktokButton'),
    videoTarget: $('videoTarget'),
    welcome: $('welcome'),
    useOwnKey: $('useOwnKey'),
    accountOut: $('accountOut'),
    accountIn: $('accountIn'),
    accountActions: $('accountActions'),
    accountAvatar: $('accountAvatar'),
    accountName: $('accountName'),
    accountCredits: $('accountCredits'),
    trialBadge: $('trialBadge'),
    planBadge: $('planBadge'),
    register: $('register'),
    accountCreditsLabel: $('accountCreditsLabel'),
    accountUpdated: $('accountUpdated'),
    accountError: $('accountError'),
    manageAccount: $('manageAccount'),
    viewPlans: $('viewPlans'),
    logout: $('logout'),
    providerSection: $('providerSection'),
    providerConfig: $('providerConfig'),
    hostedConfig: $('hostedConfig'),
    hostedState: $('hostedState'),
    hostedRate: $('hostedRate'),
    hostedActions: $('hostedActions'),
    localConfig: $('localConfig'),
    localSource: $('localSource'),
    localTarget: $('localTarget'),
    localDownload: $('localDownload'),
    localStatus: $('localStatus'),
    localInstalled: $('localInstalled'),
    ttsEnabled: $('ttsEnabled'),
    ttsState: $('ttsState'),
    ttsOptions: $('ttsOptions'),
    ttsProvider: $('ttsProvider'),
    ttsProviderHelp: $('ttsProviderHelp'),
    ttsRegionField: $('ttsRegionField'),
    ttsRegion: $('ttsRegion'),
    ttsKey: $('ttsKey'),
    ttsToggleKey: $('ttsToggleKey'),
    ttsKeyHelp: $('ttsKeyHelp'),
    ttsKeyLink: $('ttsKeyLink'),
    ttsModel: $('ttsModel'),
    ttsModelList: $('ttsModelList'),
    ttsVoice: $('ttsVoice'),
    ttsVoiceList: $('ttsVoiceList'),
    ttsVoiceHelp: $('ttsVoiceHelp'),
    ttsVoicesRow: $('ttsVoicesRow'),
    ttsVoicesSaved: $('ttsVoicesSaved'),
    ttsVoicesClear: $('ttsVoicesClear'),
    ttsTest: $('ttsTest'),
    ttsResult: $('ttsResult'),
  };

  let settings = S.normalize(null);
  let statusTimer = 0;
  // 账户状态由 service worker 写进 storage（accountStatus），这里只读和监听，不直接请求账户服务
  let account = { signedIn: false };
  let onboarding = null;
  let lastRefresh = 0;

  function flash(text) {
    el.status.textContent = text;
    el.status.classList.add('show');
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => el.status.classList.remove('show'), 1600);
  }

  async function save(patch) {
    settings = await S.saveSettings({ ...settings, ...patch });
    flash(t("已保存"));
    renderCards();
    renderSiteProvider();
    renderVideoEngine();
    renderTts();
  }

  /** 只改当前平台那一份配置。 */
  function saveProviderField(field, value) {
    const id = settings.provider;
    return save({ [id]: { ...settings[id], [field]: value } });
  }

  /* ------------------------------------------------------------- 账户 */

  const balanceOf = () => account.credits?.balance ?? 0;
  const hasCredits = () => C.available(account.credits);
  const hasOwnKey = () => S.KEY_PROVIDERS.some((id) => settings[id]?.apiKey);

  async function finishOnboarding() {
    if (onboarding === 'done') return;
    onboarding = 'done';
    await chrome.storage.local.set({ onboarding: 'done' });
    renderAccount();
  }

  function showAccountError(text) {
    el.accountError.hidden = !text;
    el.accountError.textContent = text || '';
  }

  const signupCredits = () => C.format(account.offers?.signupCredits ?? 200);
  const subscribed = () => Boolean(account.subscription);

  /** 账户卡片：正式账户、访客试用、未登录与新安装引导四种状态。 */
  function renderAccount() {
    AITrAuthUi.sync();
    const active = account.signedIn || account.guest;
    const welcome = !active && onboarding === 'pending' && !hasOwnKey();
    el.welcome.hidden = !welcome;
    el.accountOut.hidden = active || welcome;
    el.accountIn.hidden = !active;
    el.accountActions.hidden = !active;
    if (!active) return;

    const sub = account.subscription;
    if (account.guest) {
      el.accountAvatar.textContent = '✦';
      el.accountName.textContent = t('免费试用');
      el.trialBadge.textContent = t('未注册');
      el.trialBadge.className = 'badge';
      el.planBadge.hidden = true;
    } else {
      const name = account.username || '';
      el.accountAvatar.textContent = (name[0] || '?').toUpperCase();
      el.accountName.textContent = name;
      el.trialBadge.textContent = t('已注册');
      el.trialBadge.className = 'badge';
      el.planBadge.hidden = false;
      el.planBadge.textContent = sub?.oneTime ? t('生效中') : sub ? t('订阅中') : t('未订阅');
      el.planBadge.className = `badge ${sub ? 'ok' : ''}`;
    }
    el.accountAvatar.classList.toggle('guest', Boolean(account.guest));
    // 订阅用户不显示点数，只显示无限使用
    el.accountCredits.textContent = sub ? t('无限') : C.format(balanceOf());
    el.accountCredits.className = sub || hasCredits() ? '' : 'empty';
    el.accountCreditsLabel.textContent = sub ? t('点数翻译') : t('剩余点数');

    el.register.hidden = !account.guest;
    el.register.textContent = t('注册 / 登录，再送 $1 点', [signupCredits()]);
    el.manageAccount.hidden = Boolean(account.guest);
    el.logout.hidden = Boolean(account.guest);
    el.viewPlans.hidden = Boolean(account.guest);
    el.viewPlans.textContent = sub?.oneTime ? t('续买') : sub ? t('管理订阅') : t('订阅无限使用');
    el.accountUpdated.textContent = account.updatedAt
      ? t('更新于 $1', [new Date(account.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })])
      : '';
  }

  /** 选中「点数翻译」时显示的说明与状态。 */
  function renderHosted() {
    el.hostedRate.textContent = subscribed()
      ? t('订阅期间不限次数，不消耗点数。')
      : t('按实际用量扣点，点数显示保留两位小数；翻译失败不扣点。');
    const state = document.createElement('p');
    const actions = [];
    const button = (label, onClick, ghost = false) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = ghost ? 'btn ghost' : 'btn';
      b.textContent = label;
      b.toggleAttribute('data-login', onClick === login);
      b.addEventListener('click', onClick);
      return b;
    };
    if (!account.signedIn && !account.guest) {
      state.className = 'hosted-line';
      state.textContent = t('登录后即可使用点数翻译。');
      actions.push(button(t('登录 / 注册'), login));
    } else if (account.hosted && !account.hosted.available) {
      state.className = 'hosted-line warn';
      state.textContent = t('点数翻译暂未开放，请先使用自己的 API Key。');
    } else if (subscribed()) {
      state.className = 'hosted-line big';
      state.textContent = t('无限使用');
      actions.push(button(t('管理订阅'), () => openLink('billing'), true));
    } else if (!hasCredits()) {
      state.className = 'hosted-line warn';
      if (account.guest) {
        state.textContent = t('免费点数已用完。注册即送 $1 点，或切换到自己的 API Key。', [signupCredits()]);
        actions.push(button(t('注册 / 登录'), login));
      } else {
        state.textContent = t('点数已用完。订阅后无限使用，或切换到自己的 API Key。');
        actions.push(button(t('订阅无限使用'), () => openLink('plans')));
      }
    } else {
      state.className = 'hosted-line big';
      state.textContent = t('剩余 $1 点', [C.format(balanceOf())]);
      actions.push(account.guest
        ? button(t('注册 / 登录，再送 $1 点', [signupCredits()]), login, true)
        : button(t('查看用量'), () => openLink('usage'), true));
    }
    el.hostedState.replaceChildren(state);
    el.hostedActions.replaceChildren(...actions);
    AITrAuthUi.sync();
  }

  /* ------------------------------------------------------------- 本机翻译 */

  let localBusy = false;

  const languageOptions = (exclude) => S.targetList().filter((item) => item.id !== exclude).map((item) => {
    const option = document.createElement('option');
    option.value = item.id;
    option.textContent = item.label;
    return option;
  });

  /**
   * 下载语言包：目标语言默认是「默认翻译目标语言」，也可以选别的（翻译面板等处会用到）；
   * 原文语言默认英语，目标就是英语时默认简体中文。
   */
  function renderLocal() {
    const target = el.localTarget.value || settings.target;
    el.localTarget.replaceChildren(...languageOptions());
    el.localTarget.value = target;
    renderLocalSources();
  }

  function renderLocalSources() {
    const target = el.localTarget.value;
    const keep = el.localSource.value;
    el.localSource.replaceChildren(...languageOptions(target));
    el.localSource.value = keep && keep !== target ? keep : target === 'en' ? 'zh-Hans' : 'en';
    renderLocalState();
  }

  function listFormat(items) {
    try {
      return new Intl.ListFormat(AITrI18n.locale(), { type: 'conjunction' }).format(items);
    } catch {
      return items.join(', ');
    }
  }

  async function renderLocalInstalled() {
    const pairs = await AITrLocal.installedPairs();
    const ids = new Set(pairs.flat());
    const names = S.targetList().filter((item) => ids.has(item.id)).map((item) => item.label);
    el.localInstalled.textContent = names.length
      ? t('已下载的语言：$1', [listFormat(names)])
      : t('还没有下载任何语言包。');
  }

  async function renderLocalState() {
    if (localBusy) return;
    const L = globalThis.AITrLocal;
    if (!L.supported()) {
      el.localDownload.disabled = true;
      el.localSource.disabled = true;
      el.localTarget.disabled = true;
      el.localInstalled.textContent = '';
      el.localStatus.textContent = t('当前浏览器不支持本机翻译，需要较新的桌面版 Chrome 或 Edge。');
      return;
    }
    renderLocalInstalled();
    const sourceId = el.localSource.value;
    const targetId = el.localTarget.value;
    const state = await L.availability(L.code(sourceId), L.code(targetId));
    if (sourceId !== el.localSource.value || targetId !== el.localTarget.value || localBusy) return;
    el.localSource.disabled = false;
    el.localTarget.disabled = false;
    el.localDownload.disabled = state === 'available' || state === 'unavailable';
    el.localStatus.textContent = ({
      available: t('已下载，可以直接使用。'),
      downloading: t('正在下载…'),
      unavailable: t('浏览器暂不支持这个语言对。'),
    })[state] || t('还没有下载。');
  }

  el.localSource.addEventListener('change', renderLocalState);
  el.localTarget.addEventListener('change', renderLocalSources);
  el.localDownload.addEventListener('click', async () => {
    // 下载必须紧贴点击手势：prepare() 里第一步就是创建翻译器，前面不能有任何 await
    const task = AITrLocal.prepare({
      sourceId: el.localSource.value,
      targetId: el.localTarget.value,
      onProgress: (loaded) => { el.localStatus.textContent = t('正在下载… $1%', [Math.round(loaded * 100)]); },
    });
    localBusy = true;
    el.localDownload.disabled = true;
    el.localSource.disabled = true;
    el.localTarget.disabled = true;
    el.localStatus.textContent = t('正在准备…');
    try {
      await task;
      localBusy = false;
      await renderLocalState();
    } catch (err) {
      localBusy = false;
      el.localDownload.disabled = false;
      el.localSource.disabled = false;
      el.localTarget.disabled = false;
      el.localStatus.textContent = String(err?.message || err);
    }
  });

  function openLink(name) {
    const url = AITrEnv.links[name];
    if (url) chrome.tabs.create({ url });
  }

  async function refreshAccount() {
    lastRefresh = Date.now();
    const reply = await chrome.runtime.sendMessage({ type: 'account-refresh' }).catch(() => null);
    // 网络失败时保留上次的状态，只在设置页提示一下
    showAccountError(reply && !reply.ok && reply.code === 'network' ? reply.error : '');
  }

  async function login() {
    showAccountError('');
    await AITrAuthUi.login({ onError: showAccountError });
    // 授权页在新标签页打开；登录完成后 service worker 结束引导、按需切到点数翻译并切回本页，
    // 这里通过 storage 变化更新
  }

  function renderCards() {
    const current = settings.provider;
    el.cards.replaceChildren(
      ...S.providerList(settings.provider).map((item) => {
        const hosted = item.kind === 'hosted';
        const local = item.kind === 'local';
        const active = account.signedIn || account.guest;
        const configured = hosted ? active && (subscribed() || hasCredits()) : local ? S.localSupported() : Boolean(settings[item.id]?.apiKey);
        const card = document.createElement('button');
        card.type = 'button';
        card.className = hosted ? 'provider-card hosted' : 'provider-card';
        card.setAttribute('aria-pressed', String(item.id === current));
        card.innerHTML =
          `<span class="radio" aria-hidden="true"></span><b></b><i></i><em class="${configured ? 'ready' : ''}"></em>`;
        card.querySelector('b').textContent = item.label;
        card.querySelector('i').textContent = item.hint;
        card.querySelector('em').textContent = hosted
          ? (!active ? t('○ 需要登录') : subscribed() ? t('● 无限使用') : hasCredits() ? t('● 剩余 $1 点', [C.format(balanceOf())]) : t('○ 点数已用完'))
          : local ? (configured ? t('● 不需要 Key') : t('○ 浏览器不支持'))
          : configured ? t("● 已配置 Key") : t("○ 未配置 Key");
        card.addEventListener('click', () => {
          if (settings.provider === item.id) return;
          save({ provider: item.id }).then(renderProviderConfig);
        });
        return card;
      })
    );
  }

  function renderProviderConfig() {
    const def = S.PROVIDERS[settings.provider];
    const hosted = S.isHosted(settings.provider);
    const local = S.isLocal(settings.provider);
    el.providerConfig.hidden = hosted || local;
    el.hostedConfig.hidden = !hosted;
    el.localConfig.hidden = !local;
    el.stream.disabled = !S.supportsStreaming(settings.provider);
    if (hosted || local) {
      if (hosted) renderHosted();
      else renderLocal();
      el.streamHelp.textContent = t("$1 一次性返回全部译文，没有逐字显示。", [S.resolveProvider(settings).label]);
      return;
    }
    const conf = settings[settings.provider];

    // 传统翻译接口没有「模型」这个概念，地址也由 key 自动判断，
    // 把这两块藏起来，而不是留着让人填一个没用的值
    const isLLM = S.needsModel(settings.provider);
    el.modelField.hidden = !isLLM;
    el.advanced.hidden = !isLLM;
    el.apiKey.value = conf.apiKey;
    el.apiKey.placeholder = `${def.keyPrefix}...`;
    el.apiKey.type = 'password';
    el.toggleKey.textContent = t("显示");
    el.keyLink.href = def.keyUrl;
    el.keyLink.textContent = t("$1 控制台", [def.label]);

    el.model.value = conf.model;
    el.model.placeholder = def.defaultModel;
    el.modelHelp.textContent = t("留空则使用 $1。可以直接填任意该平台支持的模型名。", [def.defaultModel]);
    el.modelList.replaceChildren(
      ...def.models.map((name) => {
        const option = document.createElement('option');
        option.value = name;
        return option;
      })
    );

    el.baseUrl.value = conf.baseUrl;
    el.baseUrl.placeholder = def.defaultBaseUrl;
    el.baseUrlHelp.textContent =
      t("留空则使用 $1。填写代理或中转地址时，需要额外授权该域名。", [def.defaultBaseUrl]);

    el.testResult.textContent = '';
    el.testResult.className = 'test-result';

    el.visionNote.hidden = S.supportsVision(settings.provider);
    el.visionNote.textContent = t("$1 只能翻译文本，图片翻译需要切换到 ChatGPT 或 DeepSeek。", [def.label]);

    // 传统翻译接口一次性返回，流式开关在这里不起作用，
    // 与其留个没用的开关，不如禁用并说明
    const canStream = S.supportsStreaming(settings.provider);
    el.stream.disabled = !canStream;
    el.streamHelp.textContent = canStream
      ? t("译文逐字显示，等待感更低。")
      : t("$1 一次性返回全部译文，没有逐字显示。", [def.label]);
  }

  function renderBehavior() {
    const auto = document.createElement('option');
    auto.value = 'auto'; auto.textContent = t('跟随浏览器');
    el.uiLanguage.replaceChildren(auto, ...S.targetList().map((item) => {
      const option = document.createElement('option');
      option.value = item.id; option.textContent = item.nativeLabel; return option;
    }));
    el.target.replaceChildren(
      ...S.targetList().map((item) => {
        const option = document.createElement('option');
        option.value = item.id;
        option.textContent = item.label;
        option.selected = item.id === settings.target;
        return option;
      })
    );
    el.targetPreview.textContent = t('右键菜单：$1', [t('翻译成$1', [S.targetMenu(settings)])]);
    el.uiLanguage.value = settings.uiLanguage;
    el.stream.checked = settings.stream;
    el.showOriginal.checked = settings.showOriginal;
    el.cache.checked = settings.cache;
    el.shareUsage.checked = settings.shareUsage;
    el.floating.checked = settings.floating;
    el.imageMode.value = settings.imageMode;
    el.hoverKey.value = settings.hoverKey;
    el.imageDirect.checked = !settings.imageReview;
    el.imageSfx.checked = settings.imageSfx;
    el.shortcut.checked = settings.shortcut;
  }

  /**
   * 显示 Chrome 里实际分配到的快捷键。
   * suggested_key 只在「安装时」生效：给已装好的扩展新增命令、或建议键与别的
   * 扩展冲突时，都会是未分配状态，只能由用户到 Chrome 的快捷键页面自己设。
   */
  async function renderShortcutKey() {
    // 芯片里只放键位，解释放到下面一行，否则窄屏下芯片会被撑成两行
    const show = (key, hint) => {
      el.shortcutKey.textContent = key;
      el.shortcutKey.className = hint ? 'warn' : '';
      el.shortcutHint.hidden = !hint;
      if (hint) el.shortcutHint.textContent = hint;
    };
    try {
      const commands = await chrome.commands.getAll();
      const found = commands.find((item) => item.name === 'translate-selection');
      if (!found) {
        show(t("未注册"), t("命令没有注册成功，请到浏览器的扩展管理页重新加载扩展。"));
        return;
      }
      show(
        found.shortcut || t("未分配"),
        found.shortcut
          ? ''
          : t("建议快捷键只在扩展「安装时」生效，所以这里需要手动设置一次：点右边「修改」，在打开的页面里找到「翻译选中的文字」那一行，按下你想用的组合键。")
      );
    } catch {
      show(t("读取失败"), t("无法读取快捷键信息。"));
    }
  }

  /* ------------------------------------------------------------- 视频字幕 */

  const Speech = globalThis.AITrSpeech;
  let langPollTimer = 0;

  /** 整份视频翻译由谁识别：翻译平台是 ChatGPT（有 Key）时交给 OpenAI，其余在本机（见 lib/video-file.js）。 */
  function renderVideoEngine() {
    const provider = S.resolveProvider(settings);
    el.videoEngine.textContent = provider.id === 'openai' && provider.apiKey
      ? t("翻译平台是 ChatGPT：视频的声音发给 OpenAI 识别（whisper-1，按 OpenAI 的价格计费），会自动判断语种，几秒就能识别完。")
      : t("视频的声音在本机识别，不离开浏览器；识别要花和视频一样长的时间，并要先下载对应语言的离线语言包。翻译平台选 ChatGPT（自带 Key）时改由 OpenAI 识别。");
  }

  /** 实时字幕开关关着时，它自己的设置整块收起；开关本身留着，不然没法再打开。 */
  function applyVideoVisibility() {
    el.videoOptions.hidden = !settings.videoEnabled;
  }

  function renderVideoLang() {
    el.videoEnabled.checked = settings.videoEnabled;
    applyVideoVisibility();
    el.videoLang.replaceChildren(
      ...S.videoLangList().map((item) => {
        const option = document.createElement('option');
        option.value = item.id;
        option.textContent = item.label;
        option.selected = item.id === settings.videoLang;
        return option;
      })
    );
    // 离线语言包的下拉只用来选要下载哪种：默认英语（识别引擎随英语包附带，外文视频也最常是英语）
    if (!el.packLang.options.length) {
      const preferred = 'en-US';
      el.packLang.replaceChildren(...S.videoLangList().filter((item) => item.id !== 'auto').map((item) => {
        const option = document.createElement('option');
        option.value = item.id;
        option.textContent = item.label;
        option.selected = item.id === preferred;
        return option;
      }));
    }
    el.videoCloud.checked = settings.videoCloud;
    el.videoTranslate.checked = settings.videoTranslate;
    el.streamButton.checked = settings.streamButton;
    el.tiktokButton.checked = settings.tiktokButton;
    el.videoTarget.textContent = t('字幕翻译成 $1，每行调用一次翻译接口。关闭后只显示原文。', [S.targetMenu(settings)]);
  }

  function showLangState(text, tone = '') {
    el.langState.textContent = text;
    el.langState.className = `test-result ${tone}`;
  }

  /**
   * 离线语言包的状态。语言包按源隔离：在这里装的，
   * 和做识别的 offscreen 文档（同为扩展的源）共用，所以只能在扩展自己的页面里装。
   * 非英语要连英语包一起算，见 lib/speech.js。
   */
  async function renderLangState() {
    clearTimeout(langPollTimer);
    el.installLang.hidden = true;
    // 整份视频翻译在本机识别时总要用到语言包，不管实时字幕开没开、用不用云端
    if (!Speech.supported()) {
      showLangState(t("当前浏览器不支持设备端语音识别。可以把翻译平台换成 ChatGPT（自带 Key），由 OpenAI 识别。"), 'err');
      return;
    }
    renderPackList();
    const lang = el.packLang.value || 'en-US';
    let status;
    try {
      status = await Speech.packStatus(lang);
    } catch (err) {
      showLangState(t("读取语言包状态失败：$1", [err?.message || err]), 'err');
      return;
    }
    if (lang !== (el.packLang.value || 'en-US')) return; // 等结果期间又换了语言
    switch (status) {
      case 'available':
        showLangState(t("离线语言包已就绪"), 'ok');
        break;
      case 'downloadable':
        showLangState(
          Speech.packsFor(lang).length > 1
            ? t("还没有下载离线语言包（会连同英语包一起下载，识别引擎随它附带）")
            : t("还没有下载离线语言包")
        );
        el.installLang.hidden = false;
        break;
      case 'downloading':
        showLangState(t("正在下载离线语言包…"));
        langPollTimer = setTimeout(renderLangState, 2000);
        break;
      default:
        showLangState(t("这台设备不支持该语言的离线识别。翻译平台选 ChatGPT（自带 Key）时改由 OpenAI 识别。"), 'err');
    }
  }

  /** 已经下载好的离线语言包：整份视频翻译判断语言时只在这些里面试听。 */
  let packListTask = 0;
  async function renderPackList() {
    const task = ++packListTask;
    const langs = S.videoLangList().filter((item) => item.id !== 'auto');
    const ready = await Promise.all(langs.map((item) => Speech.packStatus(item.id).then((status) => status === 'available', () => false)));
    if (task !== packListTask) return;
    const names = langs.filter((_, i) => ready[i]).map((item) => item.label);
    el.packList.textContent = names.length
      ? t("已下载：$1", [names.join('、')])
      : t("还没有下载任何语言包：本机识别要先下载至少一种。");
  }

  /** 把 Base URL 换成 chrome.permissions 认的 origin 形式；不合法则返回 null。 */
  function originOf(rawUrl) {
    if (!rawUrl) return null;
    try {
      const url = new URL(rawUrl);
      if (url.protocol !== 'https:') return null;
      return `${url.origin}/*`;
    } catch {
      return null;
    }
  }

  /**
   * 自定义地址要额外授权域名。chrome.permissions.request 只能在用户手势里调用，
   * 而 change 事件是失焦触发的、不算手势，所以这里只做检查与提示，
   * 真正的授权弹窗放在「测试连接」的点击里。
   */
  async function missingOrigin() {
    const conf = settings[settings.provider];
    const origin = originOf(conf.baseUrl);
    if (!origin) return null;
    return (await chrome.permissions.contains({ origins: [origin] })) ? null : origin;
  }

  /* ------------------------------------------------------------- 事件 */

  el.apiKey.addEventListener('change', async () => {
    await saveProviderField('apiKey', el.apiKey.value.trim());
    if (el.apiKey.value.trim()) finishOnboarding();
  });

  document.querySelectorAll('[data-login]').forEach((button) => button.addEventListener('click', login));
  el.logout.addEventListener('click', async () => {
    el.logout.disabled = true;
    await chrome.runtime.sendMessage({ type: 'account-logout' }).catch(() => {});
    el.logout.disabled = false;
  });
  el.manageAccount.addEventListener('click', () => openLink('account'));
  el.viewPlans.addEventListener('click', () => openLink(subscribed() && !account.subscription.oneTime ? 'billing' : 'plans'));
  document.querySelectorAll('[data-guest]').forEach((button) => button.addEventListener('click', async () => {
    showAccountError('');
    button.disabled = true;
    const reply = await chrome.runtime.sendMessage({ type: 'account-guest' }).catch((err) => ({ ok: false, error: String(err?.message || err) }));
    button.disabled = false;
    if (!reply?.ok) return showAccountError(reply?.error || t('无法连接账户服务，请检查网络后重试'));
    await finishOnboarding();
    if (!S.isHosted(settings.provider)) {
      await save({ provider: 'hosted' });
      renderProviderConfig();
    }
  }));
  el.useOwnKey.addEventListener('click', async () => {
    await finishOnboarding();
    if (S.isHosted(settings.provider)) {
      await save({ provider: S.KEY_PROVIDERS[0] });
      renderProviderConfig();
    }
    el.providerSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
    el.apiKey.focus({ preventScroll: true });
  });

  // 实时更新：账户状态（登录、退出、每次点数翻译后的余额）由 service worker 写入，这里跟着刷新；
  // 弹窗里切换了平台也同步过来。
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes[AITrTerms.KEY]) renderTerms();
    if (changes.usageShare) renderUsagePending();
    if (changes[ACCOUNT_KEY]) {
      account = changes[ACCOUNT_KEY].newValue || { signedIn: false };
      renderAccount();
      renderCards();
      if (S.isHosted(settings.provider)) renderHosted();
    }
    if (changes.onboarding?.newValue === 'done' && onboarding !== 'done') {
      onboarding = 'done';
      renderAccount();
    }
    if (changes.settings?.newValue && changes.settings.newValue.provider !== settings.provider) {
      settings = S.normalize(changes.settings.newValue);
      renderCards();
      renderProviderConfig();
      renderSiteProvider();
    } else if (changes.settings?.newValue) {
      // 整站翻译的确认框里选了「改用本机翻译」：后台改的，这里跟着显示
      const next = S.normalize(changes.settings.newValue);
      if (next.siteProvider !== settings.siteProvider || next.siteCostConfirmed !== settings.siteCostConfirmed) {
        settings = { ...settings, siteProvider: next.siteProvider, siteCostConfirmed: next.siteCostConfirmed };
        renderSiteProvider();
      }
    }
  });
  el.model.addEventListener('change', () => saveProviderField('model', el.model.value.trim()));

  el.baseUrl.addEventListener('change', async () => {
    const value = el.baseUrl.value.trim().replace(/\/+$/, '');
    if (value && !originOf(value)) {
      el.baseUrlHelp.textContent = t("请填写合法的 https 地址（出于安全考虑不支持 http）。");
      el.baseUrl.value = settings[settings.provider].baseUrl;
      return;
    }
    await saveProviderField('baseUrl', value);
    renderProviderConfig();
    const origin = await missingOrigin();
    if (origin) {
      el.baseUrlHelp.textContent = t("还需要授权访问 $1：点下方「测试连接」时会弹出授权请求。", [origin]);
    }
  });

  el.toggleKey.addEventListener('click', () => {
    const hidden = el.apiKey.type === 'password';
    el.apiKey.type = hidden ? 'text' : 'password';
    el.toggleKey.textContent = hidden ? t("隐藏") : t("显示");
  });

  el.uiLanguage.addEventListener('change', async () => {
    await save({ uiLanguage: el.uiLanguage.value });
    await AITrI18n.reload();
  });
  AITrI18n.onChange(() => {
    renderAccount(); renderCards(); renderProviderConfig(); renderBehavior(); renderVideoLang(); renderVideoEngine();
    renderShortcutKey(); renderRuleCount(); renderLangState(); renderSiteProvider(); renderSites();
  });

  el.target.addEventListener('change', async () => {
    await save({ target: el.target.value });
    el.targetPreview.textContent = t('右键菜单：$1', [t('翻译成$1', [S.targetMenu(settings)])]);
    el.uiLanguage.value = settings.uiLanguage;
    if (S.isLocal(settings.provider)) {
      el.localTarget.value = settings.target;
      renderLocalSources();
    }
    el.videoTarget.textContent = t('字幕翻译成 $1，每行调用一次翻译接口。关闭后只显示原文。', [S.targetMenu(settings)]);
  });
  el.stream.addEventListener('change', () => save({ stream: el.stream.checked }));
  el.showOriginal.addEventListener('change', () => save({ showOriginal: el.showOriginal.checked }));
  el.cache.addEventListener('change', () => save({ cache: el.cache.checked }));
  el.shareUsage.addEventListener('change', () => {
    if (!el.shareUsage.checked) {
      save({ shareUsage: false }).then(renderUsagePending);
      return;
    }
    // Firefox 另需授予可选的「技术与交互数据」收集权限；必须在这次点击里直接请求，前面不能 await
    const granted = AITrEnv.firefox
      ? globalThis.browser.permissions.request({ data_collection: ['technicalAndInteraction'] }).catch(() => false)
      : Promise.resolve(true);
    granted.then(async (ok) => {
      el.shareUsage.checked = ok === true;
      if (ok === true) await save({ shareUsage: true });
      renderUsagePending();
    });
  });
  el.floating.addEventListener('change', () => save({ floating: el.floating.checked }));
  el.imageMode.addEventListener('change', () => save({ imageMode: el.imageMode.value }));
  el.hoverKey.addEventListener('change', () => save({ hoverKey: el.hoverKey.value }));
  el.imageDirect.addEventListener('change', () => save({ imageReview: !el.imageDirect.checked }));
  el.imageSfx.addEventListener('change', () => save({ imageSfx: el.imageSfx.checked }));
  el.shortcut.addEventListener('change', () => save({ shortcut: el.shortcut.checked }));

  el.videoEnabled.addEventListener('change', async () => {
    await save({ videoEnabled: el.videoEnabled.checked });
    applyVideoVisibility();
    renderLangState();
  });

  el.videoLang.addEventListener('change', () => save({ videoLang: el.videoLang.value }));
  el.packLang.addEventListener('change', () => renderLangState());

  el.videoTranslate.addEventListener('change', () => save({ videoTranslate: el.videoTranslate.checked }));
  el.streamButton.addEventListener('change', () => save({ streamButton: el.streamButton.checked }));
  el.tiktokButton.addEventListener('change', () => save({ tiktokButton: el.tiktokButton.checked }));

  el.videoCloud.addEventListener('change', async () => {
    await save({ videoCloud: el.videoCloud.checked });
    renderLangState();
  });

  el.installLang.addEventListener('click', async () => {
    // install() 要求用户手势：必须紧贴点击调用，前面不能有任何 await
    const task = Speech.installPacks(el.packLang.value || 'en-US');
    el.installLang.disabled = true;
    showLangState(t("正在下载离线语言包，视网速可能要等一会儿…"));
    let ok = false;
    let error = '';
    try {
      ok = await task;
    } catch (err) {
      error = String(err?.message || err);
    }
    el.installLang.disabled = false;
    if (ok) renderLangState();
    else showLangState(error ? t("下载失败：$1", [error]) : t("下载失败，稍后再试"), 'err');
  });

  el.manage.addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/manage/manage.html') });
  });

  /** 顺手显示已记录多少条元素规则。 */
  async function renderRuleCount() {
    try {
      const all = await globalThis.AITrRules.loadRules();
      const hosts = Object.keys(all);
      const total = hosts.reduce((sum, host) => sum + all[host].length, 0);
      el.ruleCount.textContent = total ? t("已记录 $1 个网站、$2 条规则", [hosts.length, total]) : t("还没有规则");
    } catch {
      el.ruleCount.textContent = '';
    }
  }

  /**
   * 整站翻译：单独选平台（空值跟随上面的翻译平台），列出开着整站翻译的网站。
   * 网站名单在 lib/sites.js，只存在本机。
   */
  function renderSiteProvider() {
    const current = S.PROVIDERS[settings.provider] ? S.resolveProvider(settings).label : '';
    const follow = document.createElement('option');
    follow.value = '';
    follow.textContent = t("跟随翻译平台（$1）", [current]);
    el.siteProvider.replaceChildren(follow, ...S.providerList(settings.siteProvider || settings.provider).map((item) => {
      const option = document.createElement('option');
      option.value = item.id;
      option.textContent = item.label;
      return option;
    }));
    el.siteProvider.value = settings.siteProvider;
  }
  el.siteProvider.addEventListener('change', () => save({ siteProvider: el.siteProvider.value }));

  async function renderSites() {
    const sites = await AITrSites.list();
    el.siteList.replaceChildren(...sites.map((host) => {
      const item = document.createElement('li');
      const name = document.createElement('span');
      name.className = 'term-pair';
      const label = document.createElement('b');
      label.dir = 'ltr';
      label.textContent = host;
      name.append(label);
      const meta = document.createElement('span');
      meta.className = 'term-meta';
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn ghost small';
      remove.textContent = t("移除");
      remove.addEventListener('click', () => AITrSites.remove(host));
      item.append(name, meta, remove);
      return item;
    }));
    el.siteCount.textContent = sites.length ? t("$1 个网站开着整站翻译", [sites.length]) : t("还没有开着整站翻译的网站");
    el.siteClear.hidden = !sites.length;
  }
  AITrSites.onChange(renderSites);
  el.siteClear.addEventListener('click', async () => {
    if (confirm(t("关闭所有网站的整站翻译？"))) await AITrSites.clear();
  });

  /** 用词偏好（lib/terms.js）：列出、单条删除、全部清除。 */
  async function renderTerms() {
    const entries = await AITrTerms.list();
    el.termList.replaceChildren(...entries.map((entry) => {
      const item = document.createElement('li');
      const pair = document.createElement('span');
      pair.className = 'term-pair';
      const source = document.createElement('b');
      source.textContent = entry.source;
      const arrow = document.createElement('span');
      arrow.className = 'term-arrow';
      arrow.textContent = '→';
      const to = document.createElement('b');
      to.textContent = entry.to;
      to.lang = entry.target;
      pair.append(source, arrow, to);
      const meta = document.createElement('span');
      meta.className = 'term-meta';
      meta.textContent = [AITrLanguages.LANGUAGES[entry.target] ? AITrLanguages.label(entry.target) : entry.target,
        entry.from ? t("原来是「$1」", [entry.from]) : ''].filter(Boolean).join(' · ');
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn ghost small';
      remove.textContent = t("删除");
      remove.addEventListener('click', () => AITrTerms.forget(entry.id));
      item.append(pair, meta, remove);
      return item;
    }));
    el.termCount.textContent = entries.length ? t("共 $1 条", [entries.length]) : t("还没有用词偏好");
    el.termClear.hidden = !entries.length;
  }
  el.termClear.addEventListener('click', async () => {
    if (confirm(t("清除全部用词偏好？"))) await AITrTerms.clear();
  });

  /* 自愿分享的功能使用情况（lib/usage.js）：本机累加，service worker 每天发送已结束日子的计数。 */
  const USAGE_FEATURES = {
    selection: k("划词翻译"), panel: k("翻译面板"), page: k("网页区域翻译"), site: k("整站翻译"), image: k("图片翻译"),
    pdf: k("整份 PDF 翻译"), reader: k("双语阅读"), subtitle: k("视频字幕"), alternatives: k("点词换说法"),
  };
  const USAGE_PROVIDERS = { openai: 'ChatGPT', deepseek: 'DeepSeek', deepl: 'DeepL', local: k("本机翻译") };
  async function renderUsagePending() {
    // Firefox 里在附加组件管理器撤销了数据收集权限：开关随之关闭（service worker 也已不再计数）
    if (AITrEnv.firefox && settings.shareUsage) {
      const ok = await globalThis.browser.permissions.contains({ data_collection: ['technicalAndInteraction'] }).catch(() => false);
      if (!ok) {
        el.shareUsage.checked = false;
        await save({ shareUsage: false });
      }
    }
    const reply = settings.shareUsage
      ? await chrome.runtime.sendMessage({ type: 'usage-pending' }).catch(() => null)
      : null;
    const rows = reply?.ok ? reply.rows : [];
    el.usagePendingCount.textContent = settings.shareUsage
      ? (rows.length ? t("有 $1 条记录待发送", [rows.length]) : t("还没有待发送的记录"))
      : '';
    el.usagePendingToggle.hidden = !rows.length;
    if (!rows.length) el.usagePendingList.hidden = true;
    el.usagePendingList.replaceChildren(...rows.map((row) => {
      const item = document.createElement('li');
      const what = document.createElement('span');
      what.className = 'term-pair';
      const feature = document.createElement('b');
      feature.textContent = t(USAGE_FEATURES[row.feature] || row.feature);
      const provider = document.createElement('span');
      provider.textContent = row.provider === 'local' ? t(USAGE_PROVIDERS.local) : USAGE_PROVIDERS[row.provider] || row.provider;
      what.append(feature, provider);
      const meta = document.createElement('span');
      meta.className = 'term-meta';
      meta.dir = 'auto';
      meta.textContent = row.day;
      const count = document.createElement('span');
      count.className = 'term-meta';
      count.textContent = row.failures ? t("$1 次，失败 $2 次", [row.requests, row.failures]) : t("$1 次", [row.requests]);
      item.append(what, meta, count);
      return item;
    }));
  }
  el.usagePendingToggle.addEventListener('click', () => {
    el.usagePendingList.hidden = !el.usagePendingList.hidden;
    el.usagePendingToggle.textContent = el.usagePendingList.hidden ? t("查看待发送的内容") : t("收起");
  });
  el.usageShared.addEventListener('click', () => openLink('usage'));

  /**
   * 商店评价邀请（lib/review.js）：长期在用自带 API Key 的用户打开设置页时出现。是否出现由 service worker 判断，
   * 出现即记下（30 天内不再出现）；关掉对话框（含 Esc）等同「以后再说」。引导未完成或从语言下拉跳来时不打扰。
   */
  // 开发工具的「预览评价弹窗」：只显示，不记出现次数，按钮也不改记录
  let reviewPreview = false;
  document.addEventListener('aitr-review-preview', () => {
    reviewPreview = true;
    el.reviewDialog.showModal();
  });
  el.reviewDialog.addEventListener('close', () => { reviewPreview = false; });

  async function maybeAskReview() {
    if (onboarding === 'pending' || location.hash || typeof el.reviewDialog.showModal !== 'function') return;
    const reply = await chrome.runtime.sendMessage({ type: 'review-check' }).catch(() => null);
    if (reply?.show) el.reviewDialog.showModal();
  }
  const answerReview = (action) => {
    if (!reviewPreview) chrome.runtime.sendMessage({ type: 'review-action', action }).catch(() => {});
    el.reviewDialog.close();
  };
  el.reviewRate.addEventListener('click', () => {
    openLink('review');
    answerReview('rate');
  });
  el.reviewLater.addEventListener('click', () => answerReview('later'));
  el.reviewNever.addEventListener('click', () => answerReview('never'));

  /** 本机译文缓存（lib/cache.js）：显示条数、全部清除。关掉开关只是不再读写，已有条目留着，要删就点清除。 */
  async function renderCache() {
    const count = await AITrCache.count().catch(() => 0);
    el.cacheCount.textContent = count ? t("已缓存 $1 条译文", [count]) : t("还没有缓存的译文");
    el.cacheClear.hidden = !count;
  }
  el.cacheClear.addEventListener('click', async () => {
    if (!confirm(t("清除本机缓存的全部译文？"))) return;
    await AITrCache.clear().catch(() => {});
    renderCache();
  });

  // 快捷键本身只能在 Chrome 自己的页面里改
  el.editShortcut.addEventListener('click', () => {
    chrome.tabs.create({ url: AITrEnv.extensionsShortcuts });
  });

  // 设置完切回这个标签页时，自动刷新显示，省得手动刷新
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    renderShortcutKey();
    renderCache();
    // 切回设置页时更新账户状态（例如刚在网页端订阅或退出），30 秒内不重复请求
    if (Date.now() - lastRefresh > 30_000) refreshAccount();
  });

  el.test.addEventListener('click', async () => {
    // 授权请求必须紧贴点击手势：任何 await 都可能让手势失效，所以放在最前面。
    // 已经授权过的话 request() 会直接返回 true，不会弹窗。
    const origin = originOf(el.baseUrl.value.trim());
    if (origin && !(await chrome.permissions.request({ origins: [origin] }))) {
      el.testResult.className = 'test-result err';
      el.testResult.textContent = t("未授权访问 $1，无法使用该接口地址", [origin]);
      return;
    }

    // 再把输入框里还没提交的内容存下来
    await save({
      [settings.provider]: {
        ...settings[settings.provider],
        apiKey: el.apiKey.value.trim(),
        model: el.model.value.trim(),
      },
    });
    el.test.disabled = true;
    el.testResult.className = 'test-result';
    el.testResult.textContent = t("正在请求…");
    try {
      const reply = await chrome.runtime.sendMessage({
        type: 'test-provider',
        providerId: settings.provider,
      });
      if (reply?.ok) {
        el.testResult.className = 'test-result ok';
        el.testResult.textContent = t("连接正常（$1）：$2", [reply.model, reply.sample]);
      } else {
        el.testResult.className = 'test-result err';
        el.testResult.textContent = reply?.error || t("测试失败");
      }
    } catch (err) {
      el.testResult.className = 'test-result err';
      el.testResult.textContent = String(err?.message || err);
    } finally {
      el.test.disabled = false;
    }
  });

  /* ---------------------------------------------------------- 语音朗读 */

  /** 各语音平台一句话特点，显示在平台下拉旁。 */
  const TTS_NOTES = {
    minimax: k("中文音色自然，价格低。"),
    elevenlabs: k("音色多、最接近真人，价格较高。"),
    gemini: k("支持的语言最多，价格低。"),
    openai: k("可以直接使用 ChatGPT 平台的 Key。"),
  };
  const TTS_VOICE_HELP = {
    minimax: k("留空时按译文的语言自动选系统音色；也可以填 MiniMax 的音色 ID（区分大小写）。"),
    elevenlabs: k("填 ElevenLabs「Voices」页面里复制的音色 ID；留空使用预置音色 George。"),
    gemini: k("Gemini 的预置音色名，留空使用 Kore。语言由模型自动判断。"),
    openai: k("OpenAI 的预置音色名，留空使用 alloy。"),
  };
  let ttsAudio = null;

  /** 只改当前语音平台那一份配置。 */
  function saveTtsField(field, value) {
    const id = settings.tts.provider;
    return save({ tts: { ...settings.tts, [id]: { ...settings.tts[id], [field]: value } } });
  }

  function fillList(list, values) {
    list.replaceChildren(...values.map((value) => {
      const option = document.createElement('option');
      option.value = value;
      return option;
    }));
  }

  function renderTts() {
    const tts = settings.tts;
    const def = S.TTS_PROVIDERS[tts.provider];
    const conf = tts[def.id];
    const resolved = S.resolveTts(settings);
    el.ttsEnabled.checked = tts.enabled;
    el.ttsOptions.hidden = !tts.enabled;
    el.ttsState.textContent = !tts.enabled
      ? ''
      : resolved.apiKey
        ? t("已启用：$1 · $2", [def.label, resolved.model])
        : t("还没有填写 $1 的 API Key：填好后翻译面板才会出现朗读按钮。", [def.label]);
    el.ttsState.className = tts.enabled && !resolved.apiKey ? 'warn' : '';

    if (!el.ttsProvider.options.length) {
      el.ttsProvider.replaceChildren(...S.TTS_ORDER.map((id) => {
        const option = document.createElement('option');
        option.value = id;
        option.textContent = S.TTS_PROVIDERS[id].label;
        return option;
      }));
    }
    el.ttsProvider.value = def.id;
    el.ttsProviderHelp.textContent = t(TTS_NOTES[def.id]);
    el.ttsRegionField.hidden = !def.regions;
    if (def.regions) el.ttsRegion.value = conf.region;

    el.ttsKey.value = conf.apiKey;
    el.ttsKey.placeholder = def.id === 'openai' && resolved.apiKey && !conf.apiKey ? t("使用 ChatGPT 的 Key") : '';
    el.ttsKeyHelp.textContent = def.id === 'openai' ? t("留空时使用 ChatGPT 平台的 Key。") : '';
    el.ttsKeyLink.href = resolved.keyUrl;
    el.ttsKeyLink.textContent = t("$1 控制台", [def.label]);

    el.ttsModel.value = conf.model;
    el.ttsModel.placeholder = def.defaultModel;
    fillList(el.ttsModelList, def.models);
    el.ttsVoice.value = conf.voice;
    el.ttsVoice.placeholder = def.defaultVoice || t("按译文的语言自动选");
    fillList(el.ttsVoiceList, def.voices);
    el.ttsVoiceHelp.textContent = t(TTS_VOICE_HELP[def.id]);

    // 翻译面板里按语言选过的音色
    const picked = Object.entries(conf.voices || {});
    el.ttsVoicesRow.hidden = !picked.length;
    el.ttsVoicesClear.hidden = !picked.length; // .shortcut-row 有自己的 display，光藏外层不够
    el.ttsVoicesSaved.textContent = picked.length
      ? t("按语言选的音色：$1", [picked.map(([lang, voice]) => `${AITrLanguages.label(lang)} · ${AITrTts.voiceLabel(voice)}`).join('，')])
      : '';
  }

  function showTtsResult(text, tone = '') {
    el.ttsResult.textContent = text;
    el.ttsResult.className = `test-result ${tone}`;
  }

  el.ttsEnabled.addEventListener('change', () => save({ tts: { ...settings.tts, enabled: el.ttsEnabled.checked } }));
  el.ttsProvider.addEventListener('change', async () => {
    el.ttsKey.type = 'password';
    el.ttsToggleKey.textContent = t("显示");
    showTtsResult('');
    await save({ tts: { ...settings.tts, provider: el.ttsProvider.value } });
  });
  el.ttsRegion.addEventListener('change', () => saveTtsField('region', el.ttsRegion.value));
  el.ttsKey.addEventListener('change', () => saveTtsField('apiKey', el.ttsKey.value.trim()));
  el.ttsModel.addEventListener('change', () => saveTtsField('model', el.ttsModel.value.trim()));
  el.ttsVoice.addEventListener('change', () => saveTtsField('voice', el.ttsVoice.value.trim()));
  el.ttsVoicesClear.addEventListener('click', () => saveTtsField('voices', {}));
  el.ttsToggleKey.addEventListener('click', () => {
    const hidden = el.ttsKey.type === 'password';
    el.ttsKey.type = hidden ? 'text' : 'password';
    el.ttsToggleKey.textContent = hidden ? t("隐藏") : t("显示");
  });

  /** 试听：用界面语言读一句话，顺便检查 Key、模型和音色。 */
  el.ttsTest.addEventListener('click', async () => {
    ttsAudio?.pause();
    const id = settings.tts.provider;
    await save({
      tts: {
        ...settings.tts,
        [id]: { ...settings.tts[id], apiKey: el.ttsKey.value.trim(), model: el.ttsModel.value.trim(), voice: el.ttsVoice.value.trim() },
      },
    });
    const resolved = S.resolveTts(settings);
    el.ttsTest.disabled = true;
    showTtsResult(t("正在生成语音…"));
    try {
      const { blob } = await AITrTts.synthesize({
        settings,
        text: t("你好，这是划词的语音朗读试听。"),
        languageId: AITrI18n.locale(),
      });
      if (ttsAudio?.src) URL.revokeObjectURL(ttsAudio.src);
      ttsAudio = new Audio(URL.createObjectURL(blob));
      await ttsAudio.play();
      const voice = AITrTts.voiceFor(resolved, AITrI18n.locale());
      showTtsResult(t("正在播放（$1）", [[resolved.model, voice].filter(Boolean).join(' · ')]), 'ok');
    } catch (err) {
      showTtsResult(String(err?.message || err), 'err');
    } finally {
      el.ttsTest.disabled = false;
    }
  });

  /* -------------------------------------------------------------- 初始化 */

  (async () => {
    settings = await S.loadSettings();
    const stored = await chrome.storage.local.get([ACCOUNT_KEY, 'onboarding']);
    account = stored[ACCOUNT_KEY] || { signedIn: false };
    onboarding = stored.onboarding || null;
    renderAccount();
    refreshAccount();
    renderCards();
    renderProviderConfig();
    renderBehavior();
    renderShortcutKey();
    renderRuleCount();
    renderTerms();
    renderCache();
    renderUsagePending();
    maybeAskReview();
    renderSiteProvider();
    renderSites();
    renderTts();
    renderVideoLang();
    renderVideoEngine();
    renderLangState();
    // 视频翻译的报错（语言包没装等）点「去设置」过来：定位到视频卡片
    if (location.hash === '#video' && !el.videoCard.hidden) el.videoCard.scrollIntoView({ block: 'start' });
    // 从语言下拉的「下载更多语言…」过来：直接定位到本机翻译卡片
    if (location.hash === '#local' && S.isLocal(settings.provider)) {
      el.localConfig.scrollIntoView({ block: 'start' });
      el.localSource.focus({ preventScroll: true });
    }
  })();
})();
