# 仓库开发约定

## 项目与职责

本仓库包含三个应用，按运行环境组织。架构与迁移说明见 `docs/architecture.md`，常用命令见根目录 `README.md`。

| 应用 | 目录 | 部署与职责 |
| --- | --- | --- |
| 前台 HTML 网站 | `apps/web` | Vercel；宣传、隐私政策、更新日志，以及登录入口和登录状态展示 |
| VPS 后端 | `apps/backend` | VPS；认证、试用点数、额度、托管翻译、支付订阅与 API，以及用户管理界面和管理员界面 |
| Chrome 扩展 | `apps/extension` | Chrome 商店；浏览器内翻译，以及优先实现的登录、账户状态、点数和订阅入口 |

目前网站和扩展已有实现；后端已完成用户管理界面、扩展登录与扩展 API、访客试用、按点数计费的托管文字翻译、托管图片识别与翻译、Creem 订阅收款和管理员界面首版（已随扩展 2.0.0 部署上线）；音视频托管尚未实现，本机识别的字幕可用托管文字翻译。不要将规划、空目录或接口占位描述成已经可用的功能。扩展 `src/manage` 是区域翻译规则管理，不属于 VPS 的两套界面。

`docs/` 放工程文档；网站页面放在 `apps/web/public/`。共享代码仅在有实际共用需求时提取，不预先创建框架或共享包。

## 工作方式

- 先检查当前分支、工作区状态和相关说明，保留用户现有改动。用户要求创建分支时使用 `codex/` 前缀，除非用户指定其他名字。
- 默认用中文沟通。说明实际完成的改动、验证结果，以及尚未实现或未验证的部分。
- 改动尽量限制在相关应用内；调整目录时，同时检查构建脚本、测试、部署配置、工具路径和文档链接。
- 网站与扩展构建使用标准库，避免为简单改动引入无必要的运行依赖。后端在 `apps/backend` 有独立的 `package.json` 和锁文件，新增依赖需有明确理由并锁定版本。
- 按用户授权进行提交、推送与发布，不将本地验证说成已上线。

## Chrome 扩展

