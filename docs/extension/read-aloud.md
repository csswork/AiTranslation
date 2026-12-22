# 语音朗读（翻译面板）

> 随 2.7.0 发布（见 [2.7.0 发布记录](releases/2.7.0.md)）。

翻译面板的译文栏右下角有一个小喇叭，点一下用 AI 语音读出译文。只在扩展设置页「语音朗读」里打开开关、并且当前语音平台有 API Key 时出现（`AITrSettings.ttsReady`）；没翻完、正在翻译时不出现。

## 平台

| 平台 | 接口 | 默认模型 | 默认音色 | 说明 |
| --- | --- | --- | --- | --- |
| MiniMax | `POST {host}/v1/t2a_v2`，`Authorization: Bearer` | `speech-2.8-turbo` | 按译文语言选系统音色 | 国际版 `api.minimax.io`、中国大陆版 `api.minimaxi.com`，Key 不通用，设置里选站点。HTTP 200 也可能是业务错误，看 `base_resp.status_code`；音频是十六进制字符串。`language_boost` 按译文语言给。 |
| ElevenLabs | `POST https://api.elevenlabs.io/v1/text-to-speech/{voice_id}`，`xi-api-key` | `eleven_flash_v2_5` | `JBFqnCBsd6RMkjVDRZzb`（George） | 直接返回 mp3。`language_code` 按译文语言给，`eleven_multilingual_v2` 不接受这个字段。 |
| Google Gemini | `POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent`，`x-goog-api-key` | `gemini-3.8-flash-lite-tts` | `Kore` | 只要 `AUDIO`；语言由模型判断。新模型返回带 WAV 头的音频，老模型返回裸 PCM（加 WAV 头再播）。音色先用 `prebuiltVoiceConfig.voiceName`，被拒再换 `voiceConfig.voice`。 |
| OpenAI | `POST {baseUrl}/audio/speech`，`Authorization: Bearer` | `gpt-4o-mini-tts` | `alloy` | Key 留空时用 ChatGPT 平台的 Key 与接口地址。OpenAI 已公布 `tts-1`、`tts-1-hd`、`gpt-4o-mini-tts` 于 2027-01-06 下线，替代模型不走 `/audio/speech`，届时需要调整。 |

平台定义（默认值、模型与音色候选、Key 页面）在 `src/lib/settings.js` 的 `TTS_PROVIDERS`，配置存在 `settings.tts`（与翻译平台的 Key 一样只在本机 `chrome.storage.local`，不同步）。请求与音频解析在 `src/lib/tts.js`（`AITrTts.synthesize` 返回可直接播放的 Blob）。模型与音色输入框可以手填任意值，列表只是常用值。

## 按语言选音色

喇叭左边有一个音色下拉，列出当前语音平台适合译文语言的音色；选了就记在 `settings.tts[平台].voices[语言]`，每种语言、每个平台分别记住，下次翻成同一种语言自动沿用。第一项「默认」表示不单独选。

用哪个音色按这个顺序：这种语言单独选的 → 设置页填的音色（所有语言的默认）→ 平台默认（MiniMax 按语言选，其余平台是固定音色）。设置页「音色」下面列出按语言选过的音色，可以一次清除。

候选来源：

- MiniMax：`tts.js` 的 `MINIMAX_LIBRARY`，按语言列官方系统音色（偏播音、讲述类）；英语的国际版与中国大陆版音色不同，分开列；没有列出的语言用英语音色。
- ElevenLabs：用 Key 取账户里的音色（`GET /v1/voices`，含自己克隆、收藏的），每个页面每个 Key 只取一次；取不到（Key 没有读取音色的权限等）时用几个预置音色。
- Gemini、OpenAI：音色不分语言，全部列出。

## 约束

- 只在扩展页面里直接请求语音平台，不经过我们的服务器，不扣点数，不进本机译文缓存，也不计入自愿分享的使用记录。
- 一次最多读 5000 字（OpenAI 4096 字），超出部分不读。
- 同一段译文、同样的平台模型音色再点只重播上一次的音频，不重复请求；改了译文（点词换说法）或音色会重新生成。
- 生成中再点是取消，播放中再点是停止；重新翻译、清空时停止播放。
- 设置页「试听」用界面语言读一句话，顺便检查 Key、模型和音色。
- 朗读会把译文发给所选语音平台：隐私政策（发送内容表一行、「语音朗读」一节，2026-12-21）与商店数据声明（`store-assets/privacy-tab.md`、`store-assets/edge/submission.json`）已写明，改平台或发送内容时同步这几处。
