/** 升级提醒（src/lib/whats-new.js）：哪些升级提醒、记下与清除、弹窗与后台接线。 */
import { installExtensionFixture } from './extension-fixture.mjs';
import fs from 'node:fs';
import assert from 'node:assert/strict';

const ROOT = new URL('..', import.meta.url).pathname;
const store = {};
globalThis.chrome = {
  storage: { local: {
    get: async (k) => (k in store ? { [k]: structuredClone(store[k]) } : {}),
    set: async (o) => Object.assign(store, structuredClone(o)),
    remove: async (k) => { delete store[k]; },
  } },
  runtime: { id: 'test', getManifest: () => ({ version: '2.6.0' }), sendMessage: async () => {} },
};
const read = (p) => fs.readFileSync(`${ROOT}/${p}`, 'utf8');
const load = (p) => new Function(read(p))();
installExtensionFixture(chrome);
for (const file of ['env', 'whats-new']) load(`src/lib/${file}.js`);
const W = globalThis.AITrWhatsNew;
const latest = W.NOTES[0].version;

/* 1. 说明表本身 */
{
  const manifest = JSON.parse(read('manifest.json')).version;
  assert.ok(W.compare(latest, manifest) <= 0, '最新一条说明不能比 manifest 版本还新');
  for (let i = 1; i < W.NOTES.length; i++) assert.equal(W.compare(W.NOTES[i - 1].version, W.NOTES[i].version), 1, '说明按版本从新到旧排');
  for (const note of W.NOTES) {
    assert.ok(note.text.length <= 40, `${note.version} 的说明太长，弹窗里放不下`);
    assert.match(read('../web/public/changelog.html'), new RegExp(`id="v${note.version.replace(/\./g, '-')}"`), `官网更新日志要有 ${note.version} 的条目`);
  }
  assert.match(W.link('2.6.0'), /\/changelog\.html#v2-6-0$/);
  console.log('✓ 说明表从新到旧、不超过 manifest 版本、官网更新日志有对应条目');
}

/* 2. 哪些升级提醒 */
{
  assert.equal(W.noteFor('2.5.0', '2.6.0')?.version, '2.6.0');
  assert.equal(W.noteFor('2.5.3', '2.6.1')?.version, '2.6.0', '跨过有说明的版本直接升到修复版，仍提醒');
  assert.equal(W.noteFor('2.6.0', '2.6.1'), null, '已经是 2.6.0 的用户升修复版不再提醒');
  assert.equal(W.noteFor('2.6.0', '2.6.0'), null);
  assert.equal(W.noteFor('2.6.0', '2.5.0'), null, '降级不提醒');
  assert.equal(W.noteFor(undefined, '2.6.0'), null, '新安装没有旧版本，不提醒');
  assert.equal(W.noteFor('2.4.0', '2.5.0'), null, '没有说明的版本不提醒');
  assert.equal(W.noteFor('2.6.0', '2.7.0')?.version, '2.7.0', '从上一个有说明的版本升上来，提醒新的');
  assert.equal(W.noteFor('2.5.0', '2.7.0')?.version, '2.7.0', '跨过几个有说明的版本时只提醒最新的');
  assert.equal(W.compare('2.10.0', '2.9.0'), 1, '按数字比较版本');
  console.log('✓ 跨过有说明的版本才提醒；修复版、降级、新安装、无说明的版本不提醒');
}

/* 3. 记下、读取与清除 */
{
  await W.onUpdate('2.6.0', '2.6.1');
  assert.equal(await W.pending(), null);
  await W.onUpdate('2.5.0', latest);
  const note = await W.pending();
  assert.equal(note.version, latest);
  assert.match(note.url, new RegExp(`#v${latest.replace(/\./g, '-')}$`));
  await W.dismiss();
  assert.equal(await W.pending(), null, '点 × 后不再出现');
  store[W.KEY] = '1.0.0';
  assert.equal(await W.pending(), null, '记下的版本没有说明（已从表里删掉）时不显示');
  console.log('✓ 升级时记下、弹窗读取、关闭后清除');
}

/* 4. 接线：后台在升级时记下，弹窗引入并显示在使用提示的位置 */
{
  const background = read('src/background.js');
  assert.match(background, /import '\.\/lib\/whats-new\.js';/);
  assert.match(background, /details\.reason === 'update'\) \{[\s\S]*?AITrWhatsNew\.onUpdate\(details\.previousVersion, chrome\.runtime\.getManifest\(\)\.version\)/);
  const html = read('src/popup/popup.html');
  assert.ok(html.indexOf('../lib/env.js') < html.indexOf('../lib/whats-new.js') && html.indexOf('../lib/whats-new.js') < html.indexOf('src="popup.js"'));
  assert.ok(html.indexOf('id="tip"') < html.indexOf('id="news"') && html.indexOf('id="news"') < html.indexOf('id="provider"'), '提醒在使用提示的位置');
  const popup = read('src/popup/popup.js');
  assert.match(popup, /el\.tip\.hidden = Boolean\(news\)/);
  assert.match(popup, /newsClose\.addEventListener\('click', dismissNews\)/);
  const en = JSON.parse(read('i18n/en.json'));
  for (const note of W.NOTES) assert.ok(en[note.text], `界面译文缺「${note.text}」`);
  console.log('✓ 后台升级时记下，弹窗按顺序引入并在使用提示处显示，说明有界面译文');
}
