# 在线流媒体双语字幕

> 状态：已在 `main` 实现，随扩展 **2.6.0** 发布（发布记录见 [2.6.0](releases/2.6.0.md)）。不依赖 `offscreen` 或 `tabCapture`，Chrome / Edge / Firefox 均可用，零新增扩展权限。

直接读取在线视频平台现成的字幕轨（含人工字幕、自动生成字幕与标准 HTML5 `<track>`），按播放进度优先分批预翻译，在播放器上按 `video.currentTime` 零延迟同步显示双语字幕，并支持点击字幕译文中的词语换说法。

和另外两条视频路线的区别：

| 路线 | 适用视频 | 原理与延迟 |
| --- | --- | --- |
| **在线流媒体双语字幕（本文）** | YouTube、Bilibili、Netflix、Coursera、Udemy、TED 及任意含 `<track>` 字幕轨的视频页 | 读取平台已有字幕轨并提前按进度分批预翻译；**无语音识别耗时，播放时零延迟** |
| **整份视频翻译**（[video-file-translation.md](video-file-translation.md)） | 9GAG 等直链短视频（≤ 100 MB / 10 分钟）与 TikTok | 取下完整视频文件，本机 1 倍速识别或 OpenAI `whisper-1` 转写后整篇翻译 |
| **实时字幕（实验）**（[video-audio-translation.md](video-audio-translation.md)） | 无现成字幕轨又无法整份下载的串流视频 | `tabCapture` 边播边识别并逐行翻译，受限于物理延迟，默认关闭 |

---

## 一、支持的网站与字幕格式

| 网站 | 捕获方式（主世界 `stream-hook.js`） | 支持的字幕格式 | 入口 |
| --- | --- | --- | --- |
| **YouTube**（`www` / `m` / `music`，含这三个域名下的嵌入视频；`youtube-nocookie.com` 等其他域名按通用网页处理） | 读取 `movie_player.getPlayerResponse()` / `ytInitialPlayerResponse`，观察 `/api/timedtext` 并缓存 `pot`（PO Token）；必要时通过 CC 按钮触发带签名请求，拿到后还原用户原来的 CC 开关与轨道 | `json3`（含 ASR 自动字幕）、XML / `srv3` | 播放器右下角「文/A」按钮、扩展弹窗、右键（连点两次） |
| **Bilibili**（`www.bilibili.com` 投稿、番剧、分 P） | 读取 `__INITIAL_STATE__` / `player.getVideoInfo()`，观察并请求 `/x/player/wbi/v2` 与 `/x/player/v2` 及 `hdslb.com` 字幕 JSON | Bilibili JSON（CC 字幕与 AI 字幕，AI 字幕通常需登录 B站账号） | 播放器底部右侧「文/A」按钮、扩展弹窗、右键 |
| **Netflix**（`www.netflix.com/watch/*`） | 观察 `JSON.parse` 中含 `timedtexttracks` 的清单以及 `nflxvideo.net` 字幕响应 | TTML / DFXP XML（支持 `ttp:tickRate`、`ttp:frameRate`、`<br/>`）、WebVTT | 播放器控制栏「文/A」按钮（控制条收起时提供右上角轻量入口）、扩展弹窗、右键 |
| **Coursera**（`www.coursera.org`） | 观察 `onDemandLectureVideos.v1`（`subtitlesVtt`）与 `subtitleAssetProxy` / `.vtt`，并合并原生 `<track>` | WebVTT | 播放器控制栏「文/A」按钮、扩展弹窗、右键 |
| **Udemy**（`www.udemy.com`） | 观察 `/api-2.0/.../lectures/` 的 `asset.captions` 与 `udemycdn.com` `.vtt`，并合并原生 `<track>` | WebVTT | 播放器控制栏「文/A」按钮、扩展弹窗、右键 |
| **TED**（`www.ted.com`） | 读取 `__NEXT_DATA__`（`videoData.playerData`，含 `introDuration` 片头偏移），观察 `hls.ted.com` `.vtt` 与 `/talks/subtitles/`，并合并原生 `<track>` | WebVTT、TED JSON | 播放器控制栏或视频右上角「文/A」按钮、扩展弹窗、右键 |
| **通用 HTML5 网站**（任意含 `<track>` 的 `<video>` 页面） | 隔离世界直接读取 `<track kind="subtitles\|captions">` 与 `video.textTracks` | WebVTT、SRT、浏览器 `VTTCue` | 扩展弹窗「开启双语字幕」、右键「翻译这个视频」（页面不放常驻按钮） |

