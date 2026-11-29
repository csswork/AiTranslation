# 扩展页面的外观规范

扩展自己的页面（不是注入网页的浮层）外观统一，按双语阅读页的「纸与墨」风格：纸色底、墨色字、衬线标题，品牌靛蓝只做点缀，层次靠字号、留白和发丝线。新增或改动页面时照这里做，不要在单个页面里另起一套配色、按钮或顶栏。

## 适用的页面

| 页面 | 目录 | 版面 |
| --- | --- | --- |
| 双语阅读 | `src/reader/` | 顶栏 + 正文；不带文章打开时是首页（已保存列表铺在中间） |
| 视频翻译 | `src/videos/` | 顶栏 + 左侧记录列表 + 播放器与字幕 |
| PDF 翻译 | `src/pdf/` | 顶栏 + 左侧记录列表 + PDF 页面 |
| 翻译面板 | `src/translate/` | 顶栏 + 原文、译文两栏 |
| 图片翻译 | `src/image/` | 顶栏 + 一条选项 + 图片、识别结果两栏 |
| 元素翻译规则 | `src/manage/` | 顶栏 + 居中的规则卡片 |
| 设置 | `src/options/` | 顶栏 + 左侧目录 + 分组卡片 |

弹窗（`src/popup/`）、授权回调页（`src/auth/`）和注入网页的浮层、卡片不在此列：浮层在别人的网页里，用自己的 closed shadow DOM 样式。

扩展图标弹窗（`src/popup/`）有自己的紧凑样式，但页面入口要与 `AITrNav.PAGES` 一致：账户与翻译方式下面是三列小格子（图标在上、名称在下），一格一个独立页面，用不了的格子隐藏（DeepL、本机翻译没有图片翻译，Firefox 没有视频翻译）；跟当前网页有关的操作（TikTok「翻译这个视频」、视频实时字幕）在格子上面占整行、只在用得上时出现；「在侧边栏打开」是格子下面一行小字。弹窗最高约 600px，加入口时先算高度。

## 共用文件

1. **`src/reader/theme.css`**：配色变量（`--bg`、`--surface`、`--surface-2`、`--line`、`--line-strong`、`--text`、`--text-2`、`--text-3`、`--accent`、`--accent-ink`、`--err`、`--err-soft`、`--shadow` 等）和字体栈（`--font-sans`、`--font-serif`、`--font-mono`）。四种配色（纸色、白色、米黄、护眼）各有浅色与深色，由 `<html data-palette data-scheme>` 决定。页面 CSS 只用这些变量，不写死颜色（PDF 页面本身是白纸、图上的译文块等内容除外）。
2. **`src/lib/look.js`**（`AITrLook`）：读阅读页存在 `chrome.storage.local` 的 `readerStyle`，设好 `data-palette` 与 `data-scheme`；跟随系统时随系统切换，别的页面改了也跟着变。`bindButton(按钮)` 把顶栏的明暗按钮接上（写回同一项），`observeBar(顶栏)` 把顶栏高度写进 `--bar-h`。
3. **`src/lib/page.css`**：各页一样的部件，见下一节。设置页因为表单控件多，按钮与卡片写在 `options.css`，但同样只用 `theme.css` 的变量、顶栏结构相同。
4. **`src/lib/page-nav.js` + `page-nav.css`**（`AITrNav`，所有页面都引入，包括阅读页和设置页）：顶栏最左边的汉堡按钮和页面菜单、窄屏收起的左侧列表与选项、浏览器侧边栏。见「导航与侧边栏」。

页面这样引入（顺序不能换）：

```html
<html lang="zh-CN" data-palette="paper" data-scheme="light">
  <link rel="stylesheet" href="../reader/theme.css" />
  <link rel="stylesheet" href="../lib/page.css" />
  <link rel="stylesheet" href="../lib/page-nav.css" />
  <link rel="stylesheet" href="本页.css" />
  …
  <script src="../lib/i18n.js"></script>
  <script src="../lib/page-nav.js"></script>
  <script src="../lib/look.js"></script>
```

脚本里：

```js
AITrLook.bindButton(document.getElementById('schemeButton'));
AITrLook.observeBar(document.getElementById('bar'));
```

## 部件（`page.css`）

