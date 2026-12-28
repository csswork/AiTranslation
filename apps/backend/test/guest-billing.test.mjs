import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import { resolveRange } from '../src/admin/range.js';
import { apiReport } from '../src/admin/reports.js';
import { handleCreemEvent } from '../src/billing/creem.js';
import { networkOf } from '../src/guest/index.js';
import { creditBalance } from '../src/credits/ledger.js';
import { browser, buildApp, createTestPool, resetData, signInWithEmail, testConfig } from './helpers.mjs';

let pool;
before(async () => { pool = await createTestPool(); });
after(async () => { await pool?.end(); });
beforeEach(async () => { await resetData(pool); });

const EXT_ID = 'abcdefghijklmnopabcdefghijklmnop';
const ORIGIN = `chrome-extension://${EXT_ID}`;
const REDIRECT = `${ORIGIN}/src/auth/callback.html`;
const config = testConfig({ TRUST_PROXY: '1' });

function api(app, path, { method = 'GET', token, body, ip = '203.0.113.7' } = {}) {
  const headers = { origin: ORIGIN, 'x-forwarded-for': ip };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers['content-type'] = 'application/json';
  return app.request(new URL(`/api/extension${path}`, config.appOrigin), { method, headers, body: body ? JSON.stringify(body) : undefined });
}

const guest = async (app, ip) => (await api(app, '/guest', { method: 'POST', ip })).json();
const linkOf = (welcomeUrl) => new URL(welcomeUrl).search;

function fakeHosted() {
  return async ({ texts, target }) => ({
    translations: texts.map((t) => `[${target}] ${t}`),
    meta: { providerKey: 'primary', provider: 'deepseek', model: 'deepseek-flash', inputTokens: 1_000_000, cachedTokens: 0, outputTokens: 1_000_000, latencyMs: 9, fellBack: false },
  });
}

const PRODUCTS = { monthly: 'prod_month', yearly: 'prod_year', month_pass: 'prod_month_pass', year_pass: 'prod_year_pass' };
function fakeCreem({ secret = 'whsec_test' } = {}) {
  const calls = [];
  return {
    calls,
    secret,
    testMode: true,
    plans: Object.keys(PRODUCTS),
    planOf: (id) => Object.entries(PRODUCTS).find(([, p]) => p === id)?.[0] || null,
    async createCheckout(args) { calls.push(['checkout', args]); return 'https://checkout.creem.io/ch_test'; },
    async customerPortal(customerId) { calls.push(['portal', customerId]); return 'https://creem.io/my-orders/login/x'; },
    verifyWebhook(raw, signature) { return signature === createHmac('sha256', secret).update(raw).digest('hex'); },
  };
}

const sign = (secret, raw) => createHmac('sha256', secret).update(raw).digest('hex');
const webhook = (app, creem, event, signature) => {
  const raw = JSON.stringify(event);
  return app.request(new URL('/webhooks/creem', config.appOrigin), {
    method: 'POST', headers: { 'content-type': 'application/json', 'creem-signature': signature ?? sign(creem.secret, raw) }, body: raw,
  });
};

async function extensionLogin(app, mailbox, email, guestToken) {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  await pool.query("UPDATE email_codes SET created_at = now() - interval '2 minutes'");
  const b = await signInWithEmail(app, config, mailbox, email);
  await b.get(`/extension/authorize?redirect_uri=${encodeURIComponent(REDIRECT)}&code_challenge=${challenge}&code_challenge_method=S256&state=s`);
  const res = await b.post('/extension/authorize/confirm', { decision: 'approve' });
  const code = new URL(res.headers.get('location')).searchParams.get('code');
  const token = await api(app, '/token', { method: 'POST', body: { code, code_verifier: verifier, redirect_uri: REDIRECT, guest_token: guestToken } });
  return { ...(await token.json()), browser: b };
}

test('IPv6 按 /64 计数，IPv4 映射地址按 IPv4', () => {
  assert.equal(networkOf('2001:db8:1:2:3:4:5:6'), '2001:db8:1:2::/64');
  assert.equal(networkOf('2001:db8:1:2::9'), '2001:db8:1:2::/64');
  assert.equal(networkOf('::ffff:198.51.100.4'), '198.51.100.4');
});

test('访客：安装即得点数，可直接托管翻译；同一网络超过次数、全站当日总量满后不再发放', async () => {
  const { app, settings } = buildApp({ pool, config, hosted: fakeHosted() });
  const first = await guest(app, '198.51.100.1');
  assert.equal(first.outcome, 'granted');
  assert.equal(first.granted, '50.00');
  assert.match(first.welcomeUrl, /^http:\/\/localhost:8787\/welcome\?link=/);

  let me = await (await api(app, '/me', { token: first.token })).json();
  assert.equal(me.kind, 'guest');
  assert.equal(me.username, '', '访客不显示自动生成的用户名');
  assert.equal(me.credits.balance, '50.00');

  const res = await api(app, '/translate', { method: 'POST', token: first.token, body: { texts: ['Hello'], target: 'fr' } });
  assert.equal(res.status, 200);
  me = await res.json();
  assert.equal(me.credits.balance, '49.99');
  const { rows: [event] } = await pool.query('SELECT audience, provider, model, input_tokens, output_tokens, cost_micros, latency_ms FROM usage_events');
  assert.deepEqual(event, { audience: 'guest', provider: 'deepseek', model: 'deepseek-flash', input_tokens: 1_000_000, output_tokens: 1_000_000, cost_micros: '1500000', latency_ms: 9 });

  // 同一网络 30 天内最多 3 次
  await guest(app, '198.51.100.1');
  await guest(app, '198.51.100.1');
  const fourth = await guest(app, '198.51.100.1');
  assert.equal(fourth.outcome, 'ip_limited');
  assert.equal(fourth.granted, '0.00');
  assert.equal((await (await api(app, '/me', { token: fourth.token })).json()).credits.balance, '0.00');

  await settings.set('guest_daily_cap', '3');
  const capped = await guest(app, '198.51.100.99');
  assert.equal(capped.outcome, 'daily_cap');
  await settings.set('guest_daily_cap', '100');
  await settings.set('guest_credits', '80');
  assert.equal((await guest(app, '198.51.100.99')).granted, '80.00', '管理员调整后立即生效');

  const { rows: claims } = await pool.query('SELECT ip_hash FROM guest_claims');
  assert.ok(claims.every((c) => /^[0-9a-f]{64}$/.test(c.ip_hash) && !c.ip_hash.includes('198')), 'IP 只存哈希');
});

