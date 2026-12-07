// 语音朗读：设置的校验、显示喇叭的条件，以及四个语音平台的请求形态与音频解析。
import { installExtensionFixture } from './extension-fixture.mjs';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const ROOT = new URL('..', import.meta.url).pathname;
globalThis.chrome = { storage: { local: { get: async () => ({}), set: async () => {} } } };
const load = (p) => new Function(fs.readFileSync(`${ROOT}/${p}`, 'utf8'))();
installExtensionFixture(chrome);
load('src/lib/languages.js'); load('src/lib/settings.js'); load('src/lib/tts.js');
const { AITrSettings: S, AITrTts: T } = globalThis;

/* 1. 设置：默认关闭，乱填的值被纠正，未知字段不保留 */
const base = S.normalize(null);
assert.equal(base.tts.enabled, false);
assert.equal(base.tts.provider, 'minimax');
assert.equal(base.tts.minimax.region, 'global');
assert.equal('region' in base.tts.openai, false);
const messy = S.normalize({ schemaVersion: 2, tts: { enabled: 'yes', provider: 'nope', minimax: { apiKey: ' k ', region: 'mars', extra: 1 } } });
assert.equal(messy.tts.enabled, false, '只认 true');
assert.equal(messy.tts.provider, 'minimax');
assert.deepEqual(messy.tts.minimax, { apiKey: 'k', model: '', voice: '', region: 'global' });
assert.equal(S.normalize(S.normalize({ schemaVersion: 2, tts: { enabled: true } })).tts.enabled, true, '保存后再读不丢');
console.log('✓ 设置校验');

/* 2. 喇叭出现的条件：打开开关且当前平台有 Key；OpenAI 可以沿用 ChatGPT 的 Key 与地址 */
const on = (tts, extra = {}) => S.normalize({ ...base, ...extra, tts: { ...base.tts, enabled: true, ...tts } });
assert.equal(S.ttsReady(base), false);
assert.equal(S.ttsReady(on({})), false, '没有 Key 不显示');
assert.equal(S.ttsReady({ ...on({ minimax: { apiKey: 'k' } }), tts: { ...on({ minimax: { apiKey: 'k' } }).tts, enabled: false } }), false, '关着不显示');
assert.equal(S.ttsReady(on({ minimax: { apiKey: 'k' } })), true);
assert.equal(S.ttsReady(on({ provider: 'elevenlabs', minimax: { apiKey: 'k' } })), false, 'Key 按平台分开');
const chat = on({ provider: 'openai' }, { openai: { apiKey: 'sk-chat', model: '', baseUrl: 'https://proxy.example/v1' } });
assert.equal(S.ttsReady(chat), true, 'OpenAI 沿用 ChatGPT 的 Key');
assert.equal(S.resolveTts(chat).baseUrl, 'https://proxy.example/v1');
const own = on({ provider: 'openai', openai: { apiKey: 'sk-own' } }, { openai: { apiKey: 'sk-chat', model: '', baseUrl: 'https://proxy.example/v1' } });
assert.equal(S.resolveTts(own).apiKey, 'sk-own');
assert.equal(S.resolveTts(own).baseUrl, 'https://api.openai.com/v1', '自己的语音 Key 用官方地址');
assert.equal(S.resolveTts(on({ minimax: { apiKey: 'k', region: 'cn' } })).baseUrl, 'https://api.minimaxi.com');
console.log('✓ 显示条件与平台参数');

/* 3. 各平台请求形态 */
let cap;
const reply = (response) => {
  globalThis.fetch = async (url, init) => {
    cap = { url, init, body: JSON.parse(init.body) };
    return response();
  };
};
const ok = (json) => () => ({ ok: true, status: 200, json: async () => json, blob: async () => new Blob([new Uint8Array([1, 2, 3])]) });
const bytesOf = async (blob) => [...new Uint8Array(await blob.arrayBuffer())];

reply(ok({ data: { audio: '49443303' }, base_resp: { status_code: 0, status_msg: 'success' } }));
let out = await T.synthesize({ settings: on({ minimax: { apiKey: 'mm' } }), text: ' 你好 ', languageId: 'zh-Hans' });
assert.equal(cap.url, 'https://api.minimax.io/v1/t2a_v2');
assert.equal(cap.init.headers.Authorization, 'Bearer mm');
assert.equal(cap.body.text, '你好');
assert.equal(cap.body.model, 'speech-2.8-turbo');
assert.equal(cap.body.language_boost, 'Chinese');
assert.equal(cap.body.voice_setting.voice_id, 'Chinese (Mandarin)_News_Anchor', '音色留空按语言选');
assert.equal(out.blob.type, 'audio/mpeg');
assert.deepEqual(await bytesOf(out.blob), [0x49, 0x44, 0x33, 0x03], '十六进制音频解码');
await T.synthesize({ settings: on({ minimax: { apiKey: 'mm', voice: 'my_voice' } }), text: 'hi', languageId: 'bn' });
assert.equal(cap.body.voice_setting.voice_id, 'my_voice');
assert.equal(cap.body.language_boost, 'auto');
reply(ok({ data: null, base_resp: { status_code: 1004, status_msg: 'login fail' } }));
await assert.rejects(T.synthesize({ settings: on({ minimax: { apiKey: 'bad' } }), text: 'x' }), (err) => err.action === 'open-options' && /API Key/.test(err.message));
console.log('✓ MiniMax');

