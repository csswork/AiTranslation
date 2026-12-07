/**
 * 翻译面板。刻意做成自给自足的一页：
 *   - 语言表和「上次选的目标语言」都存在本文件 / 独立的存储键里，
 *     不动 settings.js 里右键菜单那份配置；
 *   - 直接在本页调用 AITrProviders.translate()，不经过 service worker，
 *     所以完全不影响右键翻译那条链路。
 */
(async () => {
  await AITrI18n.ready;
  const t = (...args) => AITrI18n.t(...args);
  const S = globalThis.AITrSettings;
  const Lang = globalThis.AITrLang;
  const P = globalThis.AITrProviders;

  const LANGUAGES = S.targetList();
  const AUTO = 'auto';
  const STORE_KEY = 'panelTarget';

  const byId = Object.fromEntries(LANGUAGES.map((item) => [item.id, item]));
  const label = (id) => AITrLanguages.label(id);
  const prompt = (id) => byId[id]?.prompt || id;

  const $ = (id) => document.getElementById(id);
  const el = {
    target: $('target'),
    source: $('source'),
    swap: $('swap'),
    provider: $('provider'),
    detect: $('detect'),
    run: $('run'),
    shortcut: $('shortcut'),
    input: $('input'),
    count: $('count'),
    clear: $('clear'),
    out: $('out'),
    meta: $('meta'),
    copy: $('copy'),
    error: $('error'),
    errorText: $('errorText'),
    settings: $('settings'),
    speech: $('speech'),
    speak: $('speak'),
    voice: $('voice'),
  };

  /** 输入停止多久后自动翻译。给得比较宽，避免边打字边烧 token。 */
  const AUTO_DELAY = 1000;

  const isMac = /Mac|iPhone|iPad/i.test(navigator.userAgent);
  let settings = S.normalize(null);
  let choice = settings.target;
  let source = AUTO;
  let controller = null;
  let translation = '';
  /** 翻完的译文单元与它的目标语言：点译文里的词换说法（lib/word-picker.js）。 */
  let unit = null;
  let unitTarget = choice;
  const picker = AITrWordPicker.create({
    root: document,
    mount: document.body,
    units: () => (unit ? [unit] : []),
    target: () => unitTarget,
    cacheKey: () => settings.provider,
    enabled: () => S.supportsAlternatives(settings.provider),
    request: (args) => P.alternatives({
      ...args, settings: S.normalize({ ...settings, target: unitTarget }), targetId: unitTarget, noteId: AITrI18n.locale(),
    }),
    remember: (entry) => AITrTerms.remember(entry),
    forget: (entry) => AITrTerms.forget(entry.id),
    onChange: (changed) => { translation = changed.out; },
  });
  let autoTimer = 0;
  /** 上一次真正发出去的原文，用来避免自动翻译重复请求同一段内容。 */
  let lastSent = '';

  /** 输入停顿到 AUTO_DELAY 且内容确实变过，才自动翻译。 */
  function scheduleAuto() {
    clearTimeout(autoTimer);
    if (!el.input.value.trim()) return;
    autoTimer = setTimeout(() => {
      const text = el.input.value;
      if (!text.trim() || text === lastSent) return;
      run();
    }, AUTO_DELAY);
  }

  /* ------------------------------------------------------------ 目标语言 */

  const effectiveTarget = () => choice;

  /** 本机翻译时两个下拉只列已下载的语言（见 lib/local.js），末尾可以去下载更多。 */
  async function renderTargetOptions() {
    const providerId = settings.provider;
    const options = (list) => list.map((item) => {
      const option = document.createElement('option');
      option.value = item.id; option.textContent = label(item.id);
      return option;
    });
    const [targets, sources] = await Promise.all([
      AITrLocal.limit(LANGUAGES, { providerId, keep: choice }),
      AITrLocal.limit(LANGUAGES, { providerId, role: 'source', target: choice, keep: source }),
    ]);
    el.target.replaceChildren(...options(targets));
    AITrLocal.addMoreOption(el.target, providerId);
    const auto = document.createElement('option');
    auto.value = AUTO; auto.textContent = t("自动识别");
    el.source.replaceChildren(auto, ...options(sources));
    AITrLocal.addMoreOption(el.source, providerId);
    el.target.value = choice; el.source.value = source;
    el.swap.disabled = source === AUTO;
  }

  function renderProviderOptions() {
    el.provider.replaceChildren(...S.providerList(settings.provider).map((item) => {
      const option = document.createElement('option');
      option.value = item.id;
      option.textContent = item.label;
      option.selected = item.id === settings.provider;
      return option;
    }));
  }

  /* ---------------------------------------------------------------- 状态 */

  function renderStatus() {
    const text = el.input.value;
    const length = text.length;
    const over = length > Lang.MAX_TEXT_LENGTH;
    el.count.textContent = length
      ? over
        ? t("$1 字符 · 超出上限，只翻译前 $2 个", [length, Lang.MAX_TEXT_LENGTH])
        : t("$1 字符", [length])
      : '';

    el.detect.textContent = text.trim() ? t("$1 → $2", [source === AUTO ? t('自动识别') : label(source), label(choice)]) : '';

    el.run.disabled = !text.trim() && !controller;
  }

  function setBusy(busy) {
    el.out.classList.toggle('streaming', busy);
    el.run.textContent = busy ? t("停止") : t("翻译");
    if (!busy) el.run.append(el.shortcut);
    el.copy.disabled = busy || !translation.trim();
    el.target.disabled = busy;
    el.source.disabled = busy;
    el.swap.disabled = busy || source === AUTO;
    el.provider.disabled = busy;
    renderSpeak();
  }

  function showError(message, action) {
    el.error.hidden = false;
    el.errorText.textContent = message || t("翻译失败");
    el.error.querySelectorAll('button').forEach((node) => node.remove());
    if (action === 'open-options') {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn small';
      button.textContent = t("打开设置");
      button.addEventListener('click', () => chrome.runtime.openOptionsPage());
      el.error.appendChild(button);
    }
  }

  /* ---------------------------------------------------------------- 朗读 */

  /**
   * 译文右下角的小喇叭：设置里打开语音朗读、当前语音平台有 Key（AITrSettings.ttsReady），
   * 且有翻完的译文时才出现。同一段译文再点不重新请求，直接重播上一次的音频。
   */
  const speech = { controller: null, audio: null, key: '', url: '' };

  function setSpeakState(state) {
    el.speak.dataset.state = state;
    const label = state === 'playing' ? t("停止朗读") : state === 'loading' ? t("正在生成语音…") : t("朗读译文");
    el.speak.title = label;
    el.speak.setAttribute('aria-label', label);
  }

  function stopSpeech() {
    speech.controller?.abort();
    speech.controller = null;
    speech.audio?.pause();
    setSpeakState('idle');
  }

  function renderSpeak() {
    const show = S.ttsReady(settings) && Boolean(translation.trim()) && !controller;
    if (!show && !el.speech.hidden) stopSpeech();
    el.speech.hidden = !show;
    if (show) renderVoices();
  }

  /**
   * 喇叭旁的音色下拉：列出当前语音平台适合译文语言的音色，选了记在 settings.tts[平台].voices[语言]。
   * 第一项「默认」表示不单独选：用设置页填的音色，没填就用平台默认（MiniMax 按语言选）。
   */
  let voiceTask = 0;
  async function renderVoices() {
    const task = ++voiceTask;
    const lang = unitTarget;
    const id = settings.tts.provider;
    const picked = settings.tts[id].voices?.[lang] || '';
    const fallback = S.resolveTts({ ...settings, tts: { ...settings.tts, [id]: { ...settings.tts[id], voices: {} } } }, lang);
    let options = [];
    try {
      options = await AITrTts.voiceOptions(settings, lang);
    } catch {
      options = [];
    }
    if (task !== voiceTask) return;
    if (picked && !options.some((o) => o.id === picked)) options = [{ id: picked, label: AITrTts.voiceLabel(picked) }, ...options];
    const defaultVoice = AITrTts.voiceFor(fallback, lang);
    const auto = document.createElement('option');
    auto.value = '';
    auto.textContent = t("默认（$1）", [AITrTts.voiceLabel(defaultVoice, options)]);
    el.voice.replaceChildren(auto, ...options.map((item) => {
      const option = document.createElement('option');
      option.value = item.id;
      option.textContent = item.label;
      return option;
    }));
    el.voice.value = picked;
    const title = t("$1 的音色", [label(lang)]);
    el.voice.title = title;
    el.voice.setAttribute('aria-label', title);
  }

  async function pickVoice() {
    const lang = unitTarget;
    const id = settings.tts.provider;
    const voices = { ...settings.tts[id].voices };
    if (el.voice.value) voices[lang] = el.voice.value;
    else delete voices[lang];
    stopSpeech();
    settings = await S.patchSettings({ tts: { ...settings.tts, [id]: { ...settings.tts[id], voices } } });
  }

  function playSpeech() {
    const audio = speech.audio || (speech.audio = new Audio());
    audio.onended = () => setSpeakState('idle');
    audio.onerror = () => {
      setSpeakState('idle');
      showError(t("无法播放这段语音"));
    };
    audio.src = speech.url;
    setSpeakState('playing');
    audio.play().catch((err) => {
      if (err?.name === 'AbortError') return;
      setSpeakState('idle');
      showError(String(err?.message || err));
    });
  }

  async function speak() {
    // 生成中再点是取消，播放中再点是停止
    if (speech.controller || (speech.audio && !speech.audio.paused)) {
      stopSpeech();
      return;
    }
    const text = translation.trim();
    if (!text) return;
    el.error.hidden = true;
    const key = AITrTts.cacheKey(settings, text, unitTarget);
    if (key !== speech.key) {
      const ctrl = new AbortController();
      speech.controller = ctrl;
      setSpeakState('loading');
      try {
        const { blob } = await AITrTts.synthesize({ settings, text, languageId: unitTarget, signal: ctrl.signal });
        if (ctrl.signal.aborted) return;
        if (speech.url) URL.revokeObjectURL(speech.url);
        speech.url = URL.createObjectURL(blob);
        speech.key = key;
      } catch (err) {
        if (ctrl.signal.aborted || err?.name === 'AbortError') return;
        setSpeakState('idle');
        showError(String(err?.message || err), err?.action);
        return;
      } finally {
        if (speech.controller === ctrl) speech.controller = null;
      }
    }
    playSpeech();
  }

  /* ---------------------------------------------------------------- 翻译 */

  async function run() {
    const raw = el.input.value;
    if (!raw.trim()) return;

    clearTimeout(autoTimer);
    lastSent = raw;
    controller?.abort(); // 上一轮还在流就先停掉
    controller = new AbortController();
    const { signal } = controller;

    const text = raw.slice(0, Lang.MAX_TEXT_LENGTH);
    const targetId = effectiveTarget(text);
    const requestSettings = S.normalize(settings);
    const sourceId = source === AUTO ? undefined : source;
    const provider = S.resolveProvider(requestSettings);

    translation = '';
    unit = null;
    picker.reset();
    unitTarget = targetId;
    el.out.textContent = '';
    el.out.dir = S.TARGETS[targetId].dir;
    el.error.hidden = true;
    el.meta.textContent = [provider.label, provider.model, label(targetId)].filter(Boolean).join(' · ');
    setBusy(true);
    renderStatus();

    const startedAt = Date.now();
    try {
      let received = false;
      for await (const chunk of P.translate({
        text,
        settings: requestSettings,
        sourceId,
        // LLM 收自然语言描述，DeepL 收语言代码，两者都给，由平台自己取
        targetLanguage: prompt(targetId),
        targetId,
        surface: 'panel',
        signal,
      })) {
        if (signal.aborted) return;
        received = true;
        translation += chunk;
        el.out.textContent = translation;
      }
      if (!received) {
        showError(t("模型没有返回任何内容，重试或换个模型试试"));
        return;
      }
      // 翻完才按词切开，流式过程中保持纯文字
      unit = { node: el.out, text, out: translation, machine: translation, src: null };
      picker.paint(unit);
      const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
      el.meta.textContent = [provider.label, provider.model, label(targetId), `${seconds}s`].filter(Boolean).join(' · ');
    } catch (err) {
      if (signal.aborted || err?.name === 'AbortError') return;
      showError(String(err?.message || err), err?.action);
    } finally {
      if (controller?.signal === signal) {
        controller = null;
        setBusy(false);
        renderStatus();
      }
    }
  }

  async function copy() {
    const text = translation.trim();
    if (!text) return;
    let ok = true;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      ok = false;
    }
    el.copy.textContent = ok ? t("已复制") : t("复制失败");
    setTimeout(() => {
      el.copy.textContent = t("复制");
    }, 1400);
  }

  /* ---------------------------------------------------------------- 事件 */

  el.input.addEventListener('input', () => {
    renderStatus();
    scheduleAuto();
  });
  el.input.addEventListener('keydown', (event) => {
    const combo = isMac ? event.metaKey : event.ctrlKey;
    if (combo && event.key === 'Enter') {
      event.preventDefault();
      run();
    }
  });

  el.run.addEventListener('click', () => {
    if (controller) {
      clearTimeout(autoTimer);
      controller.abort();
      controller = null;
      setBusy(false);
      renderStatus();
      return;
    }
    run();
  });

  el.clear.addEventListener('click', () => {
    clearTimeout(autoTimer);
    lastSent = '';
    controller?.abort();
    controller = null;
    el.input.value = '';
    translation = '';
    unit = null;
    picker.reset();
    el.out.textContent = '';
    el.error.hidden = true;
    el.meta.textContent = '';
    setBusy(false);
    renderStatus();
    el.input.focus();
  });

  el.speak.addEventListener('click', speak);
  el.voice.addEventListener('change', pickVoice);

  el.copy.addEventListener('click', copy);
  el.settings?.addEventListener('click', () => chrome.runtime.openOptionsPage());
  AITrLook.bindButton(document.getElementById('schemeButton'));
  AITrLook.observeBar(document.getElementById('bar'));

  el.target.addEventListener('change', async () => {
    if (AITrLocal.pickedMore(el.target, choice)) return;
    choice = el.target.value;
    if (S.isLocal(settings.provider)) renderTargetOptions();
    chrome.storage.local.set({ [STORE_KEY]: choice });
    lastSent = '';
    renderStatus();
    if (el.input.value.trim()) run();
  });

  el.source.addEventListener('change', async () => {
    if (AITrLocal.pickedMore(el.source, source)) return;
    source = el.source.value;
    chrome.storage.local.set({ panelSource: source });
    lastSent = '';
    renderStatus();
    el.swap.disabled = source === AUTO;
    if (el.input.value.trim()) run();
  });

  el.swap.addEventListener('click', async () => {
    if (source === AUTO || controller) return;
    [source, choice] = [choice, source];
    if (translation.trim()) el.input.value = translation;
    await chrome.storage.local.set({ [STORE_KEY]: choice, panelSource: source });
    renderTargetOptions();
    lastSent = '';
    renderStatus();
    if (el.input.value.trim()) run();
  });

  el.provider.addEventListener('change', async () => {
    settings = await S.patchSettings({ provider: el.provider.value });
    const provider = S.resolveProvider(settings);
    el.meta.textContent = `${provider.label} · ${provider.model}`;
    renderTargetOptions();
  });

  AITrI18n.onChange(() => { renderTargetOptions(); renderProviderOptions(); renderStatus(); setSpeakState(el.speak.dataset.state); renderSpeak(); });

  // 设置页里打开 / 关掉语音朗读、填了 Key，不用重开面板
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.settings?.newValue) return;
    settings = S.normalize(changes.settings.newValue);
    renderProviderOptions();
    renderSpeak();
  });

  /* -------------------------------------------------------------- 初始化 */

  (async () => {
    el.shortcut.textContent = isMac ? '⌘ ↩' : 'Ctrl ↩';
    settings = await S.loadSettings();
    // 打开面板与切回面板时预热到账户服务的连接（只在点数翻译时，后台限频）
    const warm = () => chrome.runtime.sendMessage({ type: 'hosted-warm' }).catch(() => {});
    warm();
    window.addEventListener('focus', warm);

    const stored = await chrome.storage.local.get([STORE_KEY, 'panelSource']);
    const saved = stored[STORE_KEY];
    choice = byId[saved] ? saved : settings.target;
    source = byId[stored.panelSource] ? stored.panelSource : AUTO;
    await chrome.storage.local.set({ [STORE_KEY]: choice, panelSource: source });

    renderTargetOptions();
    renderProviderOptions();

    const provider = S.resolveProvider(settings);
    el.meta.textContent = `${provider.label} · ${provider.model}`;
    renderStatus();
    el.input.focus();
  })();
})();