test('欢迎页：第一次写入浏览器标记；同一浏览器重装接回旧访客的点数，新访客作废', async () => {
  const { app } = buildApp({ pool, config, hosted: fakeHosted() });
  const b = browser(app, config);
  const first = await guest(app, '198.51.100.2');
  await api(app, '/translate', { method: 'POST', token: first.token, body: { texts: ['x'.repeat(1200)], target: 'fr' } });
  let page = await b.text(`/welcome${linkOf(first.welcomeUrl)}`);
  assert.match(page, /data-outcome="new"/);
  assert.match(page, /已送你 47\.60 点免费点数/);
  assert.ok(b.jar.get('huaci_browser'), '写入浏览器标记');
  assert.match((await b.text(`/welcome${linkOf(first.welcomeUrl)}`)), /data-outcome="invalid"/, '关联码只能用一次');

  // 卸载重装：新访客（换了 IP，照样发放），打开欢迎页时被识别
  const second = await guest(app, '198.51.100.3');
  assert.equal(second.granted, '50.00');
  page = await b.text(`/welcome${linkOf(second.welcomeUrl)}`);
  assert.match(page, /data-outcome="restored"/);
  assert.match(page, /剩余 47\.60 点/);
  const me = await (await api(app, '/me', { token: second.token })).json();
  assert.equal(me.credits.balance, '47.60', '扩展会话接回旧访客，不多发点数');
  const { rows: guests } = await pool.query(`SELECT COUNT(*)::int AS n FROM users WHERE kind = 'guest'`);
  assert.equal(guests[0].n, 1, '新访客已删除');
  const { rows: outcomes } = await pool.query('SELECT outcome, granted_units FROM guest_claims ORDER BY created_at');
  assert.deepEqual(outcomes.map((o) => [o.outcome, o.granted_units]), [['granted', '25000'], ['reinstall', '0']]);
});

test('注册：扩展登录时访客剩余点数转入正式账户；网页登录时同一浏览器的访客自动合并，扩展随之登录', async () => {
  const { app, mailbox } = buildApp({ pool, config, hosted: fakeHosted() });
  // 扩展里点登录：带上访客令牌
  const g1 = await guest(app, '198.51.100.4');
  await api(app, '/translate', { method: 'POST', token: g1.token, body: { texts: ['Hello'], target: 'fr' } });
  const login = await extensionLogin(app, mailbox, 'convert@example.com', g1.token);
  assert.equal(login.transferred, '49.99');
  const me = await (await api(app, '/me', { token: login.token })).json();
  assert.equal(me.kind, 'member');
  assert.equal(me.credits.balance, '149.99');
  assert.equal((await api(app, '/me', { token: g1.token })).status, 401, '访客会话随访客账户删除');
  const { rows: [usage] } = await pool.query('SELECT u.kind FROM usage_events e JOIN users u ON u.id = e.user_id');
  assert.equal(usage.kind, 'member', '用量记录转到正式账户');
  const { rows: [claim] } = await pool.query('SELECT merged_user_id FROM guest_claims');
  assert.ok(claim.merged_user_id, '转化记录保留');

  // 欢迎页上点「注册 / 登录」：网页登录后访客合并，扩展的访客令牌变成正式账户
  const g2 = await guest(app, '198.51.100.5');
  const b = browser(app, config);
  await b.get(`/welcome${linkOf(g2.welcomeUrl)}`);
  await b.post('/login/email', { email: 'web@example.com' });
  await b.post('/login/verify', { code: mailbox.last('web@example.com') });
  const after = await (await api(app, '/me', { token: g2.token })).json();
  assert.equal(after.kind, 'member');
  assert.equal(after.credits.balance, '150.00');

  // 这个浏览器已注册：再装一次扩展，欢迎页作废新访客的点数，不自动登录
  const g3 = await guest(app, '198.51.100.6');
  const page = await b.text(`/welcome${linkOf(g3.welcomeUrl)}`);
  assert.match(page, /data-outcome="already_member"/);
  assert.equal((await (await api(app, '/me', { token: g3.token })).json()).credits.balance, '0.00');
  await b.post('/logout');
  assert.equal((await api(app, '/me', { token: g2.token })).status, 401, '网页登录合并的访客扩展也随网页登出');
  assert.equal((await api(app, '/me', { token: g3.token })).status, 200, '没有登录的访客会话保持独立');
});

