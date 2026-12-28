# huaci.app 宣传站的多语言

中文页面（`public/*.html`）是**唯一的源**。改完中文跑一次构建，英文页、`sitemap.xml`、`lang.js`
会一起重新生成；忘了跑也不会漏到线上——`test/i18n.mjs` 会把「产物落后于中文源」判成测试失败。

## 命令

以下命令在 `apps/web` 目录运行；仓库根目录使用 `npm run build:web`、`npm run check:web` 和 `npm run test:web`。

```bash
node i18n/build.mjs                 # 抽取中文段 + 生成所有启用的语言 + sitemap.xml + robots.txt + lang.js
node i18n/build.mjs --check         # 只检查：缺译、译文过期、产物没同步（CI / 提交前跑）
node i18n/build.mjs --coverage      # 检查中文页里有没有漏抽的段（新写的中文没被任何段覆盖时会报出来）
node i18n/build.mjs --locale en     # 只重新生成某一个语言
node i18n/build.mjs --extract       # 只把中文段抽到 i18n/zh-Hans.json
```

## 目录

```
i18n/
  locales.json        语言清单：code、路径前缀、label、hreflang、浏览器语言匹配、是否启用
  build.mjs           工具本体（无第三方依赖）
  lang.template.js    public/lang.js 的模板（含语言数据后生成）
  zh-Hans.json        中文段 = 源文，由 --extract 维护，不要手改
  _index.json         每条中文段出现在哪些页 / 什么标签里（翻译时的上下文）
  lastmod.json        每个地址的内容指纹与最后变化日期（站点地图的 lastmod），由构建维护，不要手改
  lastmod.mjs         指纹规则：哪些变化算内容更新
  en.json             英文译文：键 = 中文原文，值 = 同结构的目标语言 HTML
```

## 段的约定

- **文本段**：叶子级元素的 innerHTML 整段翻译。行内标签（`<a>`、`<span class="mono">`）留在字符串里，
  这样译文可以调整语序而链接不丢；`class`/`href` 不要改。
- **属性段**：以 `@` 开头，白名单是 `title`、`aria-label`、`alt` 与几个 meta（description、og:*）。
- **不翻译**：`<svg>` 子树（首屏示意图是产品截图，保持产品原貌）、HTML 注释、`class`/`href`/`style` 等属性。
- 中文改一个字，旧键消失、新键出现，`--check` 会点名要重译哪几段；孤儿译文也要清（`--check` 会报）。

## 加一种语言

1. 在 `i18n/locales.json` 里补一条（`code`、`path`、`label`、`htmlLang`、`ogLocale`、`match`、`auto`、`switchLabel`），先留 `enabled: false`。
2. 生成译文：`node i18n/build.mjs --translate ja`（需要 `HUACI_TRANSLATE_KEY`，或 `OPENAI_API_KEY` / `DEEPSEEK_API_KEY`；
   也可以用任何方式把 `zh-Hans.json` 的键填进 `i18n/ja.json`）。
3. 把 `enabled` 改成 `true`，跑 `node i18n/build.mjs`，再跑 `bash test/run.sh`。

`--translate` 只补缺失的段，已译的不会覆盖；批次间随时中断也不会丢（每批写完即落盘）。
它按**数组**把段落发给模型（`[{id, kind, html}]` → `[{id, text}]`）：键是整段中文 HTML，让模型原样回传长键不可靠，
所以用 id 对齐；整批失败或漏回来时自动逐条重试，最后仍缺的段会报出来并把退出码设成 1。

## 区域相关的三个标记

- `usesHan: true`：日语与繁体中文本来就用汉字，`test/i18n.mjs` 不会对它们做「不得出现汉字」的检查
  （繁体中文另有一条「不得出现简体字」的检查）。新增这类语言时记得在 `locales.json` 里加这个字段。
- `<!-- i18n:base-only -->`：只给中文页看的整块内容（隐私页里那份英文原文），生成其他语言时整块删掉。
- `#english` 锚点：只存在于中文隐私页；生成其他语言时，指向它的链接会连同前后的「 · 」分隔符一起去掉，免得死链。

站点的 CSS 用的是逻辑属性（`margin-inline-start`、`padding-inline`、`text-align: start`…），
所以阿拉伯语（`dir="rtl"`）不需要额外的方向覆盖。

## 访客怎么看到自己语言的版本

`public/lang.js`（由 `lang.template.js` 生成）在 `<head>` 里同步加载：

1. `lang` Cookie 里选过 → **以选择为准**；没选过 → 按 `navigator.languages` 猜（认不出落到 `en`）。在 huaci.app 下与用户中心共用父域偏好 Cookie；旧 localStorage 值仅作一次迁移。
2. 发现语言不一致就 `location.replace` 到同一页的对应语言（路径保留，`/privacy.html` → `/en/privacy.html`）。
3. 导航右上角的下拉里可以手动选；选「自动」= 清掉记录，回到跟随浏览器。
4. **爬虫与无头浏览器不跳转**：Googlebot 的 `Accept-Language` 是 en-US，跟着跳会让中文原文（`x-default`）
   在索引里消失。404 页带 `data-lang-home`，按语言把访客送回该语言首页。

`hreflang`（含 `x-default` → 中文）写在每个页面的 head 里，由构建维护；`sitemap.xml` 里也带一份。

## 状态

11 种语言已上线：`zh-Hans`（基础）· `en` · `zh-Hant` · `ja` · `ko` · `es` · `pt` · `fr` · `de` · `ru` · `ar`，
每种语言一份完整译文，段数以 `--check` 的当前结果为准；`sitemap.xml` 与 hreflang 都已包含。
阿拉伯语是 RTL：站点 CSS 用的是逻辑属性，`dir="rtl"` 不需要额外覆盖，真实 Chrome 里已核对过布局不溢出。

## 还没做的

- 扩展本体使用独立的 `../../extension/i18n/` 与 `../../extension/_locales/`，不与本站的语言目录混用。
- 结构化数据（JSON-LD）只写进带 `i18n:jsonld` 占位的页面：首页与功能介绍页，规则见 `../README.md` 的「功能介绍页与 SEO」。
- 翻译提示词里另有一条：「划词翻译」是功能名（选中文字翻译），不能译成产品名 Huaci。