- 以 `apps/extension/manifest.json` 为扩展根；Chrome 开发模式加载 `apps/extension`。
- 扩展运行文件的相对路径以该目录为基准。目录重构不应改变用户的翻译行为或已有商店条目。
- 用户自带 API Key 模式继续保留，Key 存在 `chrome.storage.local`，不通过 Chrome 账号同步；托管翻译是独立的收费模式：访客试用与注册赠送点数（不过期），订阅后无限使用（界面不显示点数，服务端照常记录用量，管理员可设隐藏上限）。
- 扩展是账号和收费功能的首要使用入口：优先实现登录与退出、用户名与必要的账号状态、试用与点数、订阅状态和托管模式选择，再让官网复用后台接口。
- 网页与扩展共用后台用户及订阅权益，登录凭据分别管理。扩展登录在当前窗口的标签页打开用户端授权页，确认后回到扩展自己的回调页 `src/auth/callback.html`（唯一的 web_accessible_resources，只对用户端来源开放），后台使用一次性授权码与 PKCE 交换扩展会话令牌，不将登录令牌直接放进回调 URL。不用 `launchWebAuthFlow`，它会另开一个独立窗口。
- 扩展正式会话关联到授权它的网页会话；网页或扩展主动登出时，双向撤销该网页及其关联扩展，不退出其他浏览器。会话列表中单独撤销某个扩展仍只撤销该扩展。用户端专用内容脚本仅通知后台核对状态，不能提交账号数据或任意 URL；来源按 `AITrEnv.accountOrigin` 严格核对（本地含端口，生产为 HTTPS 用户端域名），不响应另一环境或管理端。扩展退出后只向同环境的用户端与官网发送重新核对提示，网页通过自身 API 确认状态，不接受内容脚本传入的登录数据。
- 账号与托管请求由扩展 service worker 处理，只发送到明确配置的 VPS API 地址；不得让网页内容脚本提交任意 URL 进行代请求。
- 整份 PDF 翻译（随 2.1.0 打包，见 `docs/extension/pdf-translation.md`）：`src/content/pdf.js` 只在内置 PDF 阅读器的顶层文档同源读取当前文件，只回应扩展页面的连接；`src/pdf/` 在本机解析，只有提取出的文字走现有翻译链路，文件不上传。`src/vendor/pdfjs/` 是原样引入的 pdf.js 标准构建（版本与保留文件见其 README），不手改，升级按上述文档整目录替换；不要换回 legacy 构建或单行压缩文件（Chrome 商店会以代码混淆拒审），标准构建缺的新 API 由 `src/pdf/compat.js` 补；该目录已从界面文案提取与语法检查中排除。翻译记录（文件与译文）存在扩展自己的 IndexedDB（`src/lib/pdf-library.js`，最多 30 条 / 500 MB，无痕不记，不上传），左侧列表可再打开、删除（留撤销）；同一文件按 pdf.js 指纹认出，接着用存下的译文，不重翻。
- 图片翻译（增强部分随 2.1.0 打包，见 `docs/extension/image-translation.md`）：识图提示词在扩展 `src/lib/providers.js` 与后台 `src/translation/hosted.js` 各有一份，改动时两边保持一致；送检前补白成正方形、识图温度 0。取网页图片的尺寸用 `AITrTiles.actualPixels`，不直接用 `naturalWidth`（网页用 `srcset` 时它比真实像素小，识别和裁图都会错）。右键自动识别、截图翻译与图片翻译页的文字位置由本机检测给出（`src/offscreen/text-detect*`，PP-OCRv5 mobile det + ONNX Runtime Web，图片不出本机；`src/vendor/onnxruntime/`、`src/vendor/pp-ocr/` 原样引入，不手改，不换成 `*.min.mjs`），大模型只读字：各行裁出来印上编号拼成一张图（`purpose: 'lines'`），按文字内容配给段落（`src/lib/text-lines.js`），不要把检测坐标写进提示词。任何一步失败都由 `placeShapes` 退回 `findShapes`（图片翻译页退回按矩形盖，Firefox 一直走退路），改 `findShapes` 时用 `tools/image-detect-eval/snapshot.mjs` 核对输出。框选、按笔画校正和导出新图都在本机完成，导出不申请 `downloads` 权限。没有 CORS 头的图由 service worker 取回字节（`src/lib/image-fetch.js`）在本机解码：只取 http(s)、不带 Cookie 与 Referer、按文件头只交出位图并限大小，不要放宽成通用代请求。
- 截图翻译（随 2.6.0 发布，见 `docs/extension/screenshot-translation.md`）：右键子菜单「截图翻译」先由 service worker `captureVisibleTab` 截下可见区域，再向顶层框架注入 `src/lib/annotations.js` 与 `src/content/screenshot.js`（不常驻）；默认框选区域，可截整个窗口；框选后在定格的屏幕上原地编辑（选区随时可移动、调整大小，工具栏跟着选区），不另开窗口；标注是矢量（`annotations.js` 只管几何与绘制），用整张截图的像素记坐标。「翻译」点了才送检，复用右键翻译图片的自动识别链路（识图与译文都报 `surface: 'screenshot'`），只在能识图的平台显示；下载在本机合成 PNG，用 `<a download>`，不申请 `downloads` 权限；✓ 复制到剪贴板并关闭。
- 双语阅读（Chrome 商店已为 2.2.0，见 `docs/extension/reader.md`）：右键「双语阅读这篇文章」时才向顶层框架注入 `src/vendor/readability/`、`src/lib/article.js` 与 `src/content/reader.js`，不加进常驻内容脚本；正文在页面副本上识别，整理成纯文字块与 http(s) 图片地址，经后台存入 `storage.session` 后由 `src/reader/` 渲染，阅读页只用 `textContent` 写入，不把网页 HTML 带进扩展页面。识别前在页面副本上去广告（`AITrArticle.stripAds`、`isAdLabel`）。保存的文章连同译文存在扩展自己的 IndexedDB（`src/reader/library.js`），不上传。`src/vendor/readability/` 原样引入，不手改。
- 点词换说法与用词偏好（见 `docs/extension/word-alternatives.md`）：阅读页、划词弹窗、翻译面板、PDF 页共用 `src/lib/word-picker.js`；换说法提示词在扩展 `src/lib/providers.js` 与后台 `src/translation/hosted.js` 各有一份（`alternativesPrompt`），改动时两边保持一致（`test/alternatives.mjs` 会对照），托管走 `/api/extension/alternatives` 按原文段落字数扣点，DeepL 不支持。用词偏好只存本机 `chrome.storage.local` 的 `termPrefs`（`src/lib/terms.js`），内容脚本经 service worker 读写；翻译时把相关条目放进提示词（点数翻译随 `/translate` 的 `glossary` 发送，后台不保存、不计费），DeepL 在译文里替换。不要改成存到服务端。
- 整份视频翻译（见 `docs/extension/video-file-translation.md`）：右键视频只有一项「翻译这个视频」（常驻，Firefox 不建）。直链视频由 offscreen 文档（`src/offscreen/file.js`）取文件、解码、识别：翻译平台是 ChatGPT（有 Key）时声音交给 OpenAI `whisper-1`，其余平台用设备端识别（1 倍速、时间按音频时钟算；不直接用设置里的语言：先用已装语言包的几种语言同时试听、判断说的是哪种，选中的继续听，判断不了请用户选）；再由 `translateTranscript` 整篇一次翻译（大模型按词序号切句，不给词时间）。浮层只贴在视频上（随视频滚出窗口），同一个 `<video>` 换了播放地址就关掉（TikTok 推荐流复用 `<video>`，否则字幕会串到下一个视频）。任务不跟着浮层走：关掉浮层、关掉标签页照常在后台做完；进行中和完成的提示由 `src/lib/video-notice.js` 注入到用户正在看的网页右下角（`src/content/video-notice.js`，跟着换标签页）并显示在扩展图标角标上（不用 `notifications` 权限，它有安装警告）；后台闲置停掉后卡片仍要能点能关，所以翻好的卡片存 `storage.session`，卡片操作走一次性消息 `video-notice-act`。字幕句跟着说话的停顿切（识别器分段与词间隔标成停顿交给模型，过长、跨过明确停顿的条单独重切）。翻好的视频文件与字幕存在扩展自己的 IndexedDB（`src/lib/video-library.js`，最多 30 条 / 500 MB，无痕不记，不上传），「视频翻译」页在 `src/videos/`（外观同双语阅读页，配色共用 `src/reader/theme.css` 与 `readerStyle`，经 `src/lib/look.js`，设置页同样如此；列表粘在左侧、可删除撤销；译文可直接改，存回记录并保留机器译文 `mt`）。视频地址只用右键菜单给的，浮层凭 jobId 认领，不能提交网址；取文件不带 Cookie 与 Referer，限 100 MB、10 分钟。唯一例外是 TikTok（`src/lib/tiktok.js`，它拦掉右键、直链要带自己的 Cookie 和 Referer）：从视频右上角的浮动按钮（`src/content/tiktok.js`，只在 TikTok 顶层框架加载，只发「翻译这一页的视频」；显示与否由 `settings.tiktokButton` 决定，按钮上的 × 关掉这个设置）或扩展图标弹窗进入，详情页的视频 ID 取标签页地址、推荐流取正在播放的视频（从播放器容器读 ID，只当数字用），直链按 ID 从页面数据里找、只认 TikTok 视频服务器，由注入该页的脚本用页面身份取文件、分块送给 offscreen（只收登记的标签页与 jobId）。`blob:` 串流视频在打开实时字幕时改走实时字幕。调度在 `src/lib/video-file.js`（不自己注册事件，由后台转来）。
- 在线流媒体双语字幕（随 2.6.0 发布，见 `docs/extension/stream-subtitles.md`）：直接读取现成字幕轨按播放进度分批预翻译，支持 YouTube（含自动字幕）、Bilibili、Netflix、Coursera、Udemy、TED 及任意含原生 `<track>` 的网页；不依赖 `offscreen` / `tabCapture`，Chrome / Edge / Firefox 均可用，零新增权限。主世界脚本 `src/content/stream-hook.js`（`world: "MAIN"`、`document_start`）只加载在上述 6 个站点并严格限定官方字幕域名白名单，不把任意网址交后台代请求；纯解析与调度在 `src/lib/stream-subtitles.js`（支持 `json3`/XML、B站 JSON、Netflix TTML/DFXP、TED JSON、WebVTT/SRT）；隔离世界控制器 `src/content/stream-subtitles.js` 全部用纯 DOM / `createElementNS` 创建节点（兼容 Trusted Types），每批先经 `lookupBatch` 查本机缓存再走 `translate-batch`（`surface: 'stream'`，用量统计里与视频实时字幕、整份视频翻译的 `subtitle` 分开），并接入 `word-picker.js`（点词自动暂停）。为省用量只翻播放位置附近（往后 3 分钟、往前 30 秒），不一打开就翻完整条字幕；通用 `<track>` 只读浏览器加载好的 `TextTrack`，不在内容脚本里自己取 `src`（Firefox 下会成为代请求）。右键「翻译这个视频」先试探 `stream-subtitles-toggle`，页面确认这个视频真有字幕轨才接手，否则照常走整份翻译或实时字幕；播放器控制条按钮由 `settings.streamButton` 控制（首次看到弹出一次性引导气泡，记录 `streamHintSeen`）。
- 本机翻译（纳入 2.3.0，商店状态见 `docs/extension/releases/2.3.0.md`，见 `docs/extension/local-translation.md`）：平台 `local` 调用浏览器内置的 `Translator` / `LanguageDetector`（`src/lib/local.js`），免费、不需要 Key、文字不出本机，不经过后台也不计点。浏览器不提供 `Translator` 时不列出它。还没下载的语言对只能由扩展页面里的点击触发下载（设置页的下载按钮第一步就调用 `AITrLocal.prepare()`，前面不要加 `await`）。与 DeepL 一样不支持识图和换说法：这些入口按 `supportsVision` / `supportsAlternatives` 隐藏，不做成点了才报错。用本机翻译时，语言下拉只列已下载的语言（`AITrLocal.limit`），末尾的「下载更多语言…」跳到设置页 `#local`。用词偏好在译文里替换。
- 整站翻译（纳入 2.3.0，商店状态见 `docs/extension/releases/2.3.0.md`，见 `docs/extension/site-translation.md`）：右键勾选「翻译这个网站」后，该域名及其子域名的页面由常驻的 `src/content/site.js` 自动翻译，直到取消勾选；子框架只在与顶层同属名单上同一项时翻译（frameset 老网站、同站 iframe），别的网站嵌入的框架不翻。名单只存本机 `chrome.storage.local` 的 `siteTranslate`（`src/lib/sites.js`）；平台可在设置里单独选（`settings.siteProvider`，空值跟随翻译平台）；第一次用会花钱的平台开启时先在页面上确认，可改用本机翻译。为省用量只翻视口附近的内容、相同文字只请求一次、已是目标语言的页面不翻，改动时保持这些约束。
- 悬停单段翻译（随 2.7.0 发布，见 `docs/extension/hover-translation.md`）：鼠标停在一段上、单独轻点 `settings.hoverKey`（默认 Alt / Option，可选 Ctrl、Shift 或关闭）就把译文插在这一段下面，原文不动，再点一下收起；按下后又按了别的键或点了鼠标不算，避免误伤组合键。纯逻辑在 `src/lib/hover.js`（轻点判断、找段落），常驻内容脚本 `src/content/hover.js` 与其他内容脚本互不引用。只翻鼠标所在的那一段，不扫描整页；译文放在带封闭 shadow root 的 `<huaci-hover>` 里，只用 `textContent` 写入。请求用设置里的翻译平台，`surface: 'page'`（不新增后台 surface 与统计项），整段 `whole: [true]`；已是目标语言的不翻。
- 本机译文缓存（见 `docs/extension/local-cache.md`）：自带 Key 的大模型与 DeepL 的结果加密存在扩展自己的 IndexedDB（`src/lib/cache.js`），只在 `providers.js` 接入；不同步、不上传，不要改成存到服务端或 `chrome.storage`。托管（点数）与本机翻译不走本机缓存，账号与额度类接口不缓存。键里含完整提示词，改存值形状或解析逻辑时提升 `FORMAT`；`page` / `site` 发文本节点：只有 `AITrSegments.isWhole`（`src/lib/segments.js`）判为独立成段的才逐段命中，句子片段只随整批缓存，不要改成片段也逐段命中。这两处先用 `AITrRequests.lookupBatch`（`cache-lookup`，只读缓存）把命中的段落写上去，再只请求剩下的。设置项 `settings.cache`，「重新翻译 / 重新识别」带 `fresh` 绕过。
- 自愿分享功能使用记录（见 `docs/extension/usage-sharing.md`）：设置项 `settings.shareUsage` 默认关闭，只在设置页开启，不做提示。只计自带 Key、DeepL 与本机翻译（点数翻译不计，服务端已有记录），计数点在 `providers.js` 的导出函数，本机按「本地日期 × 功能 × 平台」累加（`src/lib/usage.js`，只在 service worker 写入），每天只发已结束日子的计数，关联账户；不发内容、网址、语言或模型，无痕窗口不计；关闭开关或退出登录时清空队列。后台表 `shared_feature_usage` 保留 180 天，用户端可查看删除，管理端与托管统计分开显示、不相加。新增字段须同步更新隐私说明与商店数据声明。
- 语音朗读（随 2.7.0 发布，见 `docs/extension/read-aloud.md`）：翻译面板译文右下角的小喇叭，用用户自带 Key 的语音平台（MiniMax、ElevenLabs、Google Gemini；OpenAI 的语音模型 2027-01-06 下线，已在 2.7.0 之后撤下）读出译文；设置页「语音朗读」打开开关且当前语音平台有 Key 才显示（`AITrSettings.ttsReady`）；喇叭旁的下拉按译文语言选音色，每个平台每种语言分别记住（`settings.tts[平台].voices`）。平台定义在 `settings.js` 的 `TTS_PROVIDERS`、配置在 `settings.tts`（只存本机），请求在 `src/lib/tts.js`，扩展页面直接请求平台，不经过后台、不扣点、不缓存、不计入使用记录。
- 升级提醒（`src/lib/whats-new.js`）：只给升级用户。`onInstalled` 的 `update` 时按 `NOTES` 记下要提醒的版本（`chrome.storage.local` 的 `whatsNew`），扩展弹窗在使用提示的位置显示一行说明和「查看更新说明」（官网更新日志 `#vX-Y-Z`），点 × 或链接后清掉，这一版不再出现。新安装、降级、只升修复版不提醒。发布有新功能的版本时在 `NOTES` 最前面加一条短说明（`test/whats-new.mjs` 会核对官网更新日志里有对应条目、有界面译文）。
- 商店评价邀请（`src/lib/review.js`）：只在扩展设置页弹出，对象是长期在用自带 API Key（ChatGPT、DeepSeek、DeepL）的用户。本机记录成功调用的日期（`reviewPrompt`，最近 60 天 + 首次日期 + 累计天数），不上传、不依赖分享开关；计数点复用 `usage.js` 的 `record`，无痕与点数、本机翻译不计。条件：首次使用满 30 天、累计 12 天、最近 14 天至少 4 天；出现即 30 天内不再出现，最多 3 次，「去评价」或「不再提示」后结束；引导中或带锚点打开设置页时不出现。商店链接按扩展 ID 取（`AITrEnv.links.review`）。
- 译文风格指南：文字翻译的系统提示词会追加一段风格指南。目标是中文时用中文写的 `styleGuide`（简体、繁体各一份文字，繁体目标用繁体写的那份）；其他目标语言用英文写的 `generalStyleGuide`（日语、英语各多一条专属说明）。扩展 `src/lib/providers.js` 与后台 `src/translation/hosted.js` 各有一份，改动时两边保持一致（`test/style-guide.mjs` 会对照），并先用下面的评测对比。简中目标在原文命中模型会稳定译错的词（目前是日语的撥水、来年度、大家，英语的 public school；日语条目只看含假名的段落）时，风格指南前再加一段义项提示（`senseHints`，同样两边各一份）；只收评测证实有效的词（候选先用 `npm run eval:sense` 筛），不当术语表扩充。
- 翻译质量评测（开发工具，见 `docs/extension/translation-eval.md`）：改翻译提示词、模型或参数时，先在 `apps/extension/eval/variants.mjs` 里做成方案，用 `npm run eval:translation` 与 `baseline` 对比，确认有效再落到 `providers.js` 与后台 `hosted.js`。`eval/` 不进安装包，也不在 `npm test` 里跑。
- 扩展页面外观（见 `docs/extension/page-style.md`）：双语阅读、视频翻译、PDF 翻译、翻译面板、图片翻译、元素翻译规则与设置页同一风格（纸色底、衬线标题、靛蓝点缀）。配色只用 `src/reader/theme.css` 的变量，明暗经 `src/lib/look.js` 跟着阅读页的 `readerStyle`（顶栏的明暗按钮写回同一项）；顶栏、按钮（`.btn` 描边、`.btn.primary` 主按钮）、下拉、左侧记录列表（粘在左侧、同底色，删除立即生效并留撤销）、错误条与拖入框用 `src/lib/page.css`。所有页面引入 `src/lib/page-nav.js`：顶栏 Logo 左边的汉堡菜单列出全部页面，页面之间在同一个标签页跳转（设置页也不开新窗口）；Chrome / Edge 可放进浏览器侧边栏（`sidePanel` 权限，默认翻译面板，Firefox 打包时去掉），每个页面都要在侧边栏宽度（400px）下可用、顶栏最多两行。新页面照抄已有页面的结构，不在单个页面里另起配色或部件；新增页面时同时加进 `AITrNav.PAGES`、设置页「常用页面」与扩展弹窗。
- 界面语言、源语言和目标语言独立。界面本地化只作用于扩展拥有的界面，不修改宿主网站内容或文字方向。
- 24 种语言注册表、英文基准与界面译文在 `apps/extension/i18n/`；`_locales/`、`src/locales/` 和生成的语言索引是运行时产物。
- 界面译文在本地开发或打包时刷新。已有译文未变化时复用，不调用翻译 API；缺失或过期译文必须在发布前解决。
- 不手改生成文件来代替修改语言源、模板或构建器。占位符和各语言目录必须通过构建检查。
- 安装包只包含 `manifest.json`、`src/`、`icons/`、`_locales/` 和根目录 `LICENSE`。开发期 `i18n/`、脚本、测试、商店素材、模型、依赖、环境文件、网站和后端不能进入扩展 ZIP。
- 打包产物放在根目录 `dist/extension/`。
- Edge 商店发布准备见 `docs/extension/edge-release.md`；`npm run package:edge` 生成独立 ZIP。商店包由打包器在临时目录显式标记生产环境，不依赖商店注入 `update_url`；源码直接加载仍连接本机。新的商店扩展 ID 必须加入后台明确白名单，不能放开任意 ID。