test('每个正式账户只接收一个访客的点数：重装、换浏览器或另领访客后再登录，不再转入', async () => {
  const { app, mailbox } = buildApp({ pool, config, hosted: fakeHosted() });
  const email = 'twice@example.com';
  const g1 = await guest(app, '198.51.100.60');
  assert.equal((await extensionLogin(app, mailbox, email, g1.token)).transferred, '50.00');

  // 重装扩展后没打开欢迎页（浏览器标记没机会核对），新访客照样发放，再从扩展登录同一账户
  const g2 = await guest(app, '198.51.100.61');
  assert.equal(g2.granted, '50.00');
  const again = await extensionLogin(app, mailbox, email, g2.token);
  assert.equal(again.transferred, '0.00');
  assert.equal((await (await api(app, '/me', { token: again.token })).json()).credits.balance, '150.00', '注册 100 + 一个访客 50');
  assert.equal((await api(app, '/me', { token: g2.token })).status, 401, '没转入点数的访客照样合并删除');

  // 另一个浏览器：欢迎页关联后在网页登录同一账户
  const g3 = await guest(app, '198.51.100.62');
  const b = browser(app, config);
  await b.get(`/welcome${linkOf(g3.welcomeUrl)}`);
  await pool.query("UPDATE email_codes SET created_at = now() - interval '2 minutes'");
  await b.post('/login/email', { email });
  await b.post('/login/verify', { code: mailbox.last(email) });
  assert.equal((await (await api(app, '/me', { token: g3.token })).json()).credits.balance, '150.00');

  const { rows: [user] } = await pool.query('SELECT id FROM users WHERE email = $1', [email]);
  const { rows: transfers } = await pool.query("SELECT amount_units FROM credit_ledger WHERE user_id = $1 AND entry_type = 'transfer'", [user.id]);
  assert.deepEqual(transfers.map((t) => t.amount_units), ['25000']);
  const { rows: [claims] } = await pool.query('SELECT COUNT(*)::int AS n FROM guest_claims WHERE merged_user_id = $1', [user.id]);
  assert.equal(claims.n, 3, '三次转化都有记录');
});

