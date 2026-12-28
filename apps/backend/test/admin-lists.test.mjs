/** 管理端共用部件：时间范围（预设、自定义、全部）、跨页面沿用、排序、筛选与分页。 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { createAdminSession, markVerified, validateAdminSession } from '../src/admin/auth.js';
import { readSort } from '../src/admin/listing.js';
import { parseRangeToken, rangeToken, readRange, resolveRange, sumBuckets } from '../src/admin/range.js';
import { overviewReport } from '../src/admin/reports.js';
import { sortRows } from '../ui/admin/components.js';
import { browser, buildApp, createTestPool, resetData } from './helpers.mjs';

let pool;
before(async () => { pool = await createTestPool(); });
after(async () => { await pool?.end(); });
beforeEach(async () => { await resetData(pool); await pool.query('TRUNCATE guest_claims, orders, admin_audit, expenses CASCADE'); });

const CHROME = 'hogimafgjmlpdlnepojgigjkhaccbcbj';
const EDGE = 'mojcgjimlkkbohomcijkmoefpeekmohe';
const member = async (name, at = 'now()') => (await pool.query(
  `INSERT INTO users (email, username, created_at) VALUES ($1, $2, ${at}) RETURNING id`, [`${name}@example.com`, name])).rows[0].id;
const install = async (name, age, { country = null, extensionId = CHROME, version = '2.7.0' } = {}) => {
  const { rows: [{ id }] } = await pool.query(`INSERT INTO users (kind, username, created_at) VALUES ('guest', $1, now() - $2::interval) RETURNING id`, [name, age]);
  await pool.query(`INSERT INTO guest_claims (user_id, guest_id, ip_hash, outcome, granted_units, country, ui_lang, extension_id, ext_version, created_at)
    VALUES ($1, $1, 'hash', 'granted', 25000, $2, 'en', $3, $4, now() - $5::interval)`, [id, country, extensionId, version, age]);
  return id;
};
const usage = (userId, age, chars = 100) => pool.query(
  `INSERT INTO usage_events (user_id, kind, chars, cost_units, status, created_at) VALUES ($1, 'text', $2::int, $2::int, 'ok', now() - $3::interval)`, [userId, chars, age]);

async function adminBrowser() {
  const { app, config } = buildApp({ pool });
  const id = await member('boss');
  await pool.query('INSERT INTO admins (user_id) VALUES ($1)', [id]);
  const token = await createAdminSession(pool, id);
  await markVerified(pool, (await validateAdminSession(pool, token)).session.id);
  const a = browser(app, config, config.adminOrigin);
  a.jar.set('huaci_admin', token);
  return a;
}
const firstCells = (page, name, index) => [...(page.match(new RegExp(`<table data-table="${name}">[\\s\\S]*?<tbody>([\\s\\S]*?)</tbody>`))?.[1] || '').matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)]
  .map(([, row]) => [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)][index][1].replace(/<[^>]+>/g, '').trim());

/** 首页「最近安装」：按顺序取出每张卡片的名字，或某个人的整张卡片（纯文字）。 */
const recentCards = (page) => [...page.matchAll(/<li class="recent-card">([\s\S]*?)<\/li>/g)].map(([, card]) => card);
const recentNames = (page) => recentCards(page).map((card) => card.match(/<a href="\/users\/[^"]+">([^<]+)<\/a>/)?.[1]);
const cardOf = (page, name) => recentCards(page).find((card) => card.includes(`>${name}</a>`)).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

test('时间范围：只接受预设或有效日期，起止填反时对调；Cookie 里的写法可还原', () => {
  assert.deepEqual(readRange({ range: '7d', from: '2026-01-01' }), { key: '7d' }, '预设优先');
  assert.deepEqual(readRange({ from: '2026-03-05', to: '2026-03-01' }), { key: 'custom', from: '2026-03-01', to: '2026-03-05' });
  assert.deepEqual(readRange({ to: '2026-03-01' }), { key: 'custom', from: '', to: '2026-03-01' });
  for (const bad of [{}, { range: 'toString' }, { range: "7d' OR 1" }, { from: '2026-02-30' }, { from: '2026-2-3' }]) assert.equal(readRange(bad), null);
  for (const range of [{ key: 'all' }, { key: 'custom', from: '2026-03-01', to: '' }, { key: 'custom', from: '2026-03-01', to: '2026-03-05' }]) {
    assert.deepEqual(parseRangeToken(rangeToken(range)), range);
  }
  assert.equal(parseRangeToken('garbage'), null);
});

test('时间范围：按报表时区换算边界；全部时间从最早的数据算起且没有上一周期；长范围按周、按月分组', async () => {
  const timeZone = 'Asia/Shanghai';
  const now = new Date('2026-12-28T02:00:00Z');
  const at = (picked) => resolveRange(pool, picked, { timeZone, now });
  await member('early', "'2026-09-30T17:00:00Z'"); // 北京时间 10/01 01:00

  const week = await at({ key: '7d' });
  assert.deepEqual([week.fromDay, week.toDay, week.from.toISOString(), week.to.toISOString()], ['2026-12-22', '2026-12-28', '2026-12-21T16:00:00.000Z', '2026-12-28T16:00:00.000Z']);
  assert.deepEqual([week.previous.labels[0], week.previous.labels.at(-1)], ['2026-12-15', '2026-12-21']);
  const last = await at({ key: 'last_month' });
  assert.deepEqual([last.fromDay, last.toDay], ['2026-11-01', '2026-11-30']);
  const today = await at({ key: 'today' });
  assert.deepEqual([today.fromDay, today.labels.length], ['2026-12-28', 1]);

  const all = await at({ key: 'all' });
  assert.deepEqual([all.fromDay, all.toDay, all.previous, all.from.getTime()], ['2026-10-01', '2026-12-28', null, 0]);
  const custom = await at({ key: 'custom', from: '2026-12-01', to: '2027-05-01' });
  assert.deepEqual([custom.fromDay, custom.toDay], ['2026-12-01', '2026-12-28'], '结束日期不超过今天');
  assert.equal((await at({ key: 'custom', from: '1999-01-01', to: '' })).fromDay, '2026-10-01', '早于最早数据时从最早的数据画起');

  await member('first', "'2026-01-07T04:00:00Z'");
  const long = await at({ key: 'all' });
  assert.equal(long.unit, 'week');
  assert.deepEqual(long.buckets[0], { key: '2026-01-05', from: '2026-01-07', to: '2026-01-11' }, '周从周一开始，首尾按范围截断');
  await member('ancient', "'2023-06-15T04:00:00Z'");
  const months = await at({ key: 'all' });
  assert.deepEqual([months.unit, months.buckets[0].key], ['month', '2023-06-01']);

  // 数据库分组与内存分组使用同一套起始日期
  const report = await overviewReport(pool, months);
  assert.deepEqual(report.series.filter((row) => row.members).map((row) => [row.key, row.members]), [['2023-06-01', 1], ['2026-01-01', 1], ['2026-10-01', 1]]);
  assert.equal(report.previous, null);
  const sums = sumBuckets([{ day: '2026-10-01', n: 2n }, { day: '2026-10-31', n: 3n }], months, ['n']);
  assert.equal(sums.find((row) => row.key === '2026-10-01').n, 5n);
});

test('排序：只接受声明的列；空值始终在最后；数值、版本号与 BigInt 按大小比较', () => {
  assert.deepEqual(readSort('-cost', ['cost'], 'name'), { key: 'cost', desc: true });
  assert.deepEqual(readSort('cost; DROP TABLE users', ['cost', 'name'], '-name'), { key: 'name', desc: true });
  const by = (values, desc) => sortRows(values.map((v) => ({ v })), { value: (r) => r.v }, desc).map((r) => r.v);
  assert.deepEqual(by(['2.10.0', null, '2.3.0'], true), ['2.10.0', '2.3.0', null]);
  assert.deepEqual(by(['2.10.0', '', '2.3.0'], false), ['2.3.0', '2.10.0', '']);
  assert.deepEqual(by([3n, 20n, 1n], true), [20n, 3n, 1n]);
});

test('首页的安装列表与指标跟随同一个时间范围；选过的范围换页面后沿用', async () => {
  const a = await adminBrowser();
  await install('recent', '2 days');
  await install('older', '20 days');
  await install('oldest', '300 days');
  const names = (page) => (page.includes('id="recent-installs"') ? recentNames(page) : firstCells(page, 'installs', 1));
  const kpi = (page) => page.match(/href="\/installs">安装<\/a>[\s\S]*?<strong>(\d+)<\/strong>/)[1];

  let page = await a.text('/');
  assert.deepEqual([names(page), kpi(page)], [['recent', 'older'], '2'], '默认近 30 天');
  page = await a.text('/?range=7d');
  assert.deepEqual([names(page), kpi(page)], [['recent'], '1']);
  assert.match(page, /<a href="\/\?range=7d" aria-current="true">7 天<\/a>/);
  assert.deepEqual(names(await a.text('/installs')), ['recent'], '安装页沿用 7 天');
  page = await a.text('/?range=all');
  assert.deepEqual([names(page), kpi(page)], [['recent', 'older', 'oldest'], '3']);
  assert.doesNotMatch(page, /class="delta/, '全部时间没有环比');

  const day = (n) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
  page = await a.text(`/installs?from=${day(25)}&to=${day(15)}`);
  assert.deepEqual(names(page), ['older'], '自定义起止日期');
  assert.match(page, /<details class="range-custom" data-active data-range-picker/);
  assert.deepEqual(names(await a.text('/')), ['older'], '自定义范围同样沿用');
  assert.match(await a.text('/users'), /data-range="all"/, '用户名单不受报表范围影响');
});

test('首页最近安装：卡片显示安装后的使用、点数与异常，可快捷筛选，汇总与每天的次数不受筛选影响', async () => {
  const a = await adminBrowser();
  const grant = async (userId, units) => (await pool.query(
    `INSERT INTO credit_ledger (user_id, entry_type, amount_units, idempotency_key) VALUES ($1, 'guest_grant', $2, $3) RETURNING id`, [userId, units, `g:${userId}`])).rows[0].id;
  // 用过的访客：3 次划词 + 1 次 PDF，装完 10 分钟开始用；50 点里用掉 0.80 点；之后点数以外的原因被拒一次
  const active = await install('active', '2 days', { country: 'JP' });
  await pool.query(`UPDATE guest_claims SET browser = 'chrome', browser_major = 142, os = 'macos' WHERE user_id = $1`, [active]);
  await pool.query(`INSERT INTO usage_events (user_id, kind, surface, chars, cost_units, status, created_at)
    SELECT $1, 'text', s, 4000, 100, 'ok', now() - interval '2 days' + interval '10 minutes' * n FROM (VALUES ('selection', 1), ('selection', 2), ('selection', 3), ('pdf', 4)) v(s, n)`, [active]);
  await usage(active, '40 days', 999); // 安装之前的用量不算
  const activeGrant = await grant(active, 25000);
  await pool.query(`INSERT INTO credit_ledger (user_id, entry_type, amount_units, grant_id, idempotency_key) VALUES ($1, 'usage', -400, $2, 'u1')`, [active, activeGrant]);
  await install('idle', '1 day');
  await grant((await pool.query("SELECT id FROM users WHERE username = 'idle'")).rows[0].id, 25000);
  // 点数用完后被拒两次
  const empty = await install('empty', '1 day');
  const emptyGrant = await grant(empty, 500);
  await pool.query(`INSERT INTO credit_ledger (user_id, entry_type, amount_units, grant_id, idempotency_key) VALUES ($1, 'usage', -500, $2, 'u2')`, [empty, emptyGrant]);
  await usage(empty, '20 hours');
  await pool.query(`INSERT INTO usage_rejections (user_id, reason, chars) SELECT $1, 'insufficient_credits', 10 FROM generate_series(1, 2)`, [empty]);
  // 买了一次性方案的注册用户：按订阅显示
  const payer = await install('payer', '5 days');
  await pool.query(`UPDATE users SET kind = 'member', email = 'payer@example.com' WHERE id = $1`, [payer]);
  await pool.query(`INSERT INTO orders (user_id, provider, provider_order_id, plan, amount, currency, status, created_at) VALUES ($1, 'creem', 'o1', 'month_pass', 299, 'USD', 'paid', now() - interval '4 days')`, [payer]);
  await pool.query(`UPDATE guest_claims SET outcome = 'ip_limited', granted_units = 0 WHERE user_id = $1`, [payer]);

  const page = await a.text('/?range=30d');
  assert.deepEqual(recentNames(page).slice(2), ['active', 'payer@example.com']);
  const card = cardOf(page, 'active');
  assert.match(card, /^C active 访客 \d\d:\d\d Chrome 142 · macOS · 2\.7\.0 · 日本 · 英语 /);
  assert.match(card, /4 次 · 1\.6 万字 · 装完 10 分钟开始用 最近使用 \S+/, '用量只算安装之后，写明最近使用');
  assert.match(card, /划词 75% · PDF 25% 剩 49\.20 \/ 50 点/);
  assert.match(page, /aria-label="已完成：安装、使用"/);
  assert.match(cardOf(page, 'idle'), /还没用过 剩 50 \/ 50 点$/);
  assert.match(cardOf(page, 'empty'), /剩 0 \/ 1 点 点数用完，之后被拒 2 次$/);
  const paid = cardOf(page, 'payer@example.com');
  assert.match(paid, /订阅 .*地区未记录 · 英语/);
  assert.match(paid, /无限使用 同一网络第 1 次安装，超出领取次数$/);
  assert.match(page, /安装<\/dt><dd>4<\/dd><small>Chrome 4<\/small>/);
  assert.match(page, /<div class="recent-scroll" tabindex="0"/, '列表在模块里滚动');
  assert.match(page, /已开始使用<\/dt><dd>50\.0%<\/dd><small>2 次，一半在 2 小时内开始/);

  const filtered = async (show) => recentNames(await a.text(`/?show=${show}`)).sort();
  assert.deepEqual(await filtered('used'), ['active', 'empty']);
  assert.deepEqual(await filtered('idle'), ['idle', 'payer@example.com']);
  assert.deepEqual(await filtered('member'), ['payer@example.com']);
  assert.deepEqual(await filtered('subscribed'), ['payer@example.com']);
  assert.equal((await filtered('constructor')).length, 4, '无效筛选按全部处理');
  const issues = await a.text('/?show=issue');
  assert.deepEqual(recentNames(issues).sort(), ['empty', 'payer@example.com']);
  assert.match(issues, /安装<\/dt><dd>4<\/dd>/, '汇总不受筛选影响');
  assert.match(issues, /2 次安装 · 1 人已使用/, '每天的次数也不受筛选影响');
  assert.match(issues, /<a class="panel-action" href="\/installs\?issue=yes">在安装页查看/);
  assert.match(issues, /<a href="\/\?show=issue&amp;range=7d">7 天<\/a>/, '换时间范围保留筛选');
  assert.deepEqual(firstCells(await a.text('/installs?issue=yes'), 'installs', 1).sort(), ['empty', 'payer'], '安装页同样可以筛选');
});

test('首页最近安装全部列出；最近使用按最后一次使用排列，包含更早安装和只在网页注册的用户', async () => {
  const a = await adminBrowser();
  for (let i = 0; i < 30; i += 1) await install(`bulk${i}`, `${i + 1} hours`);
  const old = await install('oldtimer', '200 days', { country: 'JP', version: '2.6.0' });
  await usage(old, '199 days', 5000); // 范围外的用量不算
  await usage(old, '2 hours', 300);
  await pool.query(`INSERT INTO user_extensions (user_id, extension_id, version, version_seen_at, last_seen_at) VALUES ($1, $2, '2.7.0', now(), now())`, [old, CHROME]);
  const web = await member('webonly');
  await usage(web, '1 hour', 20_000);
  await pool.query(`INSERT INTO usage_rejections (user_id, reason, chars) VALUES ($1, 'too_long', 9000)`, [web]);

  const installs = await a.text('/?range=30d');
  assert.equal(recentNames(installs).length, 30, '范围内全部列出，不只最近几次');
  assert.match(installs, /data-total="30">共 30 次</);
  assert.ok(!recentNames(installs).includes('oldtimer'));

  const page = await a.text('/?view=used');
  assert.deepEqual(recentNames(page), ['webonly@example.com', 'oldtimer'], '最近用过的在前');
  assert.match(cardOf(page, 'oldtimer'), /访客 (?:2 小时前|昨天 \d\d:\d\d) .*2\.7\.0 · 日本 · 英语 1 次 · 300 字 安装于 \d{4}\/\d+\/\d+/, '用量只算所选范围；版本是现在用的');
  assert.match(cardOf(page, 'webonly@example.com'), /已注册 (?:1 小时前|昨天 \d\d:\d\d) .*1 次 · 2\.0 万字 没有安装记录 .*超过单次字数上限，被拒 1 次$/);
  assert.match(page, /使用人数<\/dt><dd>2<\/dd>[\s\S]*翻译<\/dt><dd>2 次<\/dd><small>2\.0 万字[\s\S]*注册用户<\/dt><dd>1<\/dd><small>占 50\.0%/);
  assert.match(page, /活跃用户<\/a>[\s\S]*?<strong>2<\/strong>/, '人数与活跃用户指标一致');
  assert.match(page, /<a class="panel-action" href="\/api-usage\/users\?sort=-last">按用户查看/);
  assert.deepEqual(recentNames(await a.text('/?view=used&show=guest')), ['oldtimer']);
  const issue = await a.text('/?view=used&show=issue');
  assert.deepEqual(recentNames(issue), ['webonly@example.com']);
  assert.match(issue, /使用人数<\/dt><dd>2</, '汇总不受筛选影响');
  assert.match(issue, /<a href="\/">最近安装<\/a>/, '切回最近安装时去掉筛选');
  assert.equal(recentNames(await a.text('/?view=used&range=all')).length, 2);
});

test('操作审计：操作、对象与详情写成可读文字，不显示 JSON', async () => {
  const a = await adminBrowser();
  const user = await member('audited');
  await a.post('/expenses', { category: 'server', amount: '160', recurring: 'none', start_date: '2026-11-09', note: 'vps费用' });
  await a.post('/expenses', { category: 'domain', amount: '12', recurring: 'yearly', start_date: '2026-01-01' });
  await a.post(`/users/${user}/credits`, { amount: '30.5', reason: '补偿' });
  await a.post('/settings', { guest_credits: '66', hosted_enabled: 'false', api_cost_source: 'bills', price_monthly_original: '3.99', reason: '调整' });
  await a.post(`/users/${user}/delete`, { confirm: 'audited@example.com', reason: '本人要求' });
  await pool.query(`INSERT INTO admin_audit (action, target_type, target_id, reason, detail) VALUES ('future.action', 'thing', 'abcdefghij', 'cli', '{"a": {"b": true}, "c": null}')`);

  const page = await a.text('/audit');
  const rows = [...page.match(/<table data-table="audit">[\s\S]*?<tbody>([\s\S]*?)<\/tbody>/)[1].matchAll(/<tr>([\s\S]*?)<\/tr>/g)]
    .map(([, row]) => [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].slice(2).map(([, cell]) => cell.replace(/<\/div>/g, '|').replace(/<[^>]+>/g, '').trim()));
  const find = (action) => rows.filter((row) => row[0] === action);
  const expenses = find('录入支出');
  assert.deepEqual(expenses[1], ['录入支出', '服务器 US$160.00 · vps费用', '', '服务器 · US$160.00 · 一次性|2026/11/09|备注：vps费用|']);
  assert.equal(expenses[0][3], '域名 · US$12.00 · 每年|2026/01/01 起，持续|');
  assert.deepEqual([find('补发点数')[0][2], find('补发点数')[0][3]], ['补偿', '补发 30.50 点|']);
  const settings = find('修改规则配置')[0];
  assert.equal(settings[1], '规则与服务配置');
  for (const line of [/访客赠送点数：[\d.]+ → 66\.00/, /启用托管翻译：启用 → 停用/, /利润表的模型成本：按用量估算 → 按录入的模型 API 账单/, /月付原价（划线价）：未填 → 3\.99/]) assert.match(settings[3], line);
  assert.match(find('删除用户')[0][1], /^已删除的用户 [0-9a-f]{8}$/);
  assert.match(find('删除用户')[0][3], /^注册用户\|已删除：.*点数流水 1.*\|保留：无\|$/);
  assert.equal(find('future.action')[0][3], 'a.b：是|c：无|', '没有专门写法的内容也不显示 JSON');
  assert.doesNotMatch(page, /&quot;|amountCents|startDate|\{/);
  assert.match(page, /<option value="expense\.create">录入支出<\/option>/);
});

test('SQL 判断有效权益与逐个用户计算一致：一次性方案按付款先后接续', async () => {
  const { activeSubscription, entitledSql } = await import('../src/billing/entitlements.js');
  const order = (userId, id, plan, age, status = 'paid') => pool.query(
    `INSERT INTO orders (user_id, provider, provider_order_id, plan, amount, currency, status, created_at) VALUES ($1, 'creem', $2, $3, 299, 'USD', $4, now() - $5::interval)`, [userId, id, plan, status, age]);
  const [stacked, lapsed, refunded, gap, subscriber] = await Promise.all(['stacked', 'lapsed', 'refunded', 'gap', 'subscriber'].map((name) => member(name)));
  // 两笔月付同一天买：单看每笔都过期了，接续后还有效
  await order(stacked, 's1', 'month_pass', '40 days');
  await order(stacked, 's2', 'month_pass', '39 days');
  await order(lapsed, 'l1', 'month_pass', '31 days');
  await order(refunded, 'r1', 'year_pass', '5 days', 'refunded');
  await order(gap, 'g1', 'month_pass', '200 days');
  await order(gap, 'g2', 'month_pass', '10 days');
  await pool.query(`INSERT INTO subscriptions (user_id, provider, provider_subscription_id, plan, status, current_period_end, last_event_at) VALUES ($1, 'creem', 'x', 'monthly', 'active', now() + interval '1 day', now())`, [subscriber]);
  const { rows } = await pool.query(`SELECT id, username, ${entitledSql('u.id')} AS entitled FROM users u ORDER BY username`);
  for (const row of rows) assert.equal(row.entitled, Boolean(await activeSubscription(pool, row.id)), row.username);
  assert.deepEqual(rows.filter((r) => r.entitled).map((r) => r.username), ['gap', 'stacked', 'subscriber']);
});

test('安装列表：可筛选、可按任意列排序，翻页与换范围时保留其他条件', async () => {
  const a = await adminBrowser();
  const heavy = await install('heavy', '3 days', { country: 'JP', extensionId: EDGE, version: '2.10.0' });
  await usage(heavy, '1 day');
  await usage(heavy, '1 day');
  await install('light', '1 day', { country: 'US' });
  const names = async (query) => firstCells(await a.text(`/installs?range=30d&${query}`), 'installs', 1);
  assert.deepEqual(await names(''), ['light', 'heavy'], '默认最新的在前');
  assert.deepEqual(await names('sort=-requests'), ['heavy', 'light']);
  assert.deepEqual(await names('sort=-version'), ['heavy', 'light'], '2.10.0 比 2.7.0 新');
  assert.deepEqual(await names('sort=country'), ['heavy', 'light']);
  assert.deepEqual(await names('used=no'), ['light']);
  assert.deepEqual(await names('browser=edge'), ['heavy']);
  assert.deepEqual(await names('country=US'), ['light']);
  assert.deepEqual(await names('q=hea'), ['heavy']);
  assert.deepEqual(await names('status=subscribed'), []);

  await pool.query(`INSERT INTO guest_claims (ip_hash, outcome, granted_units, created_at) SELECT 'bulk', 'granted', 0, now() - interval '5 days' FROM generate_series(1, 60)`);
  const page = await a.text('/installs?range=30d&sort=time&q=&status=');
  assert.match(page, /共 62 次 · 第 1 \/ 2 页/);
  assert.match(page, /href="\/installs\?range=30d&amp;sort=time&amp;page=2#table-installs">下一页/, '空参数不带进链接');
  assert.match(page, /<a href="\/installs\?range=all&amp;sort=time">全部<\/a>/, '换范围保留排序并回到第一页');
  assert.match(page, /<input type="hidden" name="sort" value="time">/, '筛选时保留排序');
});

test('每个列表页的所有数据列都能排序，默认排序标在表头上', async () => {
  const a = await adminBrowser();
  const id = await install('someone', '1 day', { country: 'JP' });
  await usage(id, '1 hour');
  const pages = ['/', '/installs', '/audience', '/features', '/features?tab=shared', '/api-usage', '/api-usage/users', '/performance', '/events', '/events?tab=payments', '/expenses',
    '/subscriptions', '/subscriptions?tab=orders', '/ledger', '/ledger?tab=expense', '/ledger?tab=requests', '/users', '/radar', '/audit',
    `/users/${id}?tab=usage`, `/users/${id}?tab=credits`, `/users/${id}?tab=installs`];
  let checked = 0;
  for (const path of pages) {
    const page = await a.text(path);
    for (const [, name, head] of page.matchAll(/<table data-table="([^"]+)">\s*<thead>([\s\S]*?)<\/thead>/g)) {
      const cells = [...head.matchAll(/<th([^>]*)>([\s\S]*?)<\/th>/g)];
      assert.equal(cells.filter(([, attrs]) => attrs.includes('aria-sort')).length, 1, `${path} 的 ${name} 标出当前排序`);
      for (const [, , label] of cells) {
        const link = label.match(/href="([^"]+)"/)?.[1];
        if (!link) { assert.ok(['', '详情'].includes(label), `${path} 的 ${name}「${label}」不能排序`); continue; }
        const res = await a.get(link.replaceAll('&amp;', '&'));
        assert.equal(res.status, 200, `${path} 的 ${name} 按 ${label} 排序`);
        checked += 1;
      }
    }
    assert.doesNotMatch(page, /<table(?! data-table=)/, `${path} 没有绕过共用部件的表格`);
  }
  assert.ok(checked > 120, `共检查 ${checked} 个表头`);
});