---

## 二、流程与数据边界

```text
页面主世界（src/content/stream-hook.js，world: "MAIN", document_start）
  │ 仅在 6 个受支持流媒体站点运行，观察平台官方字幕响应 / 播放器清单
  │ window.postMessage（严格校验官方字幕域名白名单，不向后台提交网址）
  ▼
隔离世界控制器与浮层（src/content/stream-subtitles.js + src/lib/stream-subtitles.js）
  │ 1. 解析为统一时间轴字幕 [{ index, start, end, text }]（毫秒）
  │    碎片化自动字幕（如 YouTube ASR）按句末标点、停顿（≥800ms）与字数上限智能合句
  │ 2. 按优先级排序选轨（rankTracks）：非目标语言 > 普通人工 > ASR > CC1/DTVCC 闭路占位轨
  │    首选轨返回空内容时自动顺位尝试下一条可用轨道
  │ 3. 切批（每批最多 20 句 / 1800 字），按当前播放时间优先并发调度（CONCURRENCY = 2）：
  │    包含 currentTime 的批次 > 紧跟其后的未来批次 > 之前未翻批次；seeked 立刻重排
  │    为省用量只翻播放位置附近（往后 3 分钟、往前 30 秒，Lib.nextBatch 的窗口），
  │    播放前进（timeupdate）时再补新进窗口的批次；不一打开就把整条字幕翻完
  │ 4. 每批先经 lookupBatch 查本机加密缓存，未命中部分经 translate-batch（surface: 'stream'）翻译
  ▼
后台 Service Worker（src/background.js → src/lib/providers.js）
  │ 复用现有文字翻译链路：自带 Key（含本机加密缓存）、DeepL、本机 Translator、点数/订阅托管
  ▼
播放器双语浮层（Closed Shadow DOM）
  │ 按 video.currentTime 二分查找同步显示，自动隐藏平台原生重复字幕，支持全屏与 SPA 切视频
  │ 接入 word-picker.js：点击译文词自动暂停视频并弹出备选译法，替换同步整条视频与用词偏好
```

### 安全边界
- 字幕拉取完全在页面主世界完成，**不向 service worker 提交任意 URL 代请求**。
- 通用 `<track>` 只读浏览器按页面自身 CORS 加载好的 `TextTrack`，内容脚本不自己去取 `<track src>`（Firefox 内容脚本请求带扩展的 `<all_urls>` 权限，自己取等于替网页代请求任意网址）。
- `stream-hook.js` 内置按站点隔离的官方字幕域名白名单（如 `*.youtube.com`、`*.hdslb.com`、`*.nflxvideo.net`、`*.cloudfront.net`、`*.udemycdn.com`、`*.ted.com` / `*.tedcdn.com`），只拉取白名单域名。
- 只观察字幕与字幕清单请求（Udemy、TED、B站按字幕路径筛，不碰视频分片与图片）；音视频、图片类型或超过 4 MB 的响应不读（Netflix 字幕与分片同域，靠这道筛）。
- 控制器与 hook 之间的 `window.postMessage` 网页也能看到、能伪造：回复只当普通字幕文字处理，超过 8 MB 不解析不送翻译；hook 不在 `window` 上留安装标记。
- 已知站点（`Lib.siteOf`）与 manifest 里加载 hook 的网址一一对应，没有 hook 的子域名按普通网页处理，不空等超时。
- 浮层与播放器按钮均用纯 DOM / `createElementNS` 创建，不使用 `innerHTML`，兼容 YouTube Trusted Types 策略与 Firefox AMO 静态审核。

---

## 三、入口、交互与设置