test('管理端用户详情列出与账户有关的每次安装：合并、重装接回、浏览器已注册，访客删除后仍可追溯', async () => {
  const { app, mailbox } = buildApp({ pool, config, hosted: fakeHosted() });
  const email = 'tracked@example.com';
  const login = async (b) => {
    await pool.query("UPDATE email_codes SET created_at = now() - interval '2 minutes'");
    await b.post('/login/email', { email });
    await b.post('/login/verify', { code: mailbox.last(email) });
  };
  // 浏览器 1：安装、重装（接回 g1），再在网页登录 → g1 合并转入 50
  const b1 = browser(app, config);
  const g1 = await guest(app, '198.51.100.80');
  await b1.get(`/welcome${linkOf(g1.welcomeUrl)}`);
  const g2 = await guest(app, '198.51.100.81');
  assert.match(await b1.text(`/welcome${linkOf(g2.welcomeUrl)}`), /data-outcome="restored"/);
  await login(b1);
  // 浏览器 2：另一个访客合并进同一账户，不再转入
  const b2 = browser(app, config);
  const g3 = await guest(app, '198.51.100.82');
  await b2.get(`/welcome${linkOf(g3.welcomeUrl)}`);
  await login(b2);
  // 浏览器 1 再装一次：已注册浏览器，新访客点数作废，访客保留
  await b1.post('/logout');
  const g4 = await guest(app, '198.51.100.83');
  assert.match(await b1.text(`/welcome${linkOf(g4.welcomeUrl)}`), /data-outcome="already_member"/);

  const { rows: [member] } = await pool.query('SELECT id FROM users WHERE email = $1', [email]);
  const { installHistory } = await import('../src/admin/installs.js');
  const history = await installHistory(pool, member.id);
  assert.deepEqual(
    history.rows.map((r) => [r.relation, r.outcome, r.transferred_units]).reverse(),
    [['merged', 'granted', 25000n], ['via_merged', 'reinstall', null], ['merged', 'granted', 0n], ['linked', 'claimed_member', null]],
  );
  assert.deepEqual(history.summary, { installs: 4, merged: 2, transferredUnits: 25000n, notTransferred: 1 });
  assert.ok(history.rows.every((r) => r.guest_id), '访客删除后仍保留原访客 ID');
  assert.ok(history.rows.filter((r) => r.relation === 'merged').every((r) => r.merged_at), '记录合并时间');

  // 还在的访客 g4：自己的安装，指向已注册的账户
  const { rows: [g4user] } = await pool.query(`SELECT id FROM users WHERE kind = 'guest'`);
  const own = await installHistory(pool, g4user.id);
  assert.deepEqual(own.rows.map((r) => [r.relation, r.outcome, r.linked_username]), [['own', 'claimed_member', (await pool.query('SELECT username FROM users WHERE id = $1', [member.id])).rows[0].username]]);

  // 管理端页面
  await pool.query('INSERT INTO admins (user_id) VALUES ($1)', [member.id]);
  const a = browser(app, config, config.adminOrigin);
  await pool.query("UPDATE email_codes SET created_at = now() - interval '2 minutes'");
  await a.post('/login', { email });
  await a.post('/login/verify', { code: mailbox.last(email) });
  const detail = await a.text(`/users/${member.id}?tab=installs`);
  assert.match(detail, /data-installs="4"/);
  assert.match(detail, /合并访客 2 个，转入 50\.00 点（1 个未转入/);
  assert.equal((detail.match(/data-relation="/g) || []).length, 4);
  assert.match(await a.text(`/users/${g4user.id}?tab=installs`), /浏览器已注册 <a href="\/users\//);
  assert.match(await a.text(`/users?q=${encodeURIComponent(email)}`), /<td class="num">4<\/td>/);
});

test('第一个访客的点数用完后再合并新访客，也不再转入', async () => {
  const { app, settings, mailbox } = buildApp({ pool, config, hosted: fakeHosted() });
  await settings.set('guest_credits', '0.01');
  const g1 = await guest(app, '198.51.100.70');
  await api(app, '/translate', { method: 'POST', token: g1.token, body: { texts: ['x'.repeat(5)], target: 'en' } });
  const email = 'spent@example.com';
  assert.equal((await extensionLogin(app, mailbox, email, g1.token)).transferred, '0.00');
  await settings.set('guest_credits', '50');
  const g2 = await guest(app, '198.51.100.71');
  assert.equal((await extensionLogin(app, mailbox, email, g2.token)).transferred, '0.00');
  const { rows: [user] } = await pool.query('SELECT id FROM users WHERE email = $1', [email]);
  assert.equal(await creditBalance(pool, user.id), 50000n, '只有注册赠送的 100 点');
});

test('不足展示精度的访客余额，经扩展或网页登录均完整转入并可继续使用', async () => {
  const { app, settings, mailbox } = buildApp({ pool, config, hosted: fakeHosted() });
  await settings.set('guest_credits', '0.01');
  await settings.set('signup_credits', '0');
  for (const method of ['extension', 'web']) {
    const g = await guest(app, method === 'web' ? '198.51.100.50' : '198.51.100.51');
    assert.equal(g.granted, '0.01');
    const translated = await api(app, '/translate', { method: 'POST', token: g.token, body: { texts: ['abcd'], target: 'en' } });
    assert.deepEqual((await translated.json()).credits, { balance: '0.00', available: true });
    let token = g.token;
    const email = `${method}@precision.example`;
    if (method === 'extension') {
      const login = await extensionLogin(app, mailbox, email, g.token);
      token = login.token;
      assert.equal(login.transferred, '0.00');
    } else {
      const b = browser(app, config);
      await b.get(`/welcome${linkOf(g.welcomeUrl)}`);
      await b.post('/login/email', { email });
      await b.post('/login/verify', { code: mailbox.last(email) });
    }
    const { rows: [user] } = await pool.query('SELECT id FROM users WHERE email = $1', [email]);
    assert.equal(await creditBalance(pool, user.id), 1n);
    const { rows: [transfer] } = await pool.query("SELECT amount_units FROM credit_ledger WHERE user_id = $1 AND entry_type = 'transfer'", [user.id]);
    assert.equal(transfer.amount_units, '1', '0.002 点不因展示为 0.00 而丢弃');
    const last = await api(app, '/translate', { method: 'POST', token, body: { texts: ['x'], target: 'en' } });
    assert.equal(last.status, 200);
    assert.deepEqual((await last.json()).credits, { balance: '0.00', available: false });
    assert.equal(await creditBalance(pool, user.id), 0n);
  }
});

test('访客令牌不能当网页会话用；访客不能在用户端登录', async () => {
  const { app } = buildApp({ pool, config });
  const g = await guest(app, '198.51.100.7');
  const res = await app.request(new URL('/', config.appOrigin), { headers: { cookie: `huaci_session=${g.token}` } });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/login');
});

test('订阅：验签的回调开通订阅，托管翻译不扣点并显示无限使用；重复事件幂等；取消后恢复扣点', async () => {
  const creem = fakeCreem();
  const { app, mailbox } = buildApp({ pool, config, hosted: fakeHosted(), creem });
  const { token, browser: web } = await extensionLogin(app, mailbox, 'sub@example.com');
  const { rows: [{ id: userId }] } = await pool.query(`SELECT id FROM users WHERE email = 'sub@example.com'`);

  // 结账：跳到 Creem，元数据只带内部用户 ID
  let res = await web.post('/billing/checkout', { plan: 'yearly' });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), 'https://checkout.creem.io/ch_test');
  assert.equal(creem.calls[0][1].plan, 'yearly');
  assert.equal(creem.calls[0][1].userId, userId);
  assert.match((await web.get('/plans')).headers.get('content-security-policy'), /form-action 'self'[^;]*https:\/\/\*\.creem\.io/);

  const subscription = {
    id: 'sub_1', object: 'subscription', product: { id: PRODUCTS.yearly, price: 2999, currency: 'USD' }, customer: { id: 'cust_1', email: 'x@y', name: 'Real Name' },
    status: 'active', current_period_end_date: new Date(Date.now() + 365 * 86400_000).toISOString(), metadata: { userId },
    last_transaction_id: 'tran_1', last_transaction_date: new Date().toISOString(),
  };
  assert.equal((await webhook(app, creem, { id: 'evt_x', eventType: 'subscription.paid', object: subscription }, 'bad')).status, 401);
  res = await webhook(app, creem, { id: 'evt_1', eventType: 'checkout.completed', created_at: Date.now(), object: { id: 'ch_1', metadata: { userId }, order: { id: 'ord_1', type: 'recurring', amount: 2999, currency: 'USD' }, subscription: { ...subscription, product: PRODUCTS.yearly, metadata: undefined }, customer: { id: 'cust_1' } } });
  assert.equal(res.status, 200);
  res = await webhook(app, creem, { id: 'evt_2', eventType: 'subscription.paid', created_at: Date.now() + 1, object: subscription });
  assert.equal((await res.json()).result, 'processed');
  res = await webhook(app, creem, { id: 'evt_2', eventType: 'subscription.paid', created_at: Date.now() + 1, object: subscription });
  assert.equal((await res.json()).result, 'duplicate');

  const { rows: orders } = await pool.query('SELECT plan, amount, currency, status FROM orders');
  assert.deepEqual(orders, [{ plan: 'yearly', amount: 2999, currency: 'USD', status: 'paid' }], '首期只按 subscription.paid 记一次');
  const { rows: [sub] } = await pool.query('SELECT * FROM subscriptions');
  assert.equal(sub.plan, 'yearly');
  assert.equal(sub.provider_customer_id, 'cust_1');
  assert.ok(!JSON.stringify(sub).includes('Real Name'), '不保存姓名');

  let me = await (await api(app, '/me', { token })).json();
  assert.equal(me.subscription.unlimited, true);
  res = await api(app, '/translate', { method: 'POST', token, body: { texts: ['x'.repeat(3000)], target: 'de' } });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).cost, '0.00');
  me = await (await api(app, '/me', { token })).json();
  assert.equal(me.credits.balance, '100.00', '订阅期间不扣点');
  const { rows: [usage] } = await pool.query('SELECT audience, cost_units FROM usage_events');
  assert.deepEqual(usage, { audience: 'subscriber', cost_units: '0' });
  assert.match(await web.text('/'), /data-unlimited/);
  assert.match(await web.text('/billing'), /年付[\s\S]*管理订阅、付款方式与发票/);
  res = await web.post('/billing/portal');
  assert.equal(res.headers.get('location'), 'https://creem.io/my-orders/login/x');

  // 退款与取消
  await webhook(app, creem, {
    id: 'evt_3', eventType: 'refund.created', created_at: Date.now() + 2,
    object: { id: 'ref_1', refund_amount: 3629, transaction: { id: 'tran_1', amount: 2999, amount_paid: 3629, tax_amount: 630, refunded_amount: 3629, currency: 'USD', subscription: 'sub_1' }, subscription: { ...subscription, status: 'canceled' } },
  });
  const { rows: [refunded] } = await pool.query('SELECT refunded_amount, status FROM orders');
  assert.deepEqual(refunded, { refunded_amount: 2999, status: 'refunded' }, '退款按税前折算');
  me = await (await api(app, '/me', { token })).json();
  assert.equal(me.subscription, null);
  assert.equal((await (await api(app, '/translate', { method: 'POST', token, body: { texts: ['x'], target: 'de' } })).json()).cost, '0.00');

  // 较早的事件不会覆盖较新的状态
  await handleCreemEvent(pool, creem, { id: 'evt_old', eventType: 'subscription.active', created_at: Date.now() - 86400_000, object: subscription });
  assert.equal((await pool.query('SELECT status FROM subscriptions')).rows[0].status, 'canceled');
});