## Vercel 网站

- 保持 HTML、CSS 与浏览器 JavaScript 的实现方式。Vercel 项目 Root Directory 为仓库根目录，输出为 `apps/web/public`。
- 网站多语言源和工具位于 `apps/web/i18n/`，与扩展语言目录独立；目前网站启用 11 种语言。
- 中文 `public/*.html` 是页面源文，其他语言页面、`lang.js`、站点地图等由构建生成。修改文案后检查译文与生成产物。
- 保持已有公开 URL 和语言路径。根目录 `PRIVACY.md` 保留既有公开链接。
- 源码公开是为了透明，但不是开源：自 2026-12-23 起根目录 `LICENSE` 为 PolyForm Strict 1.0.0 加官方安装包使用许可，未经许可不得商用、再分发或改作；此前以 GPL-3.0 发布的版本仍适用该许可。对外文案写「源码公开」（英文 source-available / the source code is public），不写「开源」或 GPL；保留仓库链接。
- 官网的当前最新版本只来自 `apps/extension/manifest.json`：`build:web` 把它写进标了 `data-extension-version`（版本号）和 `data-latest-release`（指向更新日志该版条目的链接）的元素以及结构化数据，不要手改这些地方；发布时提升 manifest 版本、手写更新日志条目（`id="vX-Y-Z"`、`data-release-version`）后跑 `build:web`，`check:web` 会核对。最低浏览器版本同样以 manifest 的 `minimum_chrome_version` 为准：结构化数据由构建写入，首页与安装页正文手写，`test/seo.mjs` 核对。其余正文不写「随某版本上线」这类会过时的版本号。
- 每个已发布的功能有一个功能介绍页（清单在 `apps/web/test/feature-pages.json`），页头「功能」是列出全部功能页的子菜单；用户端页头的 `FEATURE_PAGES` 与之同序同结构。功能页的结构、演示视频封面与结构化数据约定见 `apps/web/README.md`「功能介绍页与 SEO」，`test/seo.mjs` 检查。新增或下线功能时同步功能页、子菜单（两边）、首页「详细了解」链接、清单与各语言 README 的功能列表（README 不写版本号，每版变化只放更新日志）；未发布的功能不写进网站。页头的隐私、价格、安装分别是 `privacy.html`、`pricing.html`、`install.html` 单独页。
- 官网至少提供登录入口和登录后状态展示。完整注册、账户、订阅和账单属于 VPS 用户管理界面（规划 `app.huaci.app`），官网链接过去，当前按这个边界安排。
- 官网页头的账户入口由 `main.js` 读取用户端 `/api/web/session` 后显示；`ACCOUNT_ORIGIN` 在本地指向 `localhost:8787`，在 `huaci.app` 与 `www.huaci.app` 指向 `https://app.huaci.app`（已加入 CSP `connect-src`）；后端 `WEB_ORIGINS` 与扩展 `AITrEnv` 需同时包含这两个官网来源。
- 官网与 VPS 用户管理界面的页头、页脚（含账户入口样式）保持同一结构、类名、样式和链接，两边各自维护；改动任一边时同步另一边，后端测试会对照官网首页检查链接。
- 两个站点的语言与配色偏好共用 `lang`、`theme` Cookie（生产写到父域 `huaci.app`），不要改回各自的 localStorage；会话 Cookie 不放到父域。
- 生产环境的网页和 API 均使用 HTTPS。跨子域 Cookie 请求需携带 credentials，服务端使用明确的 CORS 来源白名单，并验证修改状态的请求；不能用通配来源代替认证。
- `vercel.json` 和 `.github/workflows/deploy-site.yml` 控制部署；网站测试覆盖语言切换、多语言一致性和 CSP。
- 新增内联脚本或改变网络请求来源时，同时核对 CSP 与测试。浏览器代码只持有公开配置，不能包含 OAuth 客户端密钥、支付密钥或托管模型 Key。

