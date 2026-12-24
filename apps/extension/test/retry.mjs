// 自带 Key 的平台：限流、服务端出错和断网自动再试，等也没用的错误立刻报出来。
import { installExtensionFixture, deepLLanguages } from './extension-fixture.mjs';
import fs from 'node:fs';
import assert from 'node:assert/strict';

const ROOT = new URL('..', import.meta.url).pathname;
globalThis.chrome = {
  storage: { local: { get: async () => ({}), set: async () => {} } },
  runtime: { sendMessage: async () => ({}) },
};
const load = (p) => new Function(fs.readFileSync(`${ROOT}/${p}`, 'utf8'))();
installExtensionFixture(chrome); load('src/lib/languages.js'); load('src/lib/lang.js'); load('src/lib/settings.js'); load('src/lib/providers.js');
const { AITrSettings: S, AITrProviders: P } = globalThis;

// 不真的等：记下每次等多久，时钟随之前进
const realSetTimeout = globalThis.setTimeout;
let clock = 1_800_000_000_000;
let waits = [];
let onWait = null;
Date.now = () => clock;
globalThis.setTimeout = (fn, ms) => { waits.push(ms); clock += ms; onWait?.(); return realSetTimeout(fn, 0); };

const failed = (status, message = '', headers = {}) => () => ({
  ok: false, status, headers: new Headers(headers), json: async () => ({ error: { message } }),
});
const offline = () => { throw new TypeError('Failed to fetch'); };
const chat = (content) => () => ({ ok: true, status: 200, json: async () => ({ choices: [{ finish_reason: 'stop', message: { content } }] }) });
let sent = 0;
/** 依次给出这些回复，最后一个一直重复。 */
const replies = (...list) => {
  sent = 0;
  waits = [];
  globalThis.fetch = async () => list[Math.min(sent++, list.length - 1)]();
};

const deepseek = S.normalize({ provider: 'deepseek', stream: false, cache: false, deepseek: { apiKey: 'sk-test' } });
const batch = (signal) => P.translateBatch({ texts: ['a', 'b'], settings: deepseek, targetId: 'zh-Hans', signal });
const ok = chat('["一","二"]');

/* 1. 暂时性失败：隔一会儿再试，最多两次；断网只再试一次 */
{
  for (const failure of [failed(429, 'Rate limit reached'), failed(503, 'overloaded'), offline]) {
    replies(failure, ok);
    assert.deepEqual(await batch(), ['一', '二']);
    assert.deepEqual([sent, waits], [2, [1000]]);
  }
  replies(failed(500), failed(502), ok);
  assert.deepEqual(await batch(), ['一', '二']);
  assert.deepEqual(waits, [1000, 3000]);
  replies(failed(503, 'overloaded'));
  await assert.rejects(batch(), /服务端错误（503）（overloaded）/);
  assert.equal(sent, 3);
  replies(offline);
  await assert.rejects(batch(), /无法连接/);
  assert.equal(sent, 2);
  console.log('✓ 限流、服务端出错、断网自动再试，一直失败照常报错');
}

/* 2. Retry-After：照服务端说的等；要等太久就直接报错 */
{
  replies(failed(429, 'Rate limit reached', { 'retry-after': '4' }), ok);
  await batch();
  assert.deepEqual(waits, [4000]);
  replies(failed(429, 'Rate limit reached', { 'retry-after': '60' }), ok);
  await assert.rejects(batch(), /请求太频繁/);
  assert.equal(sent, 1);
  console.log('✓ 遵守 Retry-After，太久的不等');
}

/* 3. 等也没用的：额度用完、Key 无效、余额不足、参数错误、拖了很久才失败的 */
{
  const slow = () => { clock += 20_000; return failed(504, 'gateway timeout')(); };
  for (const failure of [failed(429, 'You exceeded your current quota'), failed(401), failed(402), failed(404), failed(400, 'bad request'), slow]) {
    replies(failure, ok);
    await assert.rejects(batch());
    assert.deepEqual([sent, waits], [1, []]);
  }
  console.log('✓ 额度、Key、参数类错误与超时不重试');
}

/* 4. 等待中取消：立刻结束，不再发请求 */
{
  const controller = new AbortController();
  onWait = () => queueMicrotask(() => controller.abort());
  replies(failed(503), ok);
  await assert.rejects(batch(controller.signal), (err) => err.name === 'AbortError');
  onWait = null;
  assert.equal(sent, 1);
  console.log('✓ 等待中可以取消');
}

/* 5. 流式输出开始之前的失败同样重试；实时字幕和「测试连接」不重试 */
{
  const stream = () => ({ ok: true, status: 200, body: new Response('data: {"choices":[{"delta":{"content":"你好"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n').body });
  replies(failed(503), stream);
  let text = '';
  for await (const chunk of P.translate({ text: 'Hello', settings: { ...deepseek, stream: true }, targetId: 'zh-Hans' })) text += chunk;
  assert.equal(text, '你好');
  replies(failed(503), chat('你好'));
  await assert.rejects(P.translateCaption({ text: 'Hello', settings: deepseek }), /503/);
  assert.equal(sent, 1);
  replies(failed(503), chat('你好'));
  await assert.rejects(P.testConnection({ settings: deepseek }), /503/);
  assert.equal(sent, 1);
  console.log('✓ 流式请求可重试；实时字幕与测试连接立刻报错');
}

/* 6. DeepL：查语言和翻译两步都重试；本月额度用完不重试 */
{
  const deepl = S.normalize({ provider: 'deepl', cache: false, deepl: { apiKey: 'key:fx' } });
  const run = () => P.translateBatch({ texts: ['a'], settings: deepl, targetId: 'zh-Hans' });
  const languages = () => ({ ok: true, status: 200, json: async () => deepLLanguages });
  const translated = () => ({ ok: true, status: 200, json: async () => ({ translations: [{ text: '一' }] }) });
  replies(failed(429, 'Too many requests'), languages, failed(503), translated);
  assert.deepEqual(await run(), ['一']);
  assert.deepEqual([sent, waits], [4, [1000, 3000]], '语言列表取到后不再重取');
  replies(failed(456));
  await assert.rejects(run(), /额度已用完/);
  assert.equal(sent, 1);
  console.log('✓ DeepL 同样重试，额度用完立刻报错');
}