test('订阅：回调先后不定也能认出账户；实收金额按交易税前计（折扣码 0 元订单记 0）；expired 事件记为已到期', async () => {
  const creem = fakeCreem();
  const { app, mailbox } = buildApp({ pool, config, hosted: fakeHosted(), creem });
  const { token } = await extensionLogin(app, mailbox, 'order@example.com');
  const { rows: [{ id: userId }] } = await pool.query(`SELECT id FROM users WHERE email = 'order@example.com'`);
  const now = Date.now();
  // Creem 文档里的样例：subscription.* 的 product、customer 是完整对象，metadata 可能缺失
  const subscription = {
    id: 'sub_o', object: 'subscription', product: { id: PRODUCTS.monthly, price: 399, currency: 'USD' }, customer: { id: 'cust_o', country: 'DE' },
    status: 'active', current_period_end_date: new Date(now + 30 * 86400_000).toISOString(),
    last_transaction_id: 'tran_o', last_transaction_date: new Date(now).toISOString(),
    last_transaction: { id: 'tran_o', amount: 399, amount_paid: 0, tax_amount: 0, discount_amount: 399, currency: 'USD', customer: null },
  };
  // subscription.active 与 subscription.paid 先到，且比 checkout.completed 晚创建
  await webhook(app, creem, { id: 'e_active', eventType: 'subscription.active', created_at: now + 5, object: subscription });
  await webhook(app, creem, { id: 'e_paid', eventType: 'subscription.paid', created_at: now + 6, object: subscription });
  assert.equal((await api(app, '/me', { token }).then((r) => r.json())).subscription, null, '还不知道是谁的订阅');
  const res = await webhook(app, creem, {
    id: 'e_checkout', eventType: 'checkout.completed', created_at: now,
    object: { id: 'ch_o', status: 'completed', metadata: { userId }, order: { id: 'ord_o', type: 'recurring', product: PRODUCTS.monthly, amount: 399, amount_paid: 0, tax_amount: 0, currency: 'USD' }, subscription: { ...subscription, status: 'trialing', metadata: { userId } }, customer: { id: 'cust_o', country: 'DE' } },
  });
  assert.equal(res.status, 200);
  const { rows: [sub] } = await pool.query('SELECT user_id, status FROM subscriptions');
  assert.deepEqual(sub, { user_id: userId, status: 'active' }, '较早的结账事件补上归属，但不覆盖较新的状态');
  const { rows: orders } = await pool.query('SELECT user_id, amount, country FROM orders');
  assert.deepEqual(orders, [{ user_id: userId, amount: 0, country: 'DE' }], '100% 折扣按实收 0 记');
  assert.equal((await api(app, '/me', { token }).then((r) => r.json())).subscription.unlimited, true);

  await webhook(app, creem, { id: 'e_expired', eventType: 'subscription.expired', created_at: now + 7, object: { ...subscription, last_transaction: undefined } });
  assert.equal((await pool.query('SELECT status FROM subscriptions')).rows[0].status, 'expired');
  assert.equal((await api(app, '/me', { token }).then((r) => r.json())).subscription, null);
});