- **顶栏** `header.bar#bar`：粘在顶部、半透明纸色底加模糊、一道底边。最左边是 `page-nav.js` 自动加的汉堡按钮，然后是 `.brand`（`img.mark` 用 `icons/icon48.png`，22px；`.site` 页面名或文件名，衬线；`.status` 状态文字，可选），右边 `.tools` 放本页的控件，最后一个固定是明暗按钮 `#schemeButton`（三个图标 `.ic-system`、`.ic-light`、`.ic-dark`，照抄已有页面）。顶栏不放「设置」按钮，设置在汉堡菜单里。主操作按钮（翻译、开始翻译、添加规则这类）加 `.lead`，窄屏时排到第一行。进度用 `.progress > .progress-bar`，贴在顶栏底边。
- **按钮**：`.btn` 是描边按钮（默认），`.btn.primary` 是实心主按钮，每块区域最多一个（翻译、开始、添加、保存）；`.btn.small` 小号；`.btn.danger` 删除整组等危险操作。不再用 `.btn.ghost`。图标按钮用 `.icon-btn`。
- **下拉** `select`：已统一画好箭头，不要另写。**分段按钮** `.seg > button[aria-pressed]`：显示方式这类二到四选一。**文字按钮** `.link`：撤销、去设置这类次要操作。
- **左侧记录列表**（有「记录」的页面：视频、PDF）：`.layout` 两栏，`.side` 粘在顶栏下、单独滚动，与页面同底色，只在右边留一道发丝线（列表不是页面重点）。`.side-head`（衬线小标题 + `.total` 条数 + 可选按钮）、`ul.list > li.item`（`.item-open` 里放 `.item-title` 衬线标题、`.item-original` 原标题、`.item-meta` 时间与语言；`.item-del` 是悬停出现的 ×）；当前这条加 `.current`。删除后原位置换成 `li.item.undo`（`.item-meta` 说明 + `.link` 撤销），6 秒后消失，撤销时记录和文件原样放回。删除是立刻生效 + 可撤销，不弹确认框。
- **错误条** `.error > p`；**拖入框** `.drop`（虚线框 + 图标 + 衬线标题 + `.note` 说明）。

## 导航与侧边栏

- **汉堡菜单**：列出全部独立页面（`AITrNav.PAGES`：双语阅读、翻译面板、PDF 翻译、图片翻译、视频翻译、元素翻译规则、设置），当前页高亮，在**同一个标签页**里跳转，不开新窗口；下面是「外观」（轮换明暗）和「在侧边栏打开 / 在新标签页打开」。新增页面时同时加进 `PAGES`、设置页「常用页面」和扩展弹窗。
- **页面之间的链接**都在同一个标签页打开（设置页的「常用页面」「查看翻好的视频」也是）；只有外部网址和出错时的「打开设置」（避免丢掉正在编辑的内容）开新标签页。
- **浏览器侧边栏**（Chrome / Edge 的 `chrome.sidePanel`，权限 `sidePanel`，没有安装警告）：manifest 的 `side_panel.default_path` 是翻译面板；扩展弹窗有「在侧边栏打开」；标签页里的汉堡菜单「在侧边栏打开」把当前页面设成侧边栏页面再打开（`sidePanel.setOptions` + `open`，必须在点击的同一个调用栈里，窗口 ID 预先取好）；侧边栏里（`tabs.getCurrent()` 没有标签页）菜单换成「在新标签页打开」。Firefox 没有这套接口，打包器去掉 `side_panel` 与权限，菜单也不出现这一项。
- **窄屏**（侧边栏一般 320–500px 宽）：每个页面都要在 400×860 下能用，没有横向滚动，顶栏最多两行（≤560px 时 `.tools` 拆开：第一行导航、页面名和 `.lead` 主操作，第二行其余控件平分宽度，明暗按钮收进菜单）。左侧记录列表收成顶部一行（列表名与条数，点开展开，选了一条自动收起）；不常用的选项放进 `<details data-narrow-collapse>`（宽屏一直展开、标题行隐藏，窄屏默认收起）。两栏版面在窄屏改成上下排：翻译面板原文、译文平分高度，PDF 对照时原文页在上、译文页在下。

## 版面约定

- 标题（页面里的 `h1`、`h2`、卡片和列表标题）用 `--font-serif`；正文、控件用 `--font-sans`；代码、选择器用 `--font-mono`。
- 内容卡片：`--surface` 底、`1px solid var(--line)`、圆角 14px；卡片头部用发丝线隔开，标题 15px 衬线。
- 内容区最大宽度按内容定（阅读、规则这类窄一些，PDF、图片这类宽一些），左右留白，窄屏（760px 以下）左侧列表收到顶部、两栏变一栏，不能出现横向滚动。
- 只在顶栏放每次都要用的控件（语言、平台、主按钮）；调试或不常用的选项放在顶栏下面一条（如图片翻译的坐标选项），或放进设置页。
- 界面文字照常写中文、用 `t()`，HTML 里的文字由 `lib/i18n.js` 自动翻译；改完跑 `npm run i18n:extension`。
- 改完用真实 Chrome 看一遍浅色、深色和侧边栏宽度（本地脚本见 `tools/video-file-probe/tool-pages.mjs`、`nav-shot.mjs`，不提交）。

## 发布前

- 隐私政策（`PRIVACY.md`、`apps/web/public/privacy.html`，中英文）的权限表加上 `sidePanel`：只用来在浏览器侧边栏里显示扩展自己的页面，不读取网页内容；核对商店的权限说明。
