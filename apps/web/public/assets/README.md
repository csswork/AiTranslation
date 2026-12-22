# apps/web/public/assets —— 需要你自己放进来的东西

站点已经能正常打开，下面这些是「放进来就自动生效」的素材。
**不需要改 HTML**：`main.js` 会在对应的展示框滚到视口附近时去找同名文件，
找到就用，找不到就静静留着占位层——不会出现破图或红色报错。

## 演示视频（已就位）

**首屏刻意不放视频**：那里用静态示意图（直接内联在 `index.html` 里的 SVG），第一眼就完整可读，
也不和下面「02 划词翻译」那段视频重复。每个功能介绍页首屏各放一段，首页九个功能区块用其中九段，`main.js` 自动接管。

**视频里只有画面，没有任何说明文字**：片头标题（`.demo-title`）和说明（`.demo-caps`）是页面上的 HTML，跟着页面语言走，照常进译文目录。
每一遍先显示标题约 1.3 秒，再播放；说明按 `data-cues` 的时间点（秒，和 `<li>` 一一对应）切换，像字幕一样叠在画面下方，播完自动重来。逻辑在 `main.js`「演示视频」，由 `test/demo.mjs` 检查。

**画面有两份**：`demo-<名字>-zh.mp4`（外文译成中文、中文界面）和 `demo-<名字>-en.mp4`（中文或日文译成英文、英文界面）。
源页只写 `-zh`；构建时简体、繁体中文页照用，其他语言的页面换成 `-en`，时间点和时长取带 `-en` 的属性（`i18n/build.mjs` 的 `localizeVideo`）。增加网站语言不用重录。

画面与展示框同为 16:10，撑满整个框；推近、淡化周围突出重点。录制时底部约 100 像素留给说明，不放关键内容。

| 名字 | 出现在哪 | 正片内容 |
| --- | --- | --- |
| `selection` | 划词翻译 | 选中一句 → 点浮动按钮 → 弹窗出译文 → 点译文里的词换说法 |
| `hover` | 悬停翻译 | 鼠标停在一段上轻点 Alt → 译文插在下面 → 连翻两段 → 再点收起 |
| `image` | 图片翻译 | 右键漫画 → 译文写回气泡 → 原图 / 译文切换 → 下载（Pepper&Carrot ep. 1，CC BY 4.0） |
| `pdf` | 整份 PDF 翻译 | 右键 PDF → 左右对照 → 表格与排版保留 → 只看译文 |
| `reader` | 双语阅读 | 右键文章 → 识别正文 → 逐段对照 → 选词换说法 → 保存 |
| `screenshot` | 截图翻译 | 右键 → 框选 → 原位译文 → 画圈标注 → 下载 |
| `stream` | 在线视频双语字幕 | 右键视频 → 双语字幕 → 点字幕里的词换说法 |
| `video` | 整份视频翻译 | 右键视频 → 识别与翻译 → 双语字幕 → 「视频翻译」页的整份字幕 |
| `site` | 整站翻译 | 右键勾选 → 整页译文 → 往下滚接着翻 → 点开另一页也自动翻 |
| `element` | 元素翻译 | 右键记住区域 → 停上去出现按钮 → 点一下原位翻译 |
| `panel` | 翻译面板 | 粘贴文字自动开始翻译 → 点小喇叭朗读 |
| `local` | 本机翻译 | 设置页选「本机翻译」→ 下载语言包 → 面板里翻译 |

全部 1280×800（16:10）、30fps、H.264 + faststart、**无音轨**，6–12 秒，单文件不到 2 MB。

每段有一张同名封面 `poster-<名字>-<zh|en>.jpg`（从视频里截的一帧）：没有脚本时显示它，它也是功能页的 og:image 和 VideoObject 缩略图。
`/assets/` 有 7 天缓存：构建时按文件内容给视频和封面的地址加 `?v=…`（`versionVideo`），重录后地址自动变，不用改文件名。

- 界面与交互是当前扩展的真实录屏，模型返回换成预先写好的译文（真实调用消耗额度且不可复现）。
- 右键菜单是系统原生界面，录不到，合成时按扩展真实的菜单文字画出来（`tools/capture/lib/menu.mjs`，菜单文字变了要同步）。
- 录制用的 Chrome for Testing 没有内置翻译模型：`local` 里语言包的下载和译文由同接口的替身给出。
- `image` 使用 Pepper&Carrot 第 1 话日文版第 2 页（David Revoy，日文翻译 guruguru，CC BY 4.0），署名是展示框下面的 `.demo-credit`，换素材时署名要跟着换。
- `video` 与 `stream` 使用本地脚本自绘的示例短片（`make-demo-videos.mjs`）。

重新生成走 `tools/capture/`（不进 git）：

```bash
cd tools/capture
./record-v2.sh zh selection hover image pdf reader screenshot stream video site element panel local
./record-v2.sh en selection hover image pdf reader screenshot stream video site element panel local
SHEET=1 CLIP_LANG=zh node film/render-v2.mjs   # 先出总览图（out/film-v2/sheets/，叠上说明，检查有没有挡住重点）
CLIP_LANG=zh node film/render-v2.mjs
CLIP_LANG=en node film/render-v2.mjs
node film/publish-v2.mjs                        # 复制成片、截封面、写回时长与说明时间点
cd ../.. && npm run build:web
```

标题与说明文字直接改中文源页；每段的操作步骤和说明切换的时刻（`cap(…)`）在 `record-v2.mjs`，增删说明时两边条数要一致。`film/clip-v2.html` 的 `CLIPS` 只供总览图预览。

视频是滚到视口附近才开始拉的，加载期间一直显示片头标题；加载失败则撤下标题，占位层原样留着。
「减少动态效果」或省流量时不自动播放、不盖标题，改为显示播放控件，说明照样跟着进度走。

> 录制环境、假接口与文案都在 `tools/capture/` 里，改完重跑即可。示例里的译文是**预先写好的演示文案**
> （真实模型调用会消耗额度、且不可复现），界面、交互、请求与流式链路均为真实扩展运行结果。

## 静态图

| 文件名 | 用途 | 现在是什么 |
| --- | --- | --- |
| `og.png` | 分享到社交媒体 / IM 时的预览图（1200×630） | 已生成（划词 – AI 翻译与双语阅读，右侧为双语阅读页） |
| `icon128.png` | favicon 和导航栏图标 | 从 `apps/extension/icons/` 复制来的 |

首屏右侧大框的正式配图**不是文件**，是 `apps/web/public/index.html` 里内联的 SVG（`<div class="pv">`），
拆成「背后的网页」和「译文弹窗」两层：鼠标移上去两层反向错开，颜色随深浅配色切换。

想换成真实截图：把整个 `<div class="pv">…</div>` 换成 `<img src="assets/preview.png" alt="…">`
（16:10）即可，但悬停错开的效果会跟着消失——它靠的是两层分开。要保留效果，
得准备两张图：一张网页截图，一张抠出来的透明底弹窗 PNG，分别替换两个 `<svg class="pv-layer">`。

`og.png` 由拍摄工具链生成（2.2.0 改名后重做）：页面源是 `tools/capture/pages/og-source.html`（右侧截图取自双语阅读演示的一帧 `og-reader.jpg`），在 `tools/capture` 里运行 `node make-og.mjs` 截成 1200×630 并写到这里。

## 换掉图标

扩展的 `apps/extension/icons/icon128.png` 若有更新，在仓库根目录运行以下命令同步过来：

```
cp apps/extension/icons/icon128.png apps/web/public/assets/icon128.png
```
