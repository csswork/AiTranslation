# Vercel HTML 网站

宣传页、隐私政策、服务条款、更新日志、登录入口和登录状态展示属于本应用。完整注册、账户、订阅和账单页面属于 VPS 用户管理界面（`app.huaci.app`），归 `../backend` 管理；VPS 管理员界面与官网无关。保持 HTML、CSS 和浏览器 JavaScript 的实现方式。

扩展 2.1.0 已于 2026-10-22 上架 Chrome，后端已上线。首页、更新日志与隐私政策包含整份 PDF 翻译、图片翻译增强；免 Key 试用、账户与订阅按已开放状态介绍，同时保留自带 Key 的使用说明。Edge 首次发布仍在准备，不能提前放置无效的商店入口，见 `../../docs/extension/edge-release.md`。更新日志保留 2.0.0、1.1.0、1.0.0 等历史版本。

`public/` 是部署目录，保留原来的 URL 与语言路径，例如 `/en/`、`/privacy.html`。

## 功能介绍页与 SEO

每个已发布的功能有一个介绍页，主要用来承接搜索流量。清单与顺序在 `test/feature-pages.json`：划词翻译、悬停翻译、图片翻译、PDF 翻译、双语阅读、截图翻译、在线视频双语字幕、整份视频翻译、整站翻译、元素翻译、翻译面板、本机翻译。

- **页头子菜单**：「功能」是 `<details class="nav-menu">`，列出全部功能页，末尾「全部功能」回到首页 `#features`。没有脚本时点击展开；`main.js` 在有鼠标的设备上改成悬停展开，点「功能」直接去全部功能。用户端页头（`apps/backend/ui/account/views.js` 的 `FEATURE_PAGES`、`account.css`）结构、顺序相同，后端测试按顺序对照链接。
- **页面结构**：面包屑与 h1、介绍、安装按钮、演示视频（没有视频的功能放要点）→ 怎么用 → 功能细节 → 适合这些时候 → 使用前要知道 / 哪些内容会离开浏览器 → 常见问题 → 搭配使用与其他功能 → 结尾安装。每页只有一个 h1，标题与描述写清功能名和搜索时常用的说法，不写竞品名称，不写还没发布的功能。
- **演示视频**：`.frame` 上的 `data-video` 指向 `assets/demo-*-zh.mp4`，同名 `assets/poster-*-zh.jpg` 是封面（没有脚本时显示，也是 og:image 与 VideoObject 的缩略图），`data-video-date`、`data-video-duration` 给结构化数据用。视频里只有画面：片头标题（`.demo-title`）和说明（`.demo-caps`）是页面文字，按 `data-cues` 的时间点叠在画面上，随页面语言翻译。中文页用 `-zh` 画面，其他语言构建时换成 `-en`（连同带 `-en` 的属性），地址自动加内容版本号。录制与发布步骤见 `public/assets/README.md`。
- **结构化数据**由 `i18n/build.mjs` 生成：首页是 SoftwareApplication；功能页是 WebPage、三级 BreadcrumbList（划词 › 功能 › 这一页，末项取 `data-crumb`）、有视频时加 VideoObject；页面里有 `details.faq-item` 时加 FAQPage。全部取自各语言页面上已经译好的文字，不另外维护。
- 页头的「隐私」「价格」「安装」是单独页：`privacy.html`（顶部是一屏看懂的数据去向，下面是完整隐私政策）、`pricing.html`、`install.html`；首页的同名区块保留，末尾链接到这些页。用户端页头指向同样的地址。
- 站点地图与 hreflang 由构建按 `public/*.html` 自动生成：每个地址有 `lastmod`、各语言与 `x-default` 的对应页，有演示视频的页带视频信息（取自该页的 VideoObject）。`lastmod` 是内容最后一次真正变化的日期，存在 `i18n/lastmod.json`，由构建维护、随页面一起提交；只看标题、描述、正文与演示视频，页头、样式与版本号变化不算，规则见 `i18n/lastmod.mjs`。`test/seo.mjs` 检查每种语言每个功能页的子菜单、标题、描述、canonical、hreflang、结构化数据、视频素材、互链与站点地图。
- 改功能页内容：直接改中文源页，跑 `node i18n/build.mjs --translate <语言>` 补译文，再跑 `node i18n/build.mjs`。新增功能页时同时更新 `test/feature-pages.json`、所有页面的页头子菜单、用户端 `FEATURE_PAGES`，以及首页对应功能区块的「详细了解」链接。`i18n/` 是网站专用的语言目录与页面生成工具，独立于扩展的 24 语言目录。当前网站启用 11 种语言。

## 开发

从仓库根目录运行：

```sh
npm run dev:web
npm run build:web
npm run test:web
```

也可以在本目录运行：

```sh
python3 -m http.server 8788 --directory public
node i18n/build.mjs
bash test/run.sh
```

中文 `public/*.html` 是页面源文；其他语言页面、`lang.js`、站点地图由构建生成。修改可见文案后检查对应译文，详见 [网站多语言说明](i18n/README.md)。

修改扩展版本号时，同步首页的 `data-extension-version` 与更新日志第一项的 `data-release-version`，并填写对应版本说明；`check:web` 与网站测试会检查它们是否和扩展 `manifest.json` 一致。预告不填写虚构的发布日期。

## 部署边界

Vercel 项目根目录保留为仓库根目录，使用根目录 `vercel.json`。构建命令为 `node apps/web/i18n/build.mjs`，输出目录为 `apps/web/public`；GitHub 工作流位于 `.github/workflows/deploy-site.yml`。

后续官网通过 HTTPS 调用 VPS API，读取当前用户、点数和订阅状态；登录入口跳转到用户管理界面的登录页，完成后返回官网。网页使用后端 HttpOnly Cookie 维持会话，跨域请求携带 credentials，后端配置明确的 CORS 来源与 CSRF 防护。支付密钥、OAuth 客户端密钥、模型服务商密钥、额度扣减和支付确认由后端处理。

页头的账户入口已实现：`main.js` 带 credentials 请求用户端的 `/api/web/session`，未登录显示「登录」（跳到用户端并在登录后返回当前页），已登录显示首字母圆标与用户名并链接到账户页。语言与配色偏好存在与用户端共用的 `lang`、`theme` Cookie 里（在 huaci.app 上写到父域，其他主机只写本主机；旧的 localStorage 选择会迁移一次），任一站点切换后另一站点跟随。`<head>` 的内联配色脚本改动后要同步更新 `vercel.json` 里的 sha256。用户端地址由 `main.js` 的 `ACCOUNT_ORIGIN` 决定：本地指向 `http://localhost:8787`，`huaci.app` 与 `www.huaci.app` 指向 `https://app.huaci.app`；Vercel 预览域名保持账户入口隐藏，以免跨站会话受限。页头与页脚和用户端各自维护同一套结构，后端测试会对照本站首页检查链接一致。

生产用户端已加入 `vercel.json` CSP 的 `connect-src`，并有相应测试；登录在用户端完成，官网不提交登录表单，`form-action` 不需要放开。账号与收费功能以扩展为主，官网复用同一后台用户与权益接口。预览部署不能作为生产账户登录验收环境。