## VPS 后端与收费功能

- 后端入口为 `apps/backend`，API、用户管理界面与管理员界面随 VPS 服务部署；`apps/web` 保留官网登录入口与状态展示。
- VPS 有两套 UI：用户管理界面（用户端，规划 `app.huaci.app`）面向注册用户，只操作本人数据；管理员界面（管理端，规划 `admin.huaci.app`）面向运营者，使用独立入口、管理员二步验证和操作审计。两者共用后台数据，但由服务端分别验证权限，普通用户会话不能调用管理接口，也不在用户端隐藏管理功能。
- 两套界面的基础功能见 `docs/backend/ui-scope.md`（U1–U8、A1–A9），都已有首版实现。管理员只能用命令行 `npm run admin -- grant <email>` 指定；管理端只有中文。点数、限频、价格展示、模型单价等运营规则放在管理员界面（`app_settings`），环境变量只作默认值；新增可调规则时同步更新 `src/settings`。
- 管理端页面用 `ui/admin/components.js` 的共用部件，不在单个页面另起：页头带时间范围（`src/admin/range.js`，预设、全部、自定义，按报表时区，换页面沿用），表格上方是筛选栏，所有数据列都能点表头排序并标出默认排序（`test/admin-lists.test.mjs` 会逐页检查）。会分页的列表在数据库里排序，不能只排当前页。首页只放每天要看的内容，新的统计放进对应专题页。`admin.js` 只做渐进增强，没有脚本也要能用。
- 访客试用不采集设备指纹：同一网络限频只存 IP 的带密钥哈希，重装识别靠用户端欢迎页写入的浏览器标记 Cookie（只存哈希）。不要改成指纹或 Chrome 账号信息。
- 优先打通扩展登录、用户与额度状态、托管翻译和订阅流程；网站与扩展必须查询同一后台账本，不能各自计算余额。
- 账号资料仅保留必要的 email 和 username。不要采集、存储或展示头像、昵称、真实姓名等额外个人资料；用户名由用户填写或系统生成，不另设昵称字段。第三方 OAuth 额外资料不得入库、缓存、日志或客户端响应。
- 内部用户 ID、身份绑定、邮箱验证状态、会话、订阅、订单与额度账本仅保留运行所必需的数据。会话界面不采集设备型号、位置或设备指纹。认证库的默认用户模型必须定制以符合资料最小化要求。
- 保留用户自带 Key；收费针对托管翻译，计划涵盖文字、图片和视频。
- 托管文字翻译可开启进程内缓存（`src/translation/cache.js`，`HOSTED_CACHE_MB`，默认 64 MB，设 0 关闭）：只在本进程内存、不查库不走网络，不能给请求增加可感知的延迟；键为带进程随机密钥的 HMAC，译文用由原文派生的密钥加密，到期删除、重启清空。命中照常扣点，用量记为 provider `cache`。不要改成写数据库或 Redis。
- 认证、额度判断、预扣、结算、退款和限流由服务端执行；客户端显示的余额不能作为授权依据。
- 文字托管固定按 500 个 Unicode 码点 = 1 点精确扣减，没有单次最低扣点。数据库用 `bigint` 整数字符额度（字段 `*_units`），代码用 `BigInt`，发放、转入、扣减和返还都不使用浮点数。点数只是展示单位，余额与流水显示两位小数，公开接口提供展示字符串和 `credits.available`；不能根据舍入后的 `0.00` 停用。换算不放在客户端或运营配置；详见 `docs/backend/credit-accounting.md`。
- 支付服务通过适配器接入（`src/billing/`），目前使用 Creem（Merchant of Record）。回调里的姓名、邮箱等客户资料不入库，只保存平台对象 ID、状态、税前金额与币种。
- 支付 Webhook 必须验签，事件处理必须幂等；订阅权益以已验证的服务端支付状态为准。
- 用户管理界面的语言与官网相同（11 种，`apps/backend/i18n/`），中文文案即翻译键（`t('…')` / `k('…')`）。`npm --prefix apps/backend run i18n` 优先沿用官网同一句的译文，其余用 DeepSeek 补齐；缺失、错乱译文由 `check:i18n` 与测试拦截，不手改代替。
- 后端技术栈：Node.js 22、Hono 服务端渲染（界面不使用浏览器脚本）、PostgreSQL（`pg`）、Arctic 处理 OAuth；会话、验证码与账号模型自行实现。同步维护 `migrations/`、`.env.example`、`test/` 与 `deploy/README.md`。
- 推广机会雷达（P0，见 `docs/backend/opportunity-radar.md`）：`npm run radar` 从有公开 API 的社区（目前 HN、Stack Exchange）找相关讨论，用托管的 DeepSeek 配置打分起草，结果在管理端 `/radar`。只读取、不发帖、不保存社区账号；只存帖子链接、标题与摘要，不存发帖人资料；出站只允许写死的 API 主机。草稿依据 `src/radar/catalog.js` 的产品事实清单，功能变化时同步。目前只在本机手动运行，尚未部署定时任务。
- 迁移只追加新文件，不修改已执行的迁移。后端测试会清空 `huaci_test` 库，不要把测试指向其他数据库。
- 托管功能上线时，按实际数据处理更新隐私说明，并实测成本后确定点数与价格。

