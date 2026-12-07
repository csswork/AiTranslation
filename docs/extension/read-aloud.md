# 语音朗读（翻译面板）

翻译面板的译文栏右下角有一个小喇叭，点一下用 AI 语音读出译文。只在扩展设置页「语音朗读」里打开开关、并且当前语音平台有 API Key 时出现（`AITrSettings.ttsReady`）；没翻完、正在翻译时不出现。

## 平台

| 平台 | 接口 | 默认模型 | 默认音色 | 说明 |
| --- | --- | --- | --- | --- |
| MiniMax | `POST {host}/v1/t2a_v2`，`Authorization: Bearer` | `speech-2.8-turbo` | 按译文语言选系统音色 | 国际版 `api.minimax.io`、中国大陆版 `api.minimaxi.com`，Key 不通用，设置里选站点。HTTP 200 也可能是业务错误，看 `base_resp.status_code`；音频是十六进制字符串。`language_boost` 按译文语言给。 |
| ElevenLabs | `POST https://api.elevenlabs.io/v1/text-to-speech/{voice_id}`，`xi-api-key` | `eleven_flash_v2_5` | `JBFqnCBsd6RMkjVDRZzb`（George） | 直接返回 mp3。`language_code` 按译文语言给，`eleven_multilingual_v2` 不接受这个字段。 |
| Google Gemini | `POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent`，`x-goog-api-key` | `gemini-3.8-flash-lite-tts` | `Kore` | 只要 `AUDIO`；语言由模型判断。新模型返回带 WAV 头的音频，老模型返回裸 PCM（加 WAV 头再播）。音色先用 `prebuiltVoiceConfig.voiceName`，被拒再换 `voiceConfig.voice`。 |
| OpenAI | `POST {baseUrl}/audio/speech`，`Authorization: Bearer` | `gpt-4o-mini-tts` | `alloy` | Key 留空时用 ChatGPT 平台的 Key 与接口地址。OpenAI 已公布 `tts-1`、`tts-1-hd`、`gpt-4o-mini-tts` 于 2027-01-06 下线，替代模型不走 `/audio/speech`，届时需要调整。 |

平台定义（默认值、模型与音色候选、Key 页面）在 `src/lib/settings.js` 的 `TTS_PROVIDERS`，配置存在 `settings.tts`（与翻译平台的 Key 一样只在本机 `chrome.storage.local`，不同步）。请求与音频解析在 `src/lib/tts.js`（`AITrTts.synthesize` 返回可直接播放的 Blob）。模型与音色输入框可以手填任意值，列表只是常用值。

## 约束

- 只在扩展页面里直接请求语音平台，不经过我们的服务器，不扣点数，不进本机译文缓存，也不计入自愿分享的使用记录。
- 一次最多读 5000 字（OpenAI 4096 字），超出部分不读。
- 同一段译文、同样的平台模型音色再点只重播上一次的音频，不重复请求；改了译文（点词换说法）或音色会重新生成。
- 生成中再点是取消，播放中再点是停止；重新翻译、清空时停止播放。
- 设置页「试听」用界面语言读一句话，顺便检查 Key、模型和音色。
- 朗读会把译文发给所选语音平台：正式发布前要在隐私说明与商店数据声明里补上这一项。