1. **播放器控制条开关按钮**：
   - 在上述 6 个站点默认显示「文/A」双语字幕按钮，悬停零延迟提示「开启双语字幕 / 关闭双语字幕」。
   - **首次发现引导**：用户首次看到按钮时在按钮上方弹出一次性提示气泡「点这里开启双语字幕」并伴随柔和脉冲（8 秒自动收起或点击关闭，本机记录 `streamHintSeen`，只提示一次）。
   - 控制栏未找到或收起时（如 Netflix 控制条收起、TED 轻量播放器），在可见视频右上角提供轻量兜底按钮。
2. **右键菜单分流**（`background.js` 的 `translateVideo`）：
   - 先向目标框架发 `stream-subtitles-toggle`：双语字幕开着就关掉；否则页面先查找字幕轨（普通网页只看被右键的那个视频），确有字幕轨才回复 `{ handled: true }` 并开启；没有字幕轨回复 `{ handled: false }`，后台继续走整份视频翻译或实时字幕。
   - 扩展弹窗的按钮带 `force: true`，没有字幕轨也打开浮层说明。
3. **扩展图标弹窗**（`popup.html` / `popup.js`）：
   - 打开弹窗时向当前标签页发 `stream-subtitles-probe`，支持时在顶部操作区展示「开启 / 关闭双语字幕」。
4. **设置项**（`src/lib/settings.js`、`src/options/`）：
   - `streamButton`（默认 `true`）：是否在支持的流媒体播放器中显示双语字幕按钮。
   - `streamMode`（默认 `'bilingual'`）：显示模式（`bilingual` 双语 / `translation` 仅译文 / `original` 仅原文），在悬浮条切换后自动记住。
   - `streamSize`（默认 `1`，范围 `0.7`–`1.6`）：字号缩放倍率，在悬浮条按 `A−` / `A+` 自动记住。

---

## 四、已知限制

- 依赖视频本身存在至少一条字幕轨（人工字幕或平台自动生成字幕）；完全没有任何字幕轨的视频无法通过本功能翻译（直链短视频可走整份视频翻译）。
- Bilibili 的 AI 字幕轨通常需要用户已在当前浏览器登录 B站账号。
- Netflix、Coursera、Udemy、TED 播放器 DOM 或接口改版时，若控制栏锚点失效会自动退回右上角轻量按钮与扩展弹窗入口；若字幕清单结构改版，仍可通过网络拦截已加载的 TTML / VTT 响应作为兜底。
- 字幕翻译结果随本机译文缓存（自带 Key / DeepL，见 [local-cache.md](local-cache.md)）按句复用，不单独写入「视频翻译」页离线视频库（不下载视频文件）。

---

## 五、代码与测试

| 文件 | 内容 |
| --- | --- |
| `src/lib/stream-subtitles.js` | 纯函数：多格式字幕解析（YouTube json3/XML、Bilibili JSON、Netflix TTML/DFXP、TED JSON、WebVTT/SRT、TextTrack）、ASR 合句、选轨排序、进度优先分批调度、时间二分查找 |
| `src/content/stream-hook.js` | 主世界捕获脚本（`world: "MAIN"`, `document_start`）：YouTube / Bilibili / Netflix / Coursera / Udemy / TED 清单与字幕响应捕获。新安装时后台给已打开的页面补注入一份（`background.js` 的 `injectOpenTabs`），YouTube 不用刷新；Netflix、Udemy 这类只在加载视频时给出清单的站点，正开着的那个视频仍要刷新 |
| `src/content/stream-subtitles.js` | 隔离世界控制器、播放器开关按钮、首次引导气泡、双语浮层、原生字幕隐藏与 `word-picker` 接入 |
| `src/background.js`、`src/popup/`、`src/options/`、`src/lib/settings.js` | 右键菜单优先分流、扩展弹窗一键开关与设置项持久化 |

测试：`apps/extension/test/stream-subtitles.mjs`、`apps/extension/test/menu.mjs`。

## 用量统计

字幕批次的 `lookupBatch` / `translate-batch` 报 `surface: 'stream'`：点数翻译时后台按此记入 `usage_events.surface`，自带 Key、DeepL 与本机翻译在用户开启「分享功能使用情况」时按 `stream` 计数。管理端「功能使用统计」里显示为「在线视频双语字幕」，与视频实时字幕、整份视频翻译（`subtitle`）分开。后台须先部署迁移 `025`，见 [自愿分享功能使用记录](usage-sharing.md#260-新增的功能类别)。