test('付款后回调晚到：账单页显示「确认中」并自动刷新，回调写入后提示已确认；超时停止刷新并提示联系客服', async () => {
  const creem = fakeCreem();
  const { app, mailbox } = buildApp({ pool, config, hosted: fakeHosted(), creem });
  const { browser: web } = await extensionLogin(app, mailbox, 'wait@example.com');
  const { rows: [{ id: userId }] } = await pool.query(`SELECT id FROM users WHERE email = 'wait@example.com'`);

  await web.post('/billing/checkout', { plan: 'monthly' });
  let res = await web.get('/billing/success?checkout_id=ch_forged&subscription_id=sub_forged');
  assert.equal(res.headers.get('location'), '/billing');
  let page = await web.text('/billing');
  assert.match(page, /<meta http-equiv="refresh" content="5">/);
  assert.match(page, /data-payment-pending>[^<]*正在确认订阅/);
  assert.match(page, /data-order-pending[\s\S]*月付[\s\S]*确认中/);
  assert.match(page, /订阅确认中，确认后自动生效/);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM subscriptions')).rows[0].n, 0, '跳回地址上的参数不开通任何东西');

  // 回调到达后：提示已确认，不再刷新，确认中的占位行消失
  await webhook(app, creem, {
    id: 'e_wait', eventType: 'subscription.paid', created_at: Date.now(),
    object: { id: 'sub_w', product: { id: PRODUCTS.monthly, price: 299, currency: 'USD' }, customer: 'cust_w', status: 'active', metadata: { userId },
      current_period_end_date: new Date(Date.now() + 30 * 86400_000).toISOString(), last_transaction_id: 'tran_w', last_transaction_date: new Date().toISOString() },
  });
  page = await web.text('/billing');
  assert.match(page, /付款已确认，订阅已生效/);
  assert.doesNotMatch(page, /http-equiv="refresh"|data-order-pending|data-payment-pending/);
  assert.doesNotMatch(await web.text('/billing'), /付款已确认/, '只提示一次');

  // 超过 10 分钟仍没有回调：停止刷新，提示联系客服
  web.jar.set('paying', `${Date.now() - 11 * 60_000}.yearly`);
  await pool.query('DELETE FROM orders'); await pool.query('DELETE FROM subscriptions');
  page = await web.text('/billing');
  assert.match(page, /data-payment-pending="late"[^>]*>[^<]*support@huaci\.app/);
  assert.doesNotMatch(page, /http-equiv="refresh"/);
  assert.match(page, /data-order-pending[\s\S]*年付/);

  // 没走本站结账就跳回（例如换了浏览器）：照旧显示一次性提示
  web.jar.delete('paying');
  res = await web.get('/billing/success');
  assert.match(await web.text('/billing'), /付款完成。订阅确认后会自动生效/);
});

test('一次性月付 / 年付：一次性订单开通，按付款先后接续；未到期时可续买、不开自动续订；全额退款后不计', async () => {
  const creem = fakeCreem();
  const { app, mailbox } = buildApp({ pool, config, hosted: fakeHosted(), creem });
  const { token, browser: web } = await extensionLogin(app, mailbox, 'pass@example.com');
  const { rows: [{ id: userId }] } = await pool.query(`SELECT id FROM users WHERE email = 'pass@example.com'`);
  const DAY = 86400_000;

  let page = await web.text('/plans');
  assert.match(page, /自动续订[\s\S]*data-plan="monthly"[\s\S]*data-plan="yearly"[\s\S]*一次性购买[\s\S]*支付宝[\s\S]*data-plans="one-time"[\s\S]*data-plan="month_pass"[\s\S]*30 天[\s\S]*立即购买[\s\S]*data-plan="year_pass"[\s\S]*365 天/);
  assert.equal((await web.post('/billing/checkout', { plan: 'weekly' })).headers.get('location'), '/plans', '未配置的方案不结账');
  assert.equal(creem.calls.length, 0);

  let res = await web.post('/billing/checkout', { plan: 'month_pass' });
  assert.equal(res.headers.get('location'), 'https://checkout.creem.io/ch_test');
  assert.equal(creem.calls[0][1].plan, 'month_pass');
  await web.get('/billing/success');

  const paidAt = Date.now() - 60_000;
  const onetime = (id, product, createdAt, amount) => ({
    id: `e_${id}`, eventType: 'checkout.completed', created_at: createdAt,
    object: { id: `ch_${id}`, metadata: { userId }, order: { id, transaction: `tran_${id}`, type: 'onetime', product, amount, amount_paid: amount, tax_amount: 0, currency: 'USD', created_at: new Date(createdAt).toISOString() }, customer: { id: 'cust_p', country: 'CN' } },
  });
  assert.equal((await webhook(app, creem, onetime('ord_m', PRODUCTS.month_pass, paidAt, 299))).status, 200);
  page = await web.text('/billing');
  assert.match(page, /付款已确认，一次性方案已生效/);
  assert.match(page, /data-pass-active[\s\S]*一次性月付[\s\S]*有效期至/);
  assert.doesNotMatch(page, /暂无订阅/, '只有一次性方案时不显示空的订阅区块');

  let me = await (await api(app, '/me', { token })).json();
  assert.equal(me.subscription.unlimited, true);
  assert.equal(me.subscription.oneTime, true);
  assert.equal(me.subscription.renews, false);
  assert.equal(me.subscription.plan, 'month_pass');
  assert.equal(new Date(me.subscription.periodEnd).getTime(), paidAt + 30 * DAY);
  res = await api(app, '/translate', { method: 'POST', token, body: { texts: ['x'.repeat(3000)], target: 'de' } });
  assert.equal((await res.json()).cost, '0.00', '一次性方案期间不扣点');
  assert.equal((await pool.query('SELECT audience FROM usage_events')).rows[0].audience, 'subscriber');

  // 未到期：不开自动续订，可以续买一次性方案，时间接在后面
  assert.equal((await web.post('/billing/checkout', { plan: 'monthly' })).headers.get('location'), '/plans');
  assert.match(await web.text('/plans'), /一次性方案还没到期/);
  page = await web.text('/plans');
  assert.match(page, /data-pass-active[\s\S]*一次性月付[\s\S]*data-plan="month_pass"[\s\S]*续买/);
  assert.doesNotMatch(page, /data-plan="monthly"/);
  res = await web.post('/billing/checkout', { plan: 'year_pass' });
  assert.equal(res.headers.get('location'), 'https://checkout.creem.io/ch_test');
  const secondAt = Date.now();
  await webhook(app, creem, onetime('ord_y', PRODUCTS.year_pass, secondAt, 2999));
  me = await (await api(app, '/me', { token })).json();
  assert.equal(me.subscription.plan, 'year_pass');
  assert.equal(new Date(me.subscription.periodEnd).getTime(), paidAt + (30 + 365) * DAY, '从前一笔到期时接着算');
  const { rows: orders } = await pool.query('SELECT plan, amount, country FROM orders ORDER BY created_at');
  assert.deepEqual(orders, [{ plan: 'month_pass', amount: 299, country: 'CN' }, { plan: 'year_pass', amount: 2999, country: 'CN' }]);

  // 月付那笔全额退款：不再计入，年付从自己的付款时间算
  await webhook(app, creem, {
    id: 'e_ref', eventType: 'refund.created', created_at: Date.now(),
    object: { id: 'ref_m', refund_amount: 299, transaction: { id: 'tran_ord_m', order: 'ord_m', amount: 299, amount_paid: 299, tax_amount: 0, refunded_amount: 299, currency: 'USD' }, order: { id: 'ord_m', transaction: 'tran_ord_m', product: PRODUCTS.month_pass } },
  });
  me = await (await api(app, '/me', { token })).json();
  assert.equal(new Date(me.subscription.periodEnd).getTime(), secondAt + 365 * DAY);
  assert.deepEqual((await pool.query(`SELECT provider_order_id, status FROM orders ORDER BY created_at`)).rows,
    [{ provider_order_id: 'tran_ord_m', status: 'refunded' }, { provider_order_id: 'tran_ord_y', status: 'paid' }], '按交易 ID 记，退款对得上');

  // 管理端看板：一次性方案计入有效订阅，订阅用户成本按全部有效人数平摊
  const week = await resolveRange(pool, { key: '7d' }, { timeZone: 'Asia/Shanghai' });
  let report = await apiReport(pool, week);
  assert.deepEqual(report.subs.plans, { month_pass: 0, year_pass: 1 });
  assert.deepEqual([report.subs.active, report.subs.recurring, report.subs.oneTime, report.subs.mrrCents], [1, 0, 1, 0], 'MRR 只算自动续订');
  assert.ok(report.costPerSubscriberMicros > 0);

  // 已有自动续订的订阅：不再卖一次性方案
  await webhook(app, creem, { id: 'e_sub', eventType: 'subscription.active', created_at: Date.now(), object: { id: 'sub_p', product: PRODUCTS.monthly, customer: 'cust_p', status: 'active', metadata: { userId } } });
  const calls = creem.calls.length;
  assert.equal((await web.post('/billing/checkout', { plan: 'month_pass' })).headers.get('location'), '/plans');
  assert.equal(creem.calls.length, calls);
  assert.equal((await (await api(app, '/me', { token })).json()).subscription.oneTime, false, '订阅优先');
  report = await apiReport(pool, week);
  assert.deepEqual([report.subs.active, report.subs.recurring, report.subs.oneTime], [1, 1, 0], '同时有订阅的只按订阅算一次');

  // 到期：订阅取消、一次性方案过期后恢复扣点
  await pool.query(`UPDATE subscriptions SET status = 'expired'`);
  await pool.query(`UPDATE orders SET created_at = now() - interval '400 days'`);
  assert.equal((await (await api(app, '/me', { token })).json()).subscription, null);
});

