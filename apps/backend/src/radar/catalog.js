/**
 * 推广机会雷达的关键词、排除词与产品事实清单（P0 写在代码里，P1 移到管理端设置）。
 *
 * 事实清单只写已经上线、用户装上就能用的功能；草稿里提到的产品能力不能超出这里。
 * 改动功能或上线新版本时同步这里，否则草稿会说错话。
 */

/** 关键词分组：key 与卖点对应；learn 只用于养号期找问题，不推产品。 */
export const TOPICS = {
  local: '免费本机翻译',
  image: '截图与图片翻译',
  alt: '寻找替代品',
  learn: '语言学习与双语阅读',
};

/** 每条：[分组, 关键词, 语言]。关键词同时用于数据源搜索和本地复核（不区分大小写的子串匹配）。 */
export const KEYWORDS = [
  ['local', 'free translation extension', 'en'],
  ['local', 'translate without api key', 'en'],
  ['local', 'offline translation browser', 'en'],
  ['local', 'chrome built-in translator', 'en'],
  ['local', 'privacy translation extension', 'en'],
  ['image', 'translate screenshot', 'en'],
  ['image', 'translate text in image', 'en'],
  ['image', 'translate image chrome', 'en'],
  ['image', 'manga translation extension', 'en'],
  ['alt', 'immersive translate alternative', 'en'],
  ['alt', 'deepl extension alternative', 'en'],
  ['alt', 'google translate extension alternative', 'en'],
  ['learn', 'bilingual reading', 'en'],
  ['learn', 'bilingual subtitles', 'en'],
  ['learn', 'dual subtitles', 'en'],
];

/** 命中任一即丢弃（招聘、交易、成人内容等）。 */
export const EXCLUDE = [
  'hiring', 'wants to be hired', 'job opening', 'freelance', 'upwork', 'fiverr', 'for sale', 'buy account', 'nsfw', 'porn', 'casino', 'crypto airdrop',
];

/** 产品名的各种写法：养号模式或判定不宜提产品时，草稿里出现任一个就作废。 */
export const BRAND = ['huaci', '划词', 'chromewebstore.google.com/detail/ai-translator', 'github.com/csswork/aitranslation'];

export const LINKS = {
  website: 'https://huaci.app/',
  chrome: 'https://chromewebstore.google.com/detail/ai-translator/hogimafgjmlpdlnepojgigjkhaccbcbj',
  github: 'https://github.com/csswork/AiTranslation',
};

/** 给模型看的产品事实（英文写，模型按帖子语言改写）。 */
export const FACTS = `Product: Huaci (划词) – AI Translator & Bilingual Reader. Browser extension for Chrome, Edge (116+) and Firefox (142+), desktop only. The source code is public on GitHub for inspection, but the license forbids commercial use, redistribution and derivative works: say "source-available", never "open source". The person posting the reply is its developer.
Website: ${LINKS.website}  Chrome Web Store: ${LINKS.chrome}  Source: ${LINKS.github}
Facts (do not claim anything beyond these):
- "Local translation" platform: uses the browser's built-in Translator API (Chrome 138+ desktop, Edge 148+). Free, no API key, no account, text never leaves the computer, works offline after downloading a language pack. Text only (no image translation with this platform). Not available in Firefox.
- Bring your own API key: ChatGPT/OpenAI, DeepSeek, DeepL and others; keys stay in local browser storage. Optional hosted mode with free trial credits and a paid subscription, no key needed.
- Screenshot translation: right-click → screenshot, select an area, annotate (rectangles, arrows, pen), translate the text in it in place, copy or download a PNG. Image translation: right-click any image on a page to translate the text in it. Both need a vision-capable platform (own OpenAI/DeepSeek-style key, or hosted credits), not the free local platform.
- Also: select-to-translate popup, bilingual reader view for articles, whole-PDF translation done locally, bilingual subtitles on YouTube/Netflix/Bilibili/Coursera/Udemy/TED, whole-site translation, 24 UI languages.`;
