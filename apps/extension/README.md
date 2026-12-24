# Huaci – AI Translator & Bilingual Reader

划词 – AI 翻译与双语阅读（formerly “AI 划词翻译 / AI Translator”; renamed in 2.2.0, same extension IDs and store listings).

A Chrome, Edge and Firefox extension for bilingual reading and translating selected text, websites, images, screenshots, whole PDF documents and videos. Use free on-device text translation where supported, hosted credits, or your own OpenAI, DeepSeek or DeepL API key. Released versions and their changes are listed in the [changelog](https://huaci.app/en/changelog.html).

- **Hover translation:** rest the pointer on a paragraph and tap Alt (Option on Mac) on its own; the translation appears below that paragraph, and another tap collapses it. Settings can change the key to Ctrl or Shift, or turn it off. See [hover translation](../../docs/extension/hover-translation.md).
- **Full video translation:** right-click a web video → *Translate this video*. The extension downloads the file (up to 100 MB and 10 minutes), recognizes the speech on the device, or through OpenAI when ChatGPT is the provider, then translates the whole transcript and shows bilingual subtitles on the video. On TikTok, use the button on the video. Not available in Firefox. See [full video translation](../../docs/extension/video-file-translation.md).
- **Read aloud:** off by default. With your own MiniMax, ElevenLabs or Google Gemini key, the translation panel reads translations aloud and remembers a voice per language. See [read aloud](../../docs/extension/read-aloud.md).
- **Online streaming bilingual subtitles:** directly reads existing subtitle tracks (including auto-generated captions) on **YouTube, Bilibili, Netflix, Coursera, Udemy, TED** and any site using standard HTML5 `<track>` / WebVTT. Translates batches ahead of playback time for zero-lag synced bilingual captions, supports track switching, display modes (bilingual / translation / original), font sizing, and click-a-word alternatives (`word-picker.js`). Works across Chrome, Edge and Firefox without extra permissions. See [stream subtitles](../../docs/extension/stream-subtitles.md).
- **Screenshot translation:** right-click a page → *Screenshot translation*. The visible area freezes; drag to select a region (or capture the whole window) and edit it in place — move or resize the selection at any time, add rectangle, circle, arrow, line and pen annotations, click *Translate* to recognize and translate the text in the selection (only when clicked), then download a PNG or copy to the clipboard. Captured with `chrome.tabs.captureVisibleTab`; nothing leaves the device unless you translate. See [screenshot translation](../../docs/extension/screenshot-translation.md).
- **Translation cache:** results from your own API key and DeepL are encrypted and kept on this device, so repeated text is shown without another request. Covers selection, region, website, bilingual reading, whole-PDF, image and alternative-wording translation; changing language, model, style or wording preferences translates again, and **Retranslate** bypasses it. Manage or clear it in Settings; hosted credits and local translation do not use it. See [local cache](../../docs/extension/local-cache.md).
- **Local translation:** download browser-managed language packs in Settings, then translate text offline without a key, credits or uploading text. Available only when the browser provides the Translator API. Image recognition and alternative wordings are unavailable in this mode. See [local translation](../../docs/extension/local-translation.md).
- **Automatic website translation:** enable “Translate this website” in the context menu to translate text near the viewport, including future visits. Disable it to restore the original. A separate provider can be chosen; paid providers require confirmation on first use. See [website translation](../../docs/extension/site-translation.md).
- **Image editing:** translated passages follow the shape, font size, alignment and background color of the original text. Edit, move or retranslate individual passages, optionally translate sound effects, and keep the edits in exported images.

- **24 language choices throughout the extension:** Simplified Chinese, Traditional Chinese, English, Spanish, Portuguese (Brazil), French, German, Italian, Dutch, Russian, Ukrainian, Polish, Turkish, Arabic, Hebrew, Persian, Hindi, Bengali, Urdu, Indonesian, Vietnamese, Thai, Japanese and Korean.
- **Independent preferences:** interface language, default translation target, and source language are separate. A new installation chooses its default target from Chrome's language; upgrades preserve the existing target and API configuration.
- **Translate any script**, including Chinese and mixed-language text. Only selections containing no letters are filtered out. Simplified ↔ Traditional conversion remains available.
- **Temporary target changes:** the selection popup retranslates the original text. Its star button explicitly saves the current target as the default. The text panel remembers its own source/target choices, and swaps only when a source has been selected.
- **Images:** changing the target reuses recognized source text; changing the image clears that cache.
- **Whole PDFs:** in Chrome's built-in PDF viewer, right-click with nothing selected → **Translate entire PDF** opens a translation page next to the PDF (or drop any PDF file onto that page). Translations are laid over the original positions, so layout, figures and tables stay in place; view side by side, translation only or original only, and save the result through the print dialog (**Save as PDF**). See [PDF translation](../../docs/extension/pdf-translation.md).
- **Better wording:** in the reading page, selection popup, translation panel and PDF page, click a word in the translation (or drag over a few words) to see alternative renderings, or type your own. Replacements are remembered as wording preferences on this device (for example 功能 → *feature*) and applied to later translations that contain the same source term; manage them in Settings. See [alternatives and wording preferences](../../docs/extension/word-alternatives.md).
- **Bilingual reading:** on an ordinary web page, right-click with nothing selected → **Read this article bilingually**. A scan animation runs over the page while the article's title and body are detected (Mozilla Readability, on the device), then a clean reading page opens next to the tab with each original paragraph aligned beside its translation. Ad placeholders and sponsored modules are stripped before the article is detected. Switch between side by side, stacked, translation only and original only; light, dark or follow-system appearance, color palette, font, size, line height, width and dimming are adjustable and remembered. **Save** keeps the article with its translation in this browser (IndexedDB); saved articles are listed in a drawer on the right, open without translating again, and can be deleted. See [bilingual reading](../../docs/extension/reader.md).
- **Regions:** translation uses a fixed target for all batches, preserves originals, and supports restoring the source. Failed batches restore completed portions rather than leaving mixed languages.
- **RTL:** Arabic, Hebrew, Persian and Urdu interfaces use right-to-left layout. Original and translated text have independent direction; opening an overlay does not change the host page's direction.
- **Provider capabilities:** DeepL language support is checked against the configured API. Unsupported pairs return an error without switching to a different language. Vision requires a vision-capable provider/model.

## Install

1. Open `chrome://extensions/`
2. Turn on **Developer mode** (top right)
3. Click **Load unpacked** and select `apps/extension` inside the repository

The options page opens automatically on first install.

Install from the [Chrome Web Store](https://chromewebstore.google.com/detail/ai-translator/hogimafgjmlpdlnepojgigjkhaccbcbj), [Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/mojcgjimlkkbohomcijkmoefpeekmohe) or [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/huaci-ai-translator/) (desktop Firefox 142 or later). `npm run package:edge` and `npm run package:firefox` build separate production ZIPs. See [Edge release](../../docs/extension/edge-release.md) and [Firefox release](../../docs/extension/firefox-release.md) for publishing, browser validation and Firefox feature differences. Loading this source directory directly continues to use local development services.

## Configure

Choose local translation and download a language pair where supported, use the hosted trial, or configure one of these providers with your own key:

| Provider | Get a key | Default model | Base URL |
| --- | --- | --- | --- |
| ChatGPT | <https://platform.openai.com/api-keys> | `gpt-5.6-luna` | `https://api.openai.com/v1` |
| DeepSeek | <https://platform.deepseek.com/api_keys> | `deepseek-flash` | `https://api.deepseek.com` |
| DeepL | <https://www.deepl.com/pro-api> | — (no model choice) | Chosen from the key: `https://api-free.deepl.com` for Free keys ending in `:fx`, otherwise `https://api.deepl.com` |

ChatGPT and DeepSeek default to the cheapest tier available, since translation is a high-frequency, short-input task. The model field also suggests `gpt-5.6-terra` / `gpt-5.6-sol` / `gpt-6-astra` and `deepseek-v4-pro`, and accepts any model name the provider supports. Hit **测试连接** ("Test connection") to verify.

Choose your interface language and default translation target independently, then configure streaming and source-text visibility. Video speech recognition has its own source-language setting and checks device support; the experimental feature remains off by default.

### Account and credits (hosted mode)

Accounts, hosted trials and subscriptions are available at `app.huaci.app`; bring-your-own-key providers remain available.

Besides bring-your-own-key, the first provider is **点数翻译** (credit translation), which needs no API key. New installs use it by default.

- **Guest trial**: right after install, the service worker silently claims a guest session with free credits (`POST /api/extension/guest`). It then opens the account site's welcome page, which recognizes a reinstall in the same browser. Translation works immediately, with no sign-up. If the account service is unreachable at install time, the options page shows the old welcome with both paths, and the first credit translation claims the guest session later.
- **Credits and subscription**: when the free credits run out, guests are asked to register, which gives more credits and moves the remaining guest credits over. Registered users are asked to subscribe. Subscribers see **Unlimited** instead of a balance.

- **Environment**: the packager marks `src/lib/env.js` as production in its temporary staging directory, so store ZIPs use `https://app.huaci.app` and `https://huaci.app` without depending on `update_url`. Unpacked source uses `http://localhost:8787` (`npm run dev:backend`) and `http://localhost:8788` (`npm run dev:web`); the options footer shows a `DEV · localhost:8787` badge. All external addresses come from this file.
- **Dev tools**: unpacked builds show a dashed “开发工具” panel at the bottom of the options page (`src/options/dev-tools.js`; store builds render nothing). It shows the locally stored account state: session type, whether a guest trial was already claimed (`guestClaimed`, which is kept permanently so the extension never re-claims on its own), onboarding state, and the cached balance. It can clear that state, or clear it and simulate a fresh install, which claims a guest trial and opens the welcome page. The server still applies its own per-network limit and the welcome page's browser marker.
- **Sign-in** opens the account site's authorization page in a new tab in the current window. It does not use `launchWebAuthFlow`, which opens a separate window. After approval the site redirects to the extension's own `src/auth/callback.html` with a one-time code. That page is the only web-accessible resource, and only for the account origins. It hands its URL to the service worker. The worker checks `state` and exchanges the code with the PKCE verifier for an extension session token, stored in `chrome.storage.local` only. The verifier waits in `chrome.storage.session`. The worker then switches back to the tab that started sign-in and closes the callback tab; started from the popup, the callback tab becomes the options page.
- **Status**: account type (guest or registered), username, credit balance, subscription and the sign-up bonus are cached as `accountStatus`. The options page and toolbar popup listen for storage changes, so balance updates after every hosted translation; the options page also refreshes when it is opened or becomes visible. An expired or revoked session returns to signed-out.
- **Web sign-out**: the backend links each member extension session to the web session that authorized it (including a guest converted during web sign-in). Signing out of that web session revokes its extension sessions, while other browsers stay signed in. A dedicated content script requests a status refresh after navigation, restored pages, or returning to the account page. Both the script and worker check the full origin: unpacked builds accept only `http://localhost:8787`, store builds only `https://app.huaci.app`; the website port, admin origin, subframes, and the other environment are ignored. Pages send no tokens or account data; the worker reads the actual status from the backend.
- **Billing** is enforced by the server: exactly 1 credit per 500 Unicode code points, with no minimum per request or rounding during billing; failed translations are refunded exactly, and subscribers are not charged. The server stores integer units (1 character = 1 unit), while balances, bonuses and usage display two decimal places. API credit values are display strings; use `credits.available` to determine whether any quota remains, even if the displayed balance is `0.00`. The client never computes charges or quota. The conversion rate is internal and no longer included in `/me`. Hosted mode covers text (selection, text panel, regions, whole PDFs, recognized captions) and image recognition/translation; it does not provide hosted audio or video transcription. See [credit accounting](../../docs/backend/credit-accounting.md).
- Hosted translation of a single text (selection popup, text panel) streams from the server (SSE) unless streaming output is turned off; regions and captions use batch requests. The text panel receives the stream from the service worker over a `hosted-stream` port that only extension pages may open. When credit translation is selected, the service worker pre-warms the connection (`GET /api/extension/ping`, no token, at most every 30 seconds) after a text selection, a right-click or opening the text panel.
- All account and hosted requests are sent by the service worker to the fixed account origin. Page translations reach it through the usual translation port; the account messages (guest claim, login, logout, refresh, hosted translate) are accepted only from extension pages. Signing in while a guest sends the guest token along, so the server merges the guest into the account.

## Usage

Select text → right-click → **Translate to your target language**. You can also use the floating selection button or keyboard shortcut.

In Chrome's built-in PDF viewer, selected text uses the same right-click item; with nothing selected, right-click → **Translate entire PDF**.

On other pages, right-click with nothing selected → **Read this article bilingually** (it appears together with **Add a translation button to this region**, so Chrome groups both under the extension's name).

## Layout

```
manifest.json              Manifest V3 declaration
src/
  background.js            Service worker: menus, translation requests, streaming to the page, video captions
  auth/callback.*           Sign-in callback: hands the one-time code to the service worker
  content/
    content.js             Selection reporting + the Shadow DOM popup
    elements.js            Region (element) translation buttons from saved rules
    image.js               In-page image translation overlay
    site.js                Automatic translation on websites explicitly enabled by the user
    hover.js               Translates the paragraph under the pointer when the key is tapped
    pdf.js                 Built-in PDF viewer: reports PDF tabs and hands the file's bytes to the PDF page
    reader.js              Bilingual reading: scan animation + article detection, injected on demand
    video.js               Experimental video caption overlay, injected on demand
    video-file.js          Full video translation overlay, injected on demand; video-notice.js shows background progress
    tiktok.js              “Translate video” button on TikTok pages
    stream-hook.js         MAIN-world subtitle track capture for YouTube, Bilibili, Netflix, Coursera, Udemy and TED
    stream-subtitles.js    Streaming bilingual subtitle overlay, player button and batch scheduler
    screenshot.js          Screenshot translation: in-place selection, annotations, translate, download / copy; injected on demand
  lib/
    annotations.js         Vector annotation geometry and drawing for screenshots (rect, ellipse, arrow, line, pen)
    stream-subtitles.js    Pure parsers (YouTube json3/XML, Bilibili JSON, Netflix TTML/DFXP, TED JSON, WebVTT/SRT) and batch scheduler
    providers.js           OpenAI-compatible, DeepL and hosted requests, SSE parsing, error mapping
    cache.js               Encrypted on-device cache for bring-your-own-key translations
    tts.js                 Read-aloud requests to MiniMax, ElevenLabs and Google Gemini
    video-file.js          Full video translation jobs; transcript.js handles word timing and subtitle splitting
    local.js               Browser Translator / LanguageDetector and language-pack management
    sites.js               Locally stored automatic website translation list
    env.js                 Store vs. unpacked build: account, API and website origins
    account.js             Account login (PKCE), status cache and hosted translation; service worker only
    settings.js            Provider definitions and settings storage
    languages.js           Shared 24-language registry (generated from i18n/)
    i18n.js, messages.js   Extension UI localization (messages.js is generated)
    lang.js                Language heuristics (does this text need translating?)
    requests.js            Cancels provider fetches when a request port disconnects
    rules.js, selector.js  Region translation rules and reusable CSS selectors
    tiles.js               Long-image tiling for vision models
    pdf-layout.js          Groups PDF text fragments into lines, paragraphs and table cells
    article.js             Turns the detected article into plain-text blocks and translation batches
    word-picker.js         Click-a-word alternatives popup shared by the reader, selection popup, panel and PDF page
    terms.js               Wording preferences stored on this device and applied to later translations
    captions.js, speech.js Caption segmentation and on-device speech language packs
  options/                 Options page
  popup/                   Toolbar popup (status at a glance + quick provider switch)
  translate/               Standalone text translation panel
  image/                   Image translation page
  pdf/                     Whole-PDF translation page: render, translate in place, compare, print to PDF
  vendor/pdfjs/            Mozilla pdf.js 6.3.289 (standard build, Apache-2.0), unmodified; see its README
  reader/                  Bilingual reading page: aligned original and translation, reading styles
  videos/                  Translated videos: watch, edit the subtitles, delete
  vendor/readability/      Mozilla Readability 0.6.0 (Apache-2.0), unmodified; see its README
  manage/                  Region translation rule management (not the VPS admin interface)
  offscreen/               Offscreen document for tab audio capture and speech recognition
icons/                     Icons
_locales/                  Generated Chrome native locale catalogs
```

Development-only files live beside the runtime: `i18n/` (UI catalogs and language registry), `scripts/` (catalog extraction, translation and build), `test/`, `store-assets/` and `package.sh`. They are not included in the extension ZIP.

## Design notes

- **Timing of menu visibility.** Chrome decides which context menu items to show at the moment of the right-click, while `contextMenus.update()` is asynchronous. So the content script reports the selection to the background and updates the menu on `mouseup` / `selectionchange` — i.e. *before* the right-click — and treats the `contextmenu` event only as a fallback. The item defaults to visible, so even if reporting fails the feature never silently disappears.

- **An empty selection does not hide the selection item.** Menu visibility is global, and inside Chrome's built-in PDF viewer the content script cannot read the selection. If a click on another page reported an empty selection and hid the item, it could never appear in a PDF again. Chrome already shows `selection` items only when something is selected, so the item is hidden only for selections with no letters.

- **The PDF item swaps with the region item.** Both apply to right-clicks without a selection; the worker shows exactly one, depending on whether the active tab is a PDF (reported by `content/pdf.js`, kept in `chrome.storage.session`). It declares `page` and `frame` because the PDF body is a plugin in a nested frame, where Chrome does not apply `page`.

- **Language detection never hides an explicit translation request.** Short, mixed, and same-language selections remain translatable. The provider detects the source unless the text panel explicitly specifies it.

- **Why the popup uses Shadow DOM.** Page-wide rules like `* { font-family: ... !important }` are extremely common, and Shadow DOM is what keeps the popup looking identical on every site. The host node starts from `all: initial`, and every inheritable property is declared explicitly on the panel.

- **The popup only renders in the top frame.** Selection reporting runs in every iframe (otherwise selections inside frames could not be evaluated), but the background always connects with `frameId: 0`, so the popup is centered on the whole page rather than inside some small iframe.

- **The page side closes the port.** Calling `disconnect()` immediately after `postMessage('done')` in the background risks dropping that message, so the page disconnects itself once it receives `done`.

- **Both providers need "thinking" turned off explicitly.** DeepSeek v4 defaults to `thinking.type: enabled` (with `reasoning_effort` defaulting to high), and OpenAI's gpt-5.x / gpt-6 default to `reasoning.effort: medium`. Translation does not benefit from reasoning — it only adds latency and token cost — so requests turn it down explicitly: `thinking: {type: 'disabled'}` for DeepSeek, `reasoning_effort: 'low'` for OpenAI (`gpt-6-astra` rejects `none` with a 400, and the official guidance for latency-sensitive work is to start at `low` anyway).

- **`temperature` is per-provider.** `0.2` for OpenAI's non-reasoning models; `1.3` for DeepSeek — that is the value their own parameter docs recommend for translation, and the semantics differ from OpenAI's, so it cannot be copied across. Reasoning models get no `temperature` at all.

- **Rejected parameters fall back gracefully.** Both providers keep changing their model lineups and parameters, and users can type in any model name. So when a request comes back 400 complaining about a parameter, it is retried once with a minimal body (`model` / `messages` / `stream` only), rather than failing outright over one unsupported field. Non-parameter 400s are not retried.

- **Transient failures retry on their own.** Rate limits (429) and server errors (5xx) are retried up to twice, honoring `Retry-After`, and a lost connection once, so one hiccup does not stop a whole-page translation. Exhausted quotas, invalid keys and slow timeouts are reported at once. Hosted requests are not resent after a lost connection, because the server may already have charged for them.

- **Where the API key lives.** `chrome.storage.local` — on this machine only. It is not synced through the Chrome account. The key is sent only to the configured provider endpoint to authenticate requests.

## Known limitations

- Protected pages (`chrome://`, the Chrome Web Store, and similar) do not allow script injection, so the extension does not work there.
- At most 6000 characters per translation; anything beyond that is truncated, and the popup says so.
- Whole-PDF translation: scanned PDFs (no text layer) and password-protected files are not supported; files over 200 MB are rejected; the keyboard shortcut does not work inside the built-in PDF viewer; PDF tabs opened before the extension was reloaded or updated need a refresh before the menu item appears.
- A custom base URL (proxy or relay) needs its origin authorized separately — the permission prompt appears when you click **测试连接** — and only https is supported.

## Development

Run these commands from `apps/extension`:

```sh
node scripts/sync-extension-i18n.mjs
node scripts/sync-extension-i18n.mjs --watch  # optional local auto-refresh
node scripts/build-extension-i18n.mjs --check
bash test/run.sh
```

`i18n/` contains the extension catalogs and language registry. Native Chrome `_locales/` catalogs and `src/lib/messages.js` are generated files. The website in `../web/public/` has its own independent build in `../web/i18n/`.

Run `bash package.sh` to refresh changed messages locally and build `../../dist/extension/ai-translation-<version>.zip`. Put `DEEPSEEK_API_KEY` in this application's `.env.local` or the repository's existing `.env.local`; unchanged catalogs need no API call. See [i18n/README.md](i18n/README.md).

Catalog generation tools are development-only; the shipped extension does not download a model or contact a translation service to localize its interface.

## License

The source is public for transparency but is **not open source**: commercial use, redistribution and derivative works are not permitted without written permission. See [LICENSE](../../LICENSE). Earlier versions published under GPL-3.0 remain available under that license.