test('订阅用户的隐藏每月字数上限；冻结托管服务后拒绝请求', async () => {
  const creem = fakeCreem();
  const { app, mailbox, settings } = buildApp({ pool, config, hosted: fakeHosted(), creem });
  const { token } = await extensionLogin(app, mailbox, 'heavy@example.com');
  const { rows: [{ id: userId }] } = await pool.query(`SELECT id FROM users WHERE email = 'heavy@example.com'`);
  await webhook(app, creem, { id: 'e1', eventType: 'subscription.active', created_at: Date.now(), object: { id: 'sub_h', product: PRODUCTS.monthly, customer: 'cust_h', status: 'active', metadata: { userId } } });
  await settings.set('subscriber_monthly_chars', '5000');
  assert.equal((await api(app, '/translate', { method: 'POST', token, body: { texts: ['x'.repeat(4000)], target: 'de' } })).status, 200);
  const res = await api(app, '/translate', { method: 'POST', token, body: { texts: ['x'.repeat(2000)], target: 'de' } });
  assert.equal(res.status, 429);
  assert.equal((await res.json()).error, 'fair_use');

  await pool.query('UPDATE users SET hosted_frozen_at = now() WHERE id = $1', [userId]);
  assert.equal((await api(app, '/translate', { method: 'POST', token, body: { texts: ['x'], target: 'de' } })).status, 403);
  assert.equal((await (await api(app, '/me', { token })).json()).hosted.available, false);
});

