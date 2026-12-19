# apps/web/public/assets —— 需要你自己放进来的东西

站点已经能正常打开，下面这些是「放进来就自动生效」的素材。
**不需要改 HTML**：`main.js` 会在对应的展示框滚到视口附近时去找同名文件，
找到就用，找不到就静静留着占位层——不会出现破图或红色报错。

## 演示视频（已就位）

**首屏刻意不放视频**：那里用静态示意图（直接内联在 `index.html` 里的 SVG），第一眼就完整可读，
也不和下面「02 划词翻译」那段视频重复。全部九个功能区块各放一段，`main.js` 自动接管，不需要改 HTML。

**视频里不放任何语言的说明文字**：官网有 11 种语言，没法每种语言各做一版，所以视频只有画面、
功能序号、数字、图标和 `huaci.app`，说明靠视频旁边已经按语言翻译好的功能文案。每段的结构相同：
片头（标识 + 与官网区块一致的功能序号 `01`–`09`）→ 正片（圆角画框 + 进度条）→ 片尾。

| 文件名 | 出现在哪 | 正片内容 | 时长 |
| --- | --- | --- | --- |
| `demo-reader.mp4` | 功能 01 双语阅读 | 新闻页上右键 → 光带扫过、标题与正文点亮 → 纸色阅读页逐段对照译文 → 点词换说法 → 切到深色 → 保存 | 21.1s |
| `demo-selection.mp4` | 功能 02 划词翻译 | 网页上划词 → 浮动按钮 → 弹窗里译文逐字出现 | 13.2s |
| `demo-image.mp4` | 功能 03 图片翻译 | 漫画页上右键 → 光带扫描识字与译文（含音效字）→ 推近看结果 → 原图 / 译文对照 → 下载（Pepper&Carrot ep. 1，CC BY 4.0） | 19.7s |
| `demo-pdf.mp4` | 功能 04 整份 PDF 翻译 | 内置 PDF 阅读器里右键 → 纸色 PDF 翻译页（含左侧历史列表）骨架扫光 → 译文盖回原位、保留表格 → 切到只看译文 | 17.6s |
| `demo-video.mp4` | 功能 05 整份视频翻译 | 网页视频上右键 → 后台解码转写与整篇翻译 → 视频上同步双语字幕 → 打开纸色「视频翻译」页查看记录与完整字幕 | 20.3s |
| `demo-stream.mp4` | 功能 06 在线视频双语字幕 | 含字幕轨的在线课程视频 → 切换双语字幕浮层 → 播放同步展示 → 点字幕里的词自动暂停换说法并记住偏好 | 18.5s |
| `demo-screenshot.mp4` | 功能 07 截图翻译 | 网页空白处右键 → 定格压暗并框选海报 → 点「翻译」原位替换（含竖排）→ 红圈与蓝色箭头原地标注 → 原图 / 译文对照 → 下载 PNG | 25.7s |
| `demo-element.mp4` | 功能 08 元素翻译 | 悬停区域出现按钮 → 点击就地翻译 | 11.8s |
| `demo-panel.mp4` | 功能 09 翻译面板 | 纸色翻译面板输入原文 → 右侧逐字出译文 | 14.4s |

全部 1280×800（16:10）、30fps、H.264 + faststart、**无音轨**，单文件 0.38–1.26 MB。首尾都淡入淡出，循环播放不会跳。

每段视频有一张同名封面 `poster-*.jpg`（ffmpeg 从视频里截的一帧，1280×800）：功能介绍页先显示它，视频就绪后替换；它也是该页的 og:image 和 VideoObject 缩略图。重录视频后重新截一帧，例如 `ffmpeg -ss 9 -i demo-image.mp4 -frames:v 1 -q:v 4 poster-image.jpg`。

- 全部九段均为当前扩展的真实界面与交互链路录制（`tools/capture/`，不进 git），模型返回使用本地可复现的预设译文。
- `demo-image.mp4` 使用 Pepper&Carrot 第 1 话日文版第 2 页（David Revoy，日文翻译 guruguru，CC BY 4.0），署名标在画面右下角和片尾，换素材时署名要跟着换。
- `demo-video.mp4` 与 `demo-stream.mp4` 使用本地脚本自绘的无版权示例短片（`make-demo-videos.mjs`）。

重新生成走仓库外的拍摄工具链（`tools/capture/`，不进 git）：

```bash
node tools/capture/make-demo-videos.mjs
node tools/capture/record-all-demos.mjs reader selection image pdf element panel
node tools/capture/record-all-demos.mjs video stream
node tools/capture/record-screenshot-demo.mjs
node tools/capture/film/render-all.mjs
for c in reader selection image pdf video stream screenshot element panel; do
  cp tools/capture/out/film/demo-$c.mp4 apps/web/public/assets/demo-$c.mp4
done
```

视频是滚到视口附近才开始拉的。**空窗期由 `main.js` 压一层转圈**（`.frame-loading`），
就绪后视频淡入、转圈淡出再移除；加载失败则摘掉 video，占位层原样留着。切到「减少动态效果」时
不转圈、不自动播放，改为显示播放控件。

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