## 密钥与本地文件

- `.env*`、`.vercel/`、`node_modules/`、`dist/` 与本地 `tools/` 不提交，不作为应用发布内容。
- 扩展开发翻译生成器优先读取 `apps/extension/.env.local`，不存在时使用根目录 `.env.local`，也支持进程环境。现有根目录文件不需要移动。
- 环境文件按文本解析，不执行其中的代码。只在任务需要时读取配置，不在日志、工具输出、文档、测试夹具或提交中暴露实际密钥。
- 后端模型 Key、支付密钥、OAuth 客户端密钥与数据库连接配置由 VPS 服务端管理。
- 仓库是公开的：文档、注释和测试里不写服务器真实 IP 与 SSH 端口，用 `<服务器 IP>`、`<SSH 端口>` 代替。

## 验证命令

从仓库根目录运行：

```sh
npm test
npm run test:extension
npm run test:web
npm run check:extension
npm run check:web
npm run build:web
npm run package:extension
```

推送到 `main` 或提 PR 时，扩展由 `test-extension.yml` 测试（不发布，安装包仍人工上传商店），网站与后端由各自的部署工作流先测试再发布；后端发布前另跑扩展里的提示词对照测试。

根目录 `bash test/run.sh` 与 `bash package.sh` 是兼容入口。应用目录内也可独立运行自己的 `test/run.sh`。

修改后运行适合该改动的现有检查。目录、构建或发布链路调整时，验证两个已有应用的测试和生成产物，并检查 ZIP 的内容与完整性。已通过的检查只在新增改动或未解决问题需要时重跑。
