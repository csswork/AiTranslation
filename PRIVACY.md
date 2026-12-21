# Privacy Policy / 隐私政策

**Huaci – AI Translator & Bilingual Reader (划词 – AI 翻译与双语阅读)**
Last updated / 最后更新：2026-12-21

[English](#english) · [中文](#中文) · Web: <https://huaci.app/privacy.html> · Terms: <https://huaci.app/terms.html>

---

## English

### In one sentence

This policy describes translation, account, credit and subscription data processing.

Huaci offers local translation, bring-your-own-key translation and credit translation. **Local translation**: text stays on your device. **Bring your own key**: what you translate goes straight to the AI provider you configured, never through us. **Credit translation**: the text passes through our server to a model provider, and our server **does not store the original or the translation**. For accounts, billing, and abuse prevention we keep only what is needed to run the service; nothing is used for advertising or sold.

### What is sent when you translate

When you request a translation or enable automatic translation for a website, online modes send the following over HTTPS. Local text translation sends none of it:

| Content | When | With your own key, sent to | With credit translation, sent to |
| --- | --- | --- | --- |
| The text you selected | Selection translation | Your chosen provider | Our server, then a model provider |
| Text near the viewport on a website you enabled | While automatic website translation is enabled, including later visits | Your chosen provider | Our server, then a model provider |
| Text in a region you marked | Clicking that region's translate button | Same | Same |
| The paragraph under your mouse pointer | Hover translation: tapping the configured key on its own (Alt / Option by default) | Same | Same |
| Text typed into the translation panel | Clicking Translate | Same | Same |
| Recognized video caption text | With experimental live video captions on | Same | Same |
| Speech text recognized from a video you translate, and the video's title | Choosing “Translate this video” (or the Translate video button on TikTok) | Same | Same |
| Subtitle text of an online video where you turn on bilingual subtitles | Turning on bilingual subtitles from the player, the toolbar popup or the context menu; sent in batches as the video plays | Same | Same |
| The audio of a video you translate | “Translate this video” when your provider is ChatGPT with your own key | OpenAI, for speech transcription | Not sent |
| Text extracted from a PDF you translate | Using “Translate entire PDF”, or opening a file on the PDF translation page | Same | Same |
| The article text for bilingual reading (cleaned-up paragraphs, captions and table text) | Choosing “Read this article bilingually” | Same | Same |
| Wording preferences relevant to the text being translated (source terms and the renderings you chose) | Translating text that contains those terms, sent along with the translation request | Same | Same (used only for that request, not stored) |
| The paragraph, its translation and the part you selected, when asking for other wordings | Clicking a word in a translation to see alternatives | Your chosen provider (DeepL does not offer this) | Our server, then a model provider |
| The image you choose to translate | Image translation | Your chosen vision provider | Our server, then DeepSeek |
| The part of a screenshot you selected | Clicking Translate in screenshot translation | Your chosen vision provider | Our server, then DeepSeek |
| A translation you have read aloud | Clicking the speaker button in the translation panel, with read-aloud turned on | Your chosen speech platform (see Read-aloud below) | Not sent (read-aloud only uses your own speech-platform key) |

With your own key you can use **OpenAI (ChatGPT)**, **DeepSeek**, or **DeepL**; requests go to `https://api.openai.com`, `https://api.deepseek.com`, and `https://api-free.deepl.com` (or `https://api.deepl.com` for a paid DeepL key).

Credit translation requests go to `https://app.huaci.app`, which forwards them to **DeepSeek**; when DeepSeek is unavailable, text translation uses the same model on **Fireworks AI** (US region) instead. Image recognition uses DeepSeek Flash. Images, recognized text and translations stay in memory only while the request is processed and are never written to a database or log.

How these providers handle what they receive is governed by their own privacy policies:

- OpenAI: [openai.com/policies/privacy-policy](https://openai.com/policies/privacy-policy)
- DeepSeek: [platform.deepseek.com/downloads](https://platform.deepseek.com/downloads/DeepSeek%20Privacy%20Policy.html)
- DeepL: [deepl.com/en/privacy](https://www.deepl.com/en/privacy)
- Fireworks AI: [fireworks.ai/privacy-policy](https://fireworks.ai/privacy-policy)

**Never sent**: page content you did not ask to translate, browsing history, cookies, or form data. Automatic website translation runs only on websites you explicitly enable.

### Local translation

Local translation uses the browser’s built-in model. Language packs are downloaded and managed by the browser; once downloaded, text can be translated offline. Original text, translations and wording preferences are not sent to us or a translation provider, and no hosted usage record is created. Local translation supports text only, without image recognition or alternative wordings.

### Automatic website translation

Only after you enable “Translate this website” does the extension automatically translate text near the viewport on that website, including on later visits, until you disable it. Repeated text on the same page reuses its translation. The website list and dedicated provider choice stay on your device. Local translation sends no text; bring-your-own-key and credit modes send text as listed above, with confirmation before first enabling a paid provider.

### Audio processing for experimental video captions

Video captions are off by default. When enabled, speech from the current tab is recognized on your device by default, which may require a browser language pack. Only if you explicitly select cloud recognition is audio sent to your browser's speech recognition service: Google in Chrome ([Google Privacy Policy](https://policies.google.com/privacy)), or Microsoft Azure in Microsoft Edge ([Microsoft Privacy Statement](https://privacy.microsoft.com/privacystatement)). Local recognition is available only in supported browser versions and languages; the extension does not silently switch to cloud recognition. Recognized caption text is then sent to your chosen translation provider or our server according to the translation mode. We do not receive or store video or audio, and do not offer hosted audio or video transcription.

### Whole-video translation

When you choose “Translate this video” on a video (or, on TikTok, the Translate video button or the toolbar popup), the extension downloads that video file from the address the page gives it, without cookies or referrer information, and decodes it on your device (up to 100 MB and 10 minutes). TikTok serves its video files only to its own pages, so on TikTok the file is downloaded by a script running in that TikTok page, with the page's own identity; TikTok's cookies are sent only to TikTok. Speech is recognized on your device by the browser's built-in speech recognition, which may require downloading a language pack. If your translation provider is ChatGPT with your own key, the audio is instead sent to OpenAI for transcription (`whisper-1`, at the API base URL you configured). The recognized text and the video's title are then sent to your translation provider or our server according to the translation mode, as listed above. The video file and its bilingual subtitles, including subtitles you edit, are saved on your device (see below) so you can watch them again on the Video translation page; they are never uploaded. Videos translated in incognito windows are not saved. We do not receive or store video or audio.

### Bilingual subtitles for online videos

When you turn on bilingual subtitles with the button in the YouTube, Bilibili, Netflix, Coursera, Udemy or TED player or in the toolbar popup, or choose “Translate this video” on a video that has subtitle tracks, the extension reads the subtitle tracks the video page already provides (including auto-generated captions). It does not download the video file or recognize speech. On those six sites, the subtitles are read by a script running in that page with the page's own identity, requesting only that platform's subtitle addresses; on other sites, only subtitle tracks the browser has already loaded for the page are read. Subtitle text is sent in batches as the video plays (about three minutes ahead of the current position) to your translation provider or our server according to the translation mode, as listed above. Nothing is saved to the Video translation page, and we do not receive video or audio.

### Screenshot translation

When you choose “Screenshot translation” in the page's right-click menu, the extension captures the visible area of the current tab and shows it on that page so you can select a region and add annotations. The screenshot and annotations are processed only on your device: they are not saved or uploaded, and they are discarded when you close the screenshot. Only when you click Translate is the selected part of the screenshot sent to the vision provider or our server according to the translation mode, as listed above. Download and Copy create the image on your device.

### Whole-PDF translation

When you choose “Translate entire PDF” in your browser's built-in PDF viewer, the extension reads the PDF open in that tab again from the same site, using the browser cache and that site's own cookies just as the viewer did. You can also choose or drop a file onto the PDF translation page. The file is opened and rendered on your device and is never uploaded to us or to a provider; only the text extracted from it is sent, in batches, as listed in the table above. The file and its translations are saved on your device (see below), so you can reopen it from the list on the PDF translation page, or drop the same file in again, without translating it again; PDFs opened from incognito windows are not saved. “Download PDF” uses your browser's print dialog, and the file is saved wherever you choose.

### Bilingual reading

Only when you choose “Read this article bilingually” on a page does the extension run its detection script there: it finds the title and body in a copy of the page, drops navigation, ads and recommendation modules, and turns the article into plain-text paragraphs; the page itself is not changed. Only that cleaned-up text (including captions and table text) is sent, in batches, as listed in the table above. Images on the reading page are loaded by your browser directly from the original site, without referrer information. The detected article is kept in the browser's session storage and cleared when you close the browser; articles you choose to save are kept on your device with their translations (see below) and are never uploaded.

### Other wordings and wording preferences

When you click a word in a translation to see other wordings, that paragraph's original text, its translation and the part you selected are sent to your chosen provider, just like translating the paragraph again. Wordings you choose are saved on your device as wording preferences; when text you translate later contains the same source term, the relevant entries (up to 20) are sent along with the translation request so the translation follows your wording. With credit translation, our server uses them only for that request and does not store them. You can view, delete or clear your wording preferences on the options page.

### Read-aloud

Read-aloud is off by default. After you turn on “Read aloud” in the options page and enter your own speech-platform key, a speaker button appears next to the translation in the translation panel. Only when you click it does the extension send that translation (up to 5,000 characters) directly from your browser to the speech platform you chose: MiniMax (`api.minimax.io`, or `api.minimaxi.com` for mainland China), ElevenLabs (`api.elevenlabs.io`), Google Gemini (`generativelanguage.googleapis.com`) or OpenAI (`api.openai.com`, or the API base URL you entered). These requests do not go through our server, use no credits, and are not counted in optional feature usage sharing; the generated audio is only played on that page and is not saved. Your speech-platform key and the voices you choose per language are stored only on your device. How these platforms handle the text they receive is governed by their own privacy policies.

### Account data

When you sign up or sign in, we keep:

- **Email and username**, for signing in, recovery, and contacting you. No name, avatar, or other profile data.
- **Sign-in methods**: with Google sign-in, only the Google account identifier and verified email.
- **Sessions and extension versions.** We record the session type and times. For the extension, we also record its public store ID, version and reported upgrades to measure release adoption and help with compatibility. We do not record device models, locations or fingerprints as part of the session.
- **Credits and subscription**: credit grants, deductions and refunds, subscription status, and order amount, currency, refund status, and billing country.

### Usage records

Each credit translation records the character count, credits charged, model and provider, input and output token counts, target and source language, latency, the outcome (success, failure, or rejection and why), and the **two-letter country code** supplied by our network provider. These records are used for billing, abuse prevention, and service statistics, and **contain no original text or translation**. You can see your own records under “Usage and credits” in your account.

Where available, hosted requests include the feature used. We aggregate existing request records by feature to understand usage and response times.

### Optional feature usage sharing

The extension options include a switch, **off by default**, called “Share feature usage”. Only if you turn it on does the extension send us daily counts of how you use **your own API key (ChatGPT, DeepSeek, DeepL) and local translation**, linked to your account: the date (your browser's local date), the feature (such as selection translation or bilingual reading), the provider, the number of calls and failures, plus the extension version and browser and operating-system type. It **does not include** original text, translations, URLs, languages, or models, and usage in incognito windows is not counted. The extension sends a summary of completed days once a day. Credit translation records are described above and are not affected by this switch.

We use these records to see which features people use and decide what to improve first, and keep them for 180 days. You can view or delete them under “Usage and credits” in your account; turning the switch off stops sending and clears any counts not yet sent from your device. On Firefox, turning it on also requires granting the “technical and interaction data” permission.

### Preventing repeated free-trial claims

The extension claims free credits once after installation. To stop the same network or browser from claiming repeatedly, we keep a **one-way keyed hash** of the network address (never the address itself; for IPv6 only the first 64 bits are used), and a **random marker cookie** set on `app.huaci.app` by the welcome page (only its hash is stored). We do not use device fingerprinting.

### Payments

Subscriptions are processed by **Creem** as the Merchant of Record, which handles payment, taxes, and receipts. Card and payment details go directly to Creem; **we never see or store them**. We keep only Creem's subscription and order identifiers, status, amount, currency, and billing country. Creem's handling of your data is governed by its own privacy policy ([creem.io/privacy](https://www.creem.io/privacy)).

### Cookies

- **Session**: an HttpOnly cookie on `app.huaci.app` that keeps you signed in on the web.
- **Preferences**: language and color scheme (`lang`, `theme`), shared by the website and your account.
- **Browser marker**: see “Preventing repeated free-trial claims” above.

No advertising or third-party analytics cookies.

### What stays on your machine

The following is stored on **your device** (`chrome.storage.local`; saved articles, translated videos and PDFs, and the translation cache in the extension's own IndexedDB) and is not synced through your Chrome account:

- **API key** (including speech-platform keys): used only to authenticate requests to the provider you chose; never sent to us
- **Extension sign-in token**: sent only to `app.huaci.app`, for credit translation and account status
- **Preferences**: target language, model, feature toggles, read-aloud voices
- **Automatic website translation**: enabled website domains and the dedicated provider choice
- **Region translation rules**: the “domain + CSS selector” entries you added
- **Wording preferences**: wordings you chose in translations (source terms and renderings); relevant entries are sent with translation requests, see above
- **Saved articles**: articles and translations you saved in bilingual reading; kept only on your device and deletable from the reading page's side panel
- **Translated videos**: video files and bilingual subtitles (including your edits) from whole-video translation, the 30 most recent and up to 500 MB in total; deletable on the Video translation page. Notices about finished translations are kept in the browser's session storage until you dismiss them or close the browser
- **Translated PDFs**: PDF files and their translations from whole-PDF translation, the 30 most recent and up to 500 MB in total; deletable on the PDF translation page
- **Translation cache**: translations and image-recognition results from your own API key (ChatGPT, DeepSeek, DeepL), stored encrypted; entries are looked up by a hash keyed with a local secret, and the original text is not stored. The same content is reused when you translate it again, entries unused for 30 days are deleted automatically, and you can turn it off or clear it in the options page. Credit translation and local translation don't use it
- **Pending feature usage counts**: only when you turn on “Share feature usage”, see above; cleared when you turn it off or sign out
- **Days of use**: dates on which you translated successfully with your own API key (last 60 days only), the first such date and the total number of days; used only to decide when the options page invites you to leave a store review, and never uploaded

You can clear all of it from the options page at any time (saved articles are deleted from the reading page's side panel, translated videos and PDFs from their own pages), or uninstall the extension (which removes it all).

### Retention and deletion

Account, credit, order, and usage records are kept until you delete your account; transaction records that the law requires us to keep (for example for tax) are kept as required. To export or delete your account and related data, email [support@huaci.app](mailto:support@huaci.app); we will act within 30 days.

### What we do not do

- Store the text you translate or its translation
- Use advertising or third-party analytics SDKs
- Sell or rent your data, or use it for advertising
- Train models on what you translate

All extension and server source code is public under GPL-3.0, so you can verify the above: [github.com/csswork/AiTranslation](https://github.com/csswork/AiTranslation).

### Permissions

| Permission | Why |
| --- | --- |
| `contextMenus` | Provide the translate entries in the right-click menu |
| `storage` | Save the settings and sign-in token above on your machine |
| `scripting` | After the extension is installed or updated, inject the translation script into pages that are already open; also inject on demand when you trigger a translation, including the article-detection script when you choose “Read this article bilingually” |
| `activeTab` | Act only on the tab you are working in; when you choose Screenshot translation, capture that tab's visible area |
| `tabCapture`, `offscreen` | `tabCapture` reads current-tab audio only when experimental live video captions are enabled; recognition is local by default, or sent to the browser speech service (Google in Chrome; Microsoft Azure in Edge) if you explicitly select cloud recognition. `offscreen` also decodes and recognizes video files on your device for whole-video translation |
| `sidePanel` | Show the extension's own pages (such as the translation panel) in the browser's side panel when you open it there; it does not read page content |
| Access to `api.openai.com`, `api.deepseek.com`, `api-free.deepl.com`, `api.deepl.com` | Send translation requests to the provider you selected when using your own key |
| Access to all sites (`<all_urls>`) | After the extension is installed or updated, inject the translation script into pages that are already open, so selection translation works without reloading the page. The script only provides translation controls and never scans, uploads or reports page content on its own. A custom API base URL you enter (a proxy or relay) is covered too, so no separate permission prompt appears; so are requests to the speech platform you choose for read-aloud |
| Content script on all sites | Users may select text or mark a translation region on any page. Content scripts provide the controls and only filter selections containing no letters. Hover translation reads the paragraph under the mouse pointer only when you tap the configured key on its own. In the browser's built-in PDF viewer they also detect the PDF so the “Translate entire PDF” entry can be shown, and read the file only after you choose that entry. On TikTok pages a script also shows the Translate video button and downloads the video file only after you click it (see whole-video translation). |

### Contact

For questions or data requests, email [support@huaci.app](mailto:support@huaci.app), or open an issue at [GitHub Issues](https://github.com/csswork/AiTranslation/issues).

---

## 中文

### 一句话概括

以下说明翻译、账户、点数与订阅服务的数据处理方式。

划词支持本机翻译、自带 Key 和点数翻译。**本机翻译**：文字只在设备上处理。**自带 Key**：你要翻译的内容直接发往你自己配置的 AI 平台，不经过我们。 **点数翻译**：内容经我们的服务器转给模型服务商完成翻译，服务器**不保存原文和译文**。 账户、计费与防滥用只保留运行所必需的数据，不用于广告，也不出售。

### 翻译时会发送的内容

你主动翻译或启用某个网站的自动翻译后，在线翻译模式会通过 HTTPS 发送以下内容；本机文字翻译不发送这些内容：

| 内容 | 发送时机 | 自带 Key 时发往 | 点数翻译时发往 |
| --- | --- | --- | --- |
| 你选中的文字 | 使用划词翻译时 | 你选择的平台 | 我们的服务器，再转给模型服务商 |
| 开着整站翻译的网站上，视口附近的文字 | 开启后及以后访问该网站时自动翻译 | 你选择的平台 | 我们的服务器，再转给模型服务商 |
| 你指定区域内的文字 | 点击区域上的翻译按钮时 | 同上 | 同上 |
| 鼠标所在的那一段文字 | 悬停翻译：单独轻点设定的按键（默认 Alt / Option）时 | 同上 | 同上 |
| 你在翻译面板输入的文字 | 点击翻译时 | 同上 | 同上 |
| 视频字幕的识别文字 | 开启实验视频实时字幕时 | 同上 | 同上 |
| 你翻译的视频里识别出的文字，以及视频标题 | 选择「翻译这个视频」（或 TikTok 上的「翻译视频」按钮）时 | 同上 | 同上 |
| 你开启双语字幕的在线视频的字幕文字 | 在播放器、扩展弹窗或右键开启在线视频双语字幕时，随播放进度分批发送 | 同上 | 同上 |
| 你翻译的视频的声音 | 翻译平台是 ChatGPT（自带 Key）时选择「翻译这个视频」 | OpenAI，用于语音转写 | 不发送 |
| 你翻译的 PDF 中提取的文字 | 使用「翻译整个 PDF」，或在 PDF 翻译页打开文件时 | 同上 | 同上 |
| 你打开双语阅读的文章正文（整理后的文字、图注与表格文字） | 使用「双语阅读这篇文章」时 | 同上 | 同上 |
| 与待翻译文字相关的用词偏好（原文词语与你选的译法） | 翻译含有这些词语的文字时，随翻译请求一并发送 | 同上 | 同上（只用于这次翻译，不保存） |
| 要换说法的那一段原文、译文与选中的部分 | 在译文里点词查看其他译法时 | 你选择的平台（DeepL 不提供此功能） | 我们的服务器，再转给模型服务商 |
| 你选择翻译的图片 | 使用图片翻译时 | 你选择的视觉平台 | 我们的服务器，再转给 DeepSeek |
| 截图翻译里你框选的那部分截图 | 在截图翻译里点「翻译」时 | 你选择的视觉平台 | 我们的服务器，再转给 DeepSeek |
| 要朗读的译文 | 开启语音朗读后，在翻译面板点朗读按钮时 | 你选择的语音平台（见下文「语音朗读」） | 不发送（朗读只用你自己的语音平台 Key） |

自带 Key 可选 **OpenAI（ChatGPT）**、**DeepSeek** 与 **DeepL**，请求分别发往 `https://api.openai.com`、`https://api.deepseek.com`， 以及 DeepL 的 `https://api-free.deepl.com`（付费 Key 为 `https://api.deepl.com`）。

点数翻译的请求发往 `https://app.huaci.app`，由服务器转给 **DeepSeek**；DeepSeek 暂时不可用时，文字翻译改用 **Fireworks AI**（美国节点）上的同款模型。图片识别使用 DeepSeek Flash。图片、识别文字与译文只在处理请求时短暂停留在内存里，不写入数据库或日志。

这些平台如何处理收到的内容，适用它们各自的隐私政策：

- OpenAI：[openai.com/policies/privacy-policy](https://openai.com/policies/privacy-policy)
- DeepSeek：[platform.deepseek.com/downloads](https://platform.deepseek.com/downloads/DeepSeek%20Privacy%20Policy.html)
- DeepL：[deepl.com/en/privacy](https://www.deepl.com/en/privacy)
- Fireworks AI：[fireworks.ai/privacy-policy](https://fireworks.ai/privacy-policy)

**不会发送**：你没有主动翻译的页面内容、浏览历史、Cookie、表单数据。只在你明确启用的网站上自动翻译。

### 本机翻译

本机翻译使用浏览器内置模型。语言包由浏览器下载和管理，下载完成后可离线翻译文字；原文、译文和用词偏好不发给我们或翻译平台，不产生托管用量记录。本机翻译只处理文字，不支持图片识别和点词换说法。

### 整站自动翻译

只有你右键勾选「翻译这个网站」后，该网站视口附近的文字才会自动翻译；以后访问同一网站继续生效，直到取消勾选。相同文字在同一页面复用译文。网站名单和专用平台选择只存本机；使用本机翻译时文字不上传，使用自带 Key 或点数翻译时按上表发送，首次启用收费平台会先确认。

### 实验视频字幕的声音处理

视频字幕默认关闭。开启后，默认在本机识别当前标签页的声音，可能需要下载浏览器语言包；只有你主动选择「改用云端识别」时，声音才会发送到浏览器的语音识别服务：Chrome 使用 Google（[Google 隐私政策](https://policies.google.com/privacy)），Microsoft Edge 使用 Microsoft Azure（[Microsoft 隐私声明](https://privacy.microsoft.com/privacystatement)）。本机识别仅适用于受支持的浏览器版本和语言；扩展不会自动切换到云端识别。识别后的字幕文字再按所选翻译模式发送给翻译平台或我们的服务器。我们不接收或保存视频、音频，不提供托管音视频转写。

### 整份视频翻译

你在视频上选择「翻译这个视频」（在 TikTok 上是视频右上角的「翻译视频」按钮或扩展图标弹窗）时，扩展会从网页给出的地址下载这个视频文件，不附带 Cookie 和来源页面信息，并在你的设备上解码（不超过 100 MB、10 分钟）。TikTok 只把视频文件提供给它自己的页面，所以在 TikTok 上由运行在该 TikTok 页面里的脚本用页面自己的身份下载，TikTok 的 Cookie 只发给 TikTok。语音默认由浏览器内置的语音识别在本机识别，可能需要先下载语言包；如果翻译平台是 ChatGPT（自带 Key），声音会改为发给 OpenAI 转写（`whisper-1`，发往你配置的接口地址）。识别出的文字与视频标题再按所选翻译模式发给翻译平台或我们的服务器，见上表。视频文件与双语字幕（包括你修改过的字幕）保存在本机（见下文），可以在「视频翻译」页重新观看，不会上传；无痕窗口里翻译的视频不保存。我们不接收或保存视频、音频。

### 在线视频双语字幕

你在 YouTube、Bilibili、Netflix、Coursera、Udemy 或 TED 的播放器上点双语字幕按钮、在扩展图标弹窗里开启，或在带字幕轨的视频上选择「翻译这个视频」时，扩展读取视频页面已经提供的字幕轨（含平台自动生成的字幕），不下载视频文件，也不识别声音。在这 6 个网站上，字幕由运行在该页面里的脚本用页面自己的身份读取，只请求该平台的字幕地址；在其他网站上，只读取浏览器已经为页面加载好的字幕轨。字幕文字随播放进度分批（当前位置往后约 3 分钟）按所选翻译模式发给翻译平台或我们的服务器，见上表；不保存到「视频翻译」页，我们不接收视频或音频。

### 截图翻译

你在网页右键菜单里选择「截图翻译」时，扩展截下当前标签页的可见区域，在这个页面上显示，供你框选和加标注。截图与标注只在你的设备上处理：不保存、不上传，关掉截图就丢弃。只有你点「翻译」时，框选的那部分截图才按所选翻译模式发给视觉平台或我们的服务器，见上表。「下载」与「复制」都在本机生成图片。

### 整份 PDF 翻译

你在浏览器内置 PDF 阅读器里选择「翻译整个 PDF」时，扩展会从同一网站重新读取该标签页里打开的 PDF，和阅读器一样使用浏览器缓存与该网站自己的 Cookie；你也可以在 PDF 翻译页选择或拖入文件。文件只在你的设备上解析和显示，不会上传给我们或翻译平台；只有从中提取的文字会按上表分批发送。文件连同译文保存在本机（见下文），之后可以从 PDF 翻译页的列表重新打开，或再次拖入同一个文件，都不用重新翻译；从无痕窗口打开的 PDF 不保存。「下载 PDF」通过浏览器的打印窗口生成，文件保存在你选择的位置。

### 双语阅读

只有你在网页上选择「双语阅读这篇文章」时，扩展才在这个页面上运行识别脚本：在页面的副本上找出标题和正文，去掉导航、广告和推荐模块，整理成纯文字段落；原网页不会被改动。只有整理后的文字（含图注、表格文字）会按上表分批发送。阅读页里的图片由你的浏览器直接从原网站加载，不附带来源页面信息。识别出的文章暂存在浏览器的会话存储里，关闭浏览器后清除；你点「保存」的文章连同译文保存在本机（见下文），不会上传。

### 换说法与用词偏好

在译文里点一个词查看其他译法时，会把这一段的原文、译文和你选中的部分发给所选平台，与重新翻译这一段相同。你换过的说法会作为用词偏好保存在本机；之后要翻译的文字里出现相同的原文词语时，相关条目（最多 20 条）会随翻译请求一并发送，让译文沿用你的说法。点数翻译时，我们的服务器只把它们用于这次请求，不保存。你可以在设置页查看、删除或清空用词偏好。

### 语音朗读

语音朗读默认关闭。你在设置页打开「语音朗读」并填入自己的语音平台 Key 后，翻译面板的译文旁会出现朗读按钮；只有你点它时，扩展才把这段译文（最多 5000 字）从浏览器直接发给你选择的语音平台：MiniMax（`api.minimax.io`，中国大陆版为 `api.minimaxi.com`）、ElevenLabs（`api.elevenlabs.io`）、Google Gemini（`generativelanguage.googleapis.com`）或 OpenAI（`api.openai.com`，或你填写的接口地址）。请求不经过我们的服务器，不扣点数，也不计入自愿分享的使用记录；生成的语音只在当前页面里播放，不保存。语音平台的 Key 和你按语言选的音色只存在本机。这些平台如何处理收到的文字，适用它们各自的隐私政策。

### 账户数据

注册或登录后，我们保存：

- **邮箱与用户名**——用于登录、找回和联系你。不保存姓名、头像或其他资料。
- **登录方式**——用 Google 登录时只保存 Google 账户的标识与已验证的邮箱。
- **登录会话与扩展版本**。我们记录会话类型和时间。扩展会话还记录公开的商店扩展 ID、版本和上报的升级，用于了解版本更新进度和排查兼容问题。会话不记录设备型号、位置或设备指纹。
- **点数与订阅**——点数的发放、扣除与返还记录，订阅状态，以及订单的金额、币种、退款状态和账单国家。

### 使用记录

每次点数翻译会记录：字数、扣除的点数、模型与服务商、输入和输出的 token 数、目标语言与源语言、耗时、结果（成功、失败或被拒绝及原因）， 以及由网络服务商提供的**两位国家代码**。这些记录用于计费、防止滥用和服务统计，**不包含原文或译文**。 你可以在用户中心的「用量与点数」里查看自己的记录。

托管请求可包含功能类别。我们按功能汇总已有请求记录，了解使用情况和响应速度。

### 自愿分享的功能使用情况

扩展设置里有一个默认关闭的开关「分享功能使用情况」。只有你打开它，扩展才会把**你自己的 API Key（ChatGPT、DeepSeek、DeepL）和本机翻译**的使用次数按天汇总发给我们，并与你的账户关联：日期（你浏览器的本地日期）、功能（如划词翻译、双语阅读）、平台、调用次数和失败次数，以及扩展版本、浏览器与系统类型。**不包含**原文、译文、网址、语言或模型，无痕窗口里的使用不计。扩展每天发送一次已结束日子的汇总。点数翻译的使用记录见上文，不受这个开关影响。

这些记录用于了解哪些功能有人在用、决定先改进什么，保存 180 天。你可以在用户中心的「用量与点数」查看或删除；关闭开关后不再发送，本机尚未发送的记录随之清空。在 Firefox 中开启时还需要授予「技术与交互数据」权限。

### 免费试用的防重复领取

安装扩展后会自动领取一次免费点数。为防止同一网络或同一浏览器反复领取，我们保存：网络地址经加密处理后的**不可还原摘要**（不保存地址本身，IPv6 只取前 64 位）， 以及欢迎页在 `app.huaci.app` 上写入的一个**随机标记 Cookie**（数据库里只存它的摘要）。我们不使用设备指纹。

### 付款

订阅付款由 **Creem** 作为经销商（Merchant of Record）处理，包括收款、税费与收据。银行卡等支付信息直接提交给 Creem，**我们看不到也不保存**。 我们只保存 Creem 提供的订阅与订单编号、状态、金额、币种和账单国家。Creem 如何处理你的数据，适用其隐私政策（[creem.io/privacy](https://www.creem.io/privacy)）。

### Cookie

- **登录会话**——`app.huaci.app` 上的 HttpOnly Cookie，用于保持网页登录。
- **偏好**——语言与配色（`lang`、`theme`），官网与用户中心共用。
- **浏览器标记**——见上文「免费试用的防重复领取」。

没有广告 Cookie，也没有第三方统计 Cookie。

### 只保存在你本机的内容

以下数据保存在**你这台设备上**（`chrome.storage.local`；保存的文章、翻好的视频与 PDF、译文缓存在扩展自己的 IndexedDB 里），不走 Chrome 账号同步：

- **API Key**（含语音平台的 Key）——仅用于在请求头中向你选择的平台鉴权，不会发给我们
- **扩展的登录令牌**——仅发给 `app.huaci.app`，用于点数翻译与账户状态
- **偏好设置**——目标语言、使用的模型、各项开关、朗读音色
- **整站翻译**：启用的网站域名与专用平台选择
- **区域翻译规则**：你手动添加的「域名 + CSS 选择器」
- **用词偏好**——你在译文里换过的说法（原文词语与译法）；翻译时相关条目随请求发送，见上文
- **保存的文章**——你在双语阅读里保存的文章与译文，只在本机，可在阅读页右侧删除
- **翻好的视频**——整份视频翻译的视频文件与双语字幕（含你的修改），只留最近 30 个、合计不超过 500 MB，可在「视频翻译」页删除。翻译完成的提示暂存在浏览器的会话存储里，关掉提示或关闭浏览器后清除
- **翻好的 PDF**——整份 PDF 翻译的 PDF 文件与译文，只留最近 30 个、合计不超过 500 MB，可在 PDF 翻译页删除
- **译文缓存**——用自己的 API Key（ChatGPT、DeepSeek、DeepL）得到的译文与识图结果，加密保存；按带本机密钥的摘要查找，不保存原文。同样的内容再翻译时直接使用，30 天没用到自动删除，可在设置页关闭或清除。点数翻译和本机翻译不使用
- **待发送的功能使用计数**——只在你开启「分享功能使用情况」后存在，见上文；关闭开关或退出登录时清空
- **使用天数**——用自己的 API Key 成功翻译过的日期（只留最近 60 天）、首次使用日期和累计天数，只用来决定何时在设置页邀请你去商店评价，不上传

你可以随时在设置页清空这些数据（保存的文章在阅读页右侧删除，翻好的视频与 PDF 在各自的页面删除），或直接卸载扩展（卸载会一并删除）。

### 保存期限与删除

账户、点数、订单与使用记录保存到你删除账户为止；法律要求保留的交易记录（例如税务）会按要求保留。 如需导出或删除你的账户及相关数据，请发邮件到 [support@huaci.app](mailto:support@huaci.app)，我们会在 30 天内处理。

### 我们不做的事

- 不保存你翻译的原文和译文
- 不使用广告或第三方统计 SDK
- 不出售、不出租你的数据，也不用于广告
- 不用你的翻译内容训练模型

扩展与服务端的全部源代码以 GPL-3.0 公开，可自行核实： [github.com/csswork/AiTranslation](https://github.com/csswork/AiTranslation)。

### 权限说明

| 权限 | 用途 |
| --- | --- |
| `contextMenus` | 在右键菜单提供翻译入口 |
| `storage` | 在本机保存上述设置与登录令牌 |
| `scripting` | 安装或更新扩展后，向已经打开的网页补注入翻译脚本；你触发翻译时也会按需注入，包括选择「双语阅读这篇文章」时识别正文的脚本 |
| `activeTab` | 仅作用于你当前操作的那个标签页；选择「截图翻译」时截下这个标签页的可见区域 |
| `tabCapture`、`offscreen` | `tabCapture` 仅在你开启实验视频实时字幕时读取当前标签页的声音；默认本机识别，主动选择云端识别时发给浏览器语音服务（Chrome 为 Google，Edge 为 Microsoft Azure）。`offscreen` 还用于整份视频翻译时在本机解码和识别视频文件 |
| `sidePanel` | 在你打开浏览器侧边栏时显示扩展自己的页面（如翻译面板），不读取网页内容 |
| 访问 `api.openai.com`、`api.deepseek.com`、`api-free.deepl.com`、`api.deepl.com` | 自带 Key 时向你选定的平台发送翻译请求 |
| 访问所有网站（`<all_urls>`） | 安装或更新扩展后，向已经打开的网页补注入翻译脚本，不用刷新页面就能划词翻译。脚本只提供翻译入口，不会自行扫描、上传或上报页面内容。你填写的自定义接口地址（代理或中转）也在此范围内，不再单独弹出授权；朗读时请求你选择的语音平台同样如此 |
| 内容脚本匹配所有网站 | 用户可能在任意网页选中文字或指定翻译区域；内容脚本提供翻译入口，仅过滤不含文字的选区。悬停翻译只在你单独轻点设定的按键时读取鼠标所在的那一段。在浏览器内置 PDF 阅读器里还会识别 PDF，以显示「翻译整个 PDF」入口，只有你选择该入口后才读取文件。在 TikTok 页面上还会显示「翻译视频」按钮，只有你点击后才下载视频文件（见整份视频翻译） |

### 联系方式

有任何疑问或数据请求，请发邮件到 [support@huaci.app](mailto:support@huaci.app)， 或在 [GitHub Issues](https://github.com/csswork/AiTranslation/issues) 提出。