test('DEV_TRIAL_RESET=1 时可重置本机网络的领取记录与浏览器标记，能再领完整访客点数；默认没有此接口，生产环境不能开启', async () => {
  const ip = '198.51.100.50';
  const reset = (app, cfg) => app.request(new URL('/api/extension/dev/reset-trial', cfg.appOrigin), {
    method: 'POST', headers: { origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop', 'x-forwarded-for': ip },
  });

  // 默认（未设置开关）：没有这个接口
  const plain = buildApp({ pool, config });
  assert.equal((await reset(plain.app, config)).status, 404);

  const devConfig = testConfig({ TRUST_PROXY: '1', DEV_TRIAL_RESET: '1' });
  const { app } = buildApp({ pool, config: devConfig });
  const b = browser(app, devConfig);
  const first = await guest(app, ip);
  await b.get(`/welcome${linkOf(first.welcomeUrl)}`);
  await guest(app, ip);
  await guest(app, ip);
  assert.equal((await guest(app, ip)).outcome, 'ip_limited', '同一网络超过次数');

  const body = await (await reset(app, devConfig)).json();
  assert.equal(body.removed.claims, 4);
  assert.ok(body.removed.marks >= 1, '浏览器标记一并删除');
  const again = await guest(app, ip);
  assert.equal(again.outcome, 'granted');
  // 浏览器里还带着旧的标记 Cookie，但库里已没有对应记录：当成新浏览器，发放完整访客点数
  assert.match(await b.text(`/welcome${linkOf(again.welcomeUrl)}`), /data-outcome="new"[\s\S]*已送你 50\.00 点/);

  assert.throws(() => testConfig({ NODE_ENV: 'production', APP_ORIGIN: 'https://app.example', MAIL_TRANSPORT: 'resend', RESEND_API_KEY: 'r', MAIL_FROM: 'a@b.c', DEV_TRIAL_RESET: '1' }),
    /生产环境不能设置 DEV_TRIAL_RESET/);
});

test('扩展来源：按扩展 ID 记录 Chrome / Edge，访客合并后并入账户，管理端可筛选与查看', async () => {
  const { app, mailbox } = buildApp({ pool, config, hosted: fakeHosted() });
  const CHROME = 'hogimafgjmlpdlnepojgigjkhaccbcbj';
  const EDGE = 'mojcgjimlkkbohomcijkmoefpeekmohe';
  const from = (id) => ({ origin: `chrome-extension://${id}` });
  const ext = (id, path, { method = 'POST', token, body, ip } = {}) => app.request(new URL(`/api/extension${path}`, config.appOrigin), {
    method,
    headers: { ...from(id), 'x-forwarded-for': ip || '198.51.100.90', 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
  const login = async (id, email, guestToken) => {
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const redirect = `chrome-extension://${id}/src/auth/callback.html`;
    await pool.query("UPDATE email_codes SET created_at = now() - interval '2 minutes'");
    const b = await signInWithEmail(app, config, mailbox, email);
    await b.get(`/extension/authorize?redirect_uri=${encodeURIComponent(redirect)}&code_challenge=${challenge}&code_challenge_method=S256&state=s`);
    const res = await b.post('/extension/authorize/confirm', { decision: 'approve' });
    const code = new URL(res.headers.get('location')).searchParams.get('code');
    return (await ext(id, '/token', { body: { code, code_verifier: verifier, redirect_uri: redirect, guest_token: guestToken } })).json();
  };

  // Edge 新安装的访客登录 → 合并；同一账户之后又在 Chrome 登录
  const edgeGuest = await (await ext(EDGE, '/guest', { ip: '198.51.100.91' })).json();
  await login(EDGE, 'both@example.com', edgeGuest.token);
  await login(CHROME, 'both@example.com');
  // 只用 Chrome 的访客
  await ext(CHROME, '/guest', { ip: '198.51.100.92' });

  const { rows: claims } = await pool.query('SELECT extension_id FROM guest_claims ORDER BY created_at');
  assert.deepEqual(claims.map((c) => c.extension_id), [EDGE, CHROME]);
  const { rows: [member] } = await pool.query("SELECT id FROM users WHERE email = 'both@example.com'");
  const { rows: used } = await pool.query('SELECT extension_id FROM user_extensions WHERE user_id = $1 ORDER BY first_seen_at', [member.id]);
  assert.deepEqual(used.map((e) => e.extension_id), [EDGE, CHROME], '访客的 Edge 记录并入正式账户，之后的 Chrome 登录也记录');
  assert.equal((await pool.query(`SELECT COUNT(*)::int AS n FROM user_extensions e JOIN users u ON u.id = e.user_id WHERE u.kind = 'guest'`)).rows[0].n, 1);

  await pool.query('INSERT INTO admins (user_id) VALUES ($1)', [member.id]);
  const a = browser(app, config, config.adminOrigin);
  await pool.query("UPDATE email_codes SET created_at = now() - interval '2 minutes'");
  await a.post('/login', { email: 'both@example.com' });
  await a.post('/login/verify', { code: mailbox.last('both@example.com') });
  const detail = await a.text(`/users/${member.id}`);
  assert.match(detail, /<dd data-extensions>Edge <span class="muted">首次 [^<]+<\/span><br>Chrome /);
  assert.match(await a.text(`/users/${member.id}?tab=installs`), /<td>Edge<\/td>\s*<td dir="ltr">[^<]*<\/td>\s*<td>已发放<\/td>/, '安装记录显示浏览器与安装版本');
  const edgeOnly = await a.text('/users?browser=edge');
  assert.match(edgeOnly, /both@example\.com/);
  assert.match(edgeOnly, /<td data-browsers>Edge · Chrome<\/td>/);
  assert.match(edgeOnly, /<option value="edge" selected>Edge<\/option>/);
  const { rows: [guestUser] } = await pool.query(`SELECT username FROM users WHERE kind = 'guest'`);
  assert.doesNotMatch(await a.text(`/users?q=${guestUser.username}&browser=edge`), new RegExp(guestUser.username + '</a>'), 'Chrome 访客不在 Edge 筛选里');
  assert.match(await a.text(`/users?q=${guestUser.username}&browser=chrome`), new RegExp(guestUser.username + '</a>'));
  const installs = await a.text('/installs');
  const sources = installs.match(/<div data-install-sources>[\s\S]*?<\/section>/)?.[0] || '';
  assert.match(sources, /Chrome[\s\S]*Edge/, '来源占比按 Chrome、Edge 顺序');
  assert.match(installs, /<h2>安装来源<\/h2>[\s\S]*?<svg/, '每日安装来源图表');
});