reply(ok({}));
out = await T.synthesize({ settings: on({ provider: 'elevenlabs', elevenlabs: { apiKey: 'el' } }), text: 'Bonjour', languageId: 'fr' });
assert.equal(cap.url, 'https://api.elevenlabs.io/v1/text-to-speech/JBFqnCBsd6RMkjVDRZzb?output_format=mp3_44100_128');
assert.equal(cap.init.headers['xi-api-key'], 'el');
assert.deepEqual(cap.body, { text: 'Bonjour', model_id: 'eleven_flash_v2_5', language_code: 'fr' });
await T.synthesize({ settings: on({ provider: 'elevenlabs', elevenlabs: { apiKey: 'el', model: 'eleven_multilingual_v2' } }), text: '你好', languageId: 'zh-Hans' });
assert.equal('language_code' in cap.body, false, 'multilingual_v2 不接受 language_code');
await T.synthesize({ settings: on({ provider: 'elevenlabs', elevenlabs: { apiKey: 'el' } }), text: '你好', languageId: 'zh-Hant' });
assert.equal(cap.body.language_code, 'zh');
console.log('✓ ElevenLabs');

const pcm = Buffer.from([0, 0, 1, 0]).toString('base64');
reply(ok({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data: pcm } }] } }] }));
out = await T.synthesize({ settings: on({ provider: 'gemini', gemini: { apiKey: 'gk' } }), text: 'Hallo' });
assert.equal(cap.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash-lite-tts:generateContent');
assert.equal(cap.init.headers['x-goog-api-key'], 'gk');
assert.deepEqual(cap.body.generationConfig.responseModalities, ['AUDIO']);
assert.equal(cap.body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Kore');
assert.equal(out.blob.type, 'audio/wav');
const wav = await bytesOf(out.blob);
assert.equal(String.fromCharCode(...wav.slice(0, 4)), 'RIFF', '裸 PCM 加上 WAV 头');
assert.equal(wav.length, 44 + 4);
const riff = Buffer.from('RIFF....WAVEfmt ').toString('base64');
reply(ok({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/wav', data: riff } }] } }] }));
out = await T.synthesize({ settings: on({ provider: 'gemini', gemini: { apiKey: 'gk' } }), text: 'Hallo' });
assert.equal((await bytesOf(out.blob)).length, 16, '已经是 WAV 的不再加头');
// 音色写法被拒时换另一种再试一次
let calls = 0;
globalThis.fetch = async (url, init) => {
  calls++;
  cap = { url, init, body: JSON.parse(init.body) };
  if (calls === 1) return { ok: false, status: 400, text: async () => JSON.stringify({ error: { message: 'Invalid JSON payload received. Unknown name "prebuiltVoiceConfig"' } }) };
  return ok({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/wav', data: riff } }] } }] })();
};
await T.synthesize({ settings: on({ provider: 'gemini', gemini: { apiKey: 'gk' } }), text: 'Hallo' });
assert.equal(calls, 2);
assert.deepEqual(cap.body.generationConfig.speechConfig.voiceConfig, { voice: 'Kore' });
console.log('✓ Google Gemini');

reply(ok({}));
await T.synthesize({ settings: chat, text: 'Hello' });
assert.equal(cap.url, 'https://proxy.example/v1/audio/speech');
assert.equal(cap.init.headers.Authorization, 'Bearer sk-chat');
assert.deepEqual(cap.body, { model: 'gpt-4o-mini-tts', input: 'Hello', voice: 'alloy', response_format: 'mp3' });
await T.synthesize({ settings: chat, text: 'x'.repeat(9000) });
assert.equal(cap.body.input.length, 4096, 'OpenAI 一次最多 4096 字');
reply(() => ({ ok: false, status: 401, text: async () => JSON.stringify({ error: { message: 'Incorrect API key' } }) }));
await assert.rejects(T.synthesize({ settings: chat, text: 'x' }), (err) => err.action === 'open-options' && /Incorrect API key/.test(err.message));
console.log('✓ OpenAI');

/* 4. 同一段译文、同样的平台模型音色才复用上一次的音频 */
const s1 = on({ minimax: { apiKey: 'a' } });
assert.equal(T.cacheKey(s1, '你好', 'zh-Hans'), T.cacheKey(on({ minimax: { apiKey: 'b' } }), ' 你好 ', 'zh-Hans'), '换 Key 不算变化');
assert.notEqual(T.cacheKey(s1, '你好', 'zh-Hans'), T.cacheKey(on({ minimax: { apiKey: 'a', voice: 'v' } }), '你好', 'zh-Hans'));
assert.notEqual(T.cacheKey(s1, '你好', 'zh-Hans'), T.cacheKey(s1, '你好！', 'zh-Hans'));
assert.equal(T.cacheKey(s1, 'k').includes('"a"'), false, 'key 里不含 API Key');
console.log('✓ 音频复用');

/* 5. 翻译面板与设置页都加载了 tts.js */
for (const page of ['src/translate/translate.html', 'src/options/options.html']) {
  const html = fs.readFileSync(`${ROOT}/${page}`, 'utf8');
  assert.ok(html.includes('src="../lib/tts.js"') && html.indexOf('src="../lib/settings.js"') < html.indexOf('src="../lib/tts.js"'), page);
}
console.log('✓ 页面引入');
