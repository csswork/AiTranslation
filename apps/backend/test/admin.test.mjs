import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { createAdminSession, markVerified, validateAdminSession } from '../src/admin/auth.js';
import { base32Decode, base32Encode, currentStep, totpCode, verifyTotp } from '../src/admin/totp.js';
import { dayLabels } from '../src/admin/finance.js';
import { resolveRange } from '../src/admin/range.js';
import { apiReport, audienceReport, businessReport } from '../src/admin/reports.js';
import { browser, buildApp, createTestPool, resetData, signInWithEmail, testConfig } from './helpers.mjs';

let pool;
before(async () => { pool = await createTestPool(); });
after(async () => { await pool?.end(); });
beforeEach(async () => { await resetData(pool); });

const ADMIN = 'http://admin.localhost:8787';
/** 取出一张表的正文行，每行是各单元格的纯文字。 */
const tableRows = (page, name) => {
  const body = page.match(new RegExp(`<table data-table="${name}">[\\s\\S]*?<tbody>([\\s\\S]*?)</tbody>`))?.[1];
  assert.ok(body !== undefined, `页面里有 ${name} 表`);
  return [...body.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)]
    .map(([, row]) => [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(([, cell]) => cell.replace(/<[^>]+>/g, '').trim()));
};

test('TOTP：与 RFC 6238 测试向量一致，同一时间步只能用一次', () => {
  // RFC 6238 附录 B：密钥 "12345678901234567890"，T = 59 秒 → 94287082（取后 6 位 287082）
  const secret = base32Encode(Buffer.from('12345678901234567890'));
  assert.equal(base32Decode(secret).toString(), '12345678901234567890');
  assert.equal(totpCode(secret, 1), '287082');
  const now = Date.now();
  const step = verifyTotp(secret, totpCode(secret, currentStep(now)), { now });
  assert.equal(step, currentStep(now));
  assert.equal(verifyTotp(secret, totpCode(secret, step), { now, lastStep: step }), null, '不能重放');
});

/** 注册账户、设为管理员、在管理端走完验证码与二步验证。 */
async function adminLogin(app, config, mailbox, email = 'boss@example.com') {
  await signInWithEmail(app, config, mailbox, email);
  await pool.query(`INSERT INTO admins (user_id) SELECT id FROM users WHERE email = $1`, [email]);
  const a = browser(app, config, config.adminOrigin);
  await a.post('/login', { email });
  // 开发环境（console 发信）验证页直接给出验证码
  const verify = await a.text('/login/verify');
  assert.match(verify, new RegExp(`data-dev-code="${mailbox.last(email)}"[\\s\\S]*dev-code\\.js|dev-code\\.js[\\s\\S]*data-dev-code="${mailbox.last(email)}"`));
  let res = await a.post('/login/verify', { code: mailbox.last(email) });
  const pendingResponse = res;
  assert.equal(res.headers.get('location'), '/2fa');
  assert.equal((await a.get('/')).headers.get('location'), '/2fa', '二步验证前不能进入');
  const page = await a.text('/2fa');
  const secret = page.match(/<code>([A-Z2-7 ]+)<\/code>/)[1].replace(/ /g, '');
  // 二维码在服务端渲染成内联 SVG（不用脚本、不放宽 CSP），不含 style 属性
  const qr = page.match(/<figure class="totp-qr"[^>]*>(<svg[\s\S]*?<\/svg>)<\/figure>/);
  assert.ok(qr, '绑定页显示二维码');
  assert.doesNotMatch(qr[1], /style=/);
  const failedResponse = await a.post('/2fa', { code: totpCode(secret, currentStep()) === '000000' ? '111111' : '000000' });
  assert.equal(failedResponse.headers.get('location'), '/2fa');
  res = await a.post('/2fa', { code: totpCode(secret, currentStep()) });
  assert.equal(res.headers.get('location'), '/');
  return { a, secret, pendingResponse, failedResponse, loginResponse: res };
}

test('管理端：完整登录后 Cookie 与服务端保留 30 天，访问或重复提交二步验证不续期', async () => {
  const { app, config, mailbox } = buildApp({ pool, config: testConfig({
    ADMIN_REQUIRE_2FA: '1', ADMIN_ORIGIN: 'https://admin.huaci.app', SESSION_DAYS: '7',
  }) });
  const { a, pendingResponse, failedResponse, loginResponse } = await adminLogin(app, config, mailbox);
  const adminCookie = (res) => res.headers.getSetCookie().find((cookie) => cookie.startsWith('__Host-huaci_admin='));
  assert.match(adminCookie(pendingResponse), /Max-Age=43200(?:;|$)/, '二步验证前仍使用短期会话');
  assert.equal(adminCookie(failedResponse), undefined, '错误的二步验证码不能签发长期 Cookie');
  const cookie = adminCookie(loginResponse);
  assert.match(cookie, /Max-Age=2592000(?:;|$)/);
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']) assert.ok(cookie.includes(flag), flag);
  assert.doesNotMatch(cookie, /Domain=/i, '仅限管理端主机');
  const { rows: [session] } = await pool.query('SELECT id, verified_at, expires_at FROM admin_sessions');
  assert.equal(session.expires_at - session.verified_at, 30 * 86400 * 1000, '从完成验证起算，独立于用户端 SESSION_DAYS');

  // 模拟关闭浏览器后，用保留下来的持久 Cookie 再次访问。
  const reopened = browser(app, config, config.adminOrigin);
  reopened.jar.set('__Host-huaci_admin', a.jar.get('__Host-huaci_admin'));
  assert.equal((await reopened.get('/')).status, 200);
  assert.equal((await reopened.get('/login')).headers.get('location'), '/');
  assert.equal(adminCookie(await reopened.post('/2fa', { code: '000000' })), undefined);
  assert.equal((await pool.query('SELECT expires_at FROM admin_sessions WHERE id = $1', [session.id])).rows[0].expires_at.getTime(), session.expires_at.getTime());

  await pool.query("UPDATE admin_sessions SET expires_at = now() - interval '1 second' WHERE id = $1", [session.id]);
  assert.equal((await reopened.get('/')).headers.get('location'), '/login', '超过期限必须重新登录');
});

test('管理端：长期会话退出后立即失效，过期或已撤销的待验证会话不能升级', async () => {
  const { app, config, mailbox } = buildApp({ pool, config: testConfig({ ADMIN_REQUIRE_2FA: '1' }) });
  const { a } = await adminLogin(app, config, mailbox);
  const token = a.jar.get('huaci_admin');
  const auth = await validateAdminSession(pool, token);
  assert.equal(await markVerified(pool, auth.session.id), false, '完成登录后不能重复延长');
  const res = await a.post('/logout');
  assert.match(res.headers.getSetCookie().find((cookie) => cookie.startsWith('huaci_admin=')), /Max-Age=0(?:;|$)/);
  const replay = browser(app, config, ADMIN);
  replay.jar.set('huaci_admin', token);
  assert.equal((await replay.get('/')).headers.get('location'), '/login');

  for (const invalidation of ["expires_at = now() - interval '1 second'", 'revoked_at = now()']) {
    const pendingToken = await createAdminSession(pool, auth.admin.id);
    const pending = await validateAdminSession(pool, pendingToken);
    await pool.query(`UPDATE admin_sessions SET ${invalidation} WHERE id = $1`, [pending.session.id]);
    assert.equal(await markVerified(pool, pending.session.id), false);
    assert.equal(await validateAdminSession(pool, pendingToken), null);
    assert.equal((await pool.query('SELECT verified_at FROM admin_sessions WHERE id = $1', [pending.session.id])).rows[0].verified_at, null);
  }
});

test('管理端：独立入口，只有指定的管理员能登录，必须二步验证；用户端会话无效', async () => {
  const { app, config, mailbox } = buildApp({ pool, config: testConfig({ ADMIN_REQUIRE_2FA: '1' }) });
  // 普通用户：用户端已登录，在管理端仍是未登录；也收不到管理端验证码
  const user = await signInWithEmail(app, config, mailbox, 'user@example.com');
  const sent = mailbox.sent.length;
  const asUser = browser(app, config, ADMIN);
  for (const [k, v] of user.jar) asUser.jar.set(k, v);
  assert.equal((await asUser.get('/')).headers.get('location'), '/login');
  await asUser.post('/login', { email: 'user@example.com' });
  assert.equal(mailbox.sent.length, sent, '非管理员不发验证码');
  assert.equal((await asUser.post('/login/verify', { code: '123456' })).status, 400);

  const { a } = await adminLogin(app, config, mailbox);
  const overview = await a.text('/');
  // 核心指标保留零值，图表显示空状态，不伪造曲线、构成或排行。
  assert.match(overview, /安装[\s\S]*新注册[\s\S]*托管请求[\s\S]*模型成本（估算）[\s\S]*净收入[\s\S]*US\$0\.00/);
  assert.match(overview, /暂无托管请求[\s\S]*所选范围内没有安装/);
  assert.match(await a.text('/api-usage'), /暂无模型调用[\s\S]*暂无模型成本数据/);
  assert.doesNotMatch(overview, /class="funnel-steps"|class="arc |class="chart heat"/);
  assert.match(overview, /<script src="\/assets\/chart-tooltip\.js\?v=[a-f0-9]+" defer/);
  const headers = (await a.get('/')).headers;
  assert.match(headers.get('content-security-policy'), /script-src 'self';/);
  assert.match(headers.get('content-security-policy'), /style-src 'self';/);
  const { rows: [adminRow] } = await pool.query('SELECT totp_secret, totp_enabled_at FROM admins');
  assert.ok(adminRow.totp_enabled_at);
  assert.doesNotMatch(adminRow.totp_secret, /^[A-Z2-7]+$/, 'TOTP 密钥加密存储');

  // 同源校验：跨站提交被拒绝
  assert.equal((await a.post('/settings', { reason: 'x' }, { origin: 'https://evil.example' })).status, 403);
  // 管理端的页面在用户端主机上不存在
  assert.equal((await browser(app, config).get('/settings')).status, 404);
});

test('管理端：修改规则写审计并立即生效；补发点数、冻结与撤销会话需要原因', async () => {
  const { app, config, mailbox, settings } = buildApp({ pool, config: testConfig({ ADMIN_REQUIRE_2FA: '1' }) });
  const { a } = await adminLogin(app, config, mailbox);

  let res = await a.post('/settings', { guest_credits: '60', signup_credits: '200', guest_ip_limit: '3', guest_ip_window_days: '30', guest_daily_cap: '2000' });
  assert.match(decodeURIComponent(a.jar.get('admin_flash') || ''), /请填写修改原因/);
  res = await a.post('/settings', { guest_credits: '60', signup_credits: '250', guest_ip_limit: '3', guest_ip_window_days: '30', guest_daily_cap: '2000', reason: '活动' });
  assert.equal(res.status, 303);
  assert.equal((await settings.all()).guest_credits, '60.00');
  assert.equal((await settings.all()).signup_credits, '250.00');
  await a.post('/settings', { price_monthly: 'abc', reason: 'x' });
  assert.equal((await settings.all()).price_monthly, '2.99', '无效值不保存');

  // 新注册用户按新的赠送点数
  await signInWithEmail(app, config, mailbox, 'new@example.com');
  const { rows: [newUser] } = await pool.query(`SELECT id FROM users WHERE email = 'new@example.com'`);
  const { rows: [grant] } = await pool.query(`SELECT amount_units FROM credit_ledger WHERE user_id = $1`, [newUser.id]);
  assert.equal(grant.amount_units, '125000');

  assert.match(await a.text(`/users?q=new@example.com`), /new@example\.com/);
  assert.match(await a.text(`/users/${newUser.id}`), /250\.00<span class="unit">点/);
  await a.post(`/users/${newUser.id}/credits`, { amount: '30' });
  assert.equal((await pool.query(`SELECT COUNT(*)::int AS n FROM credit_ledger WHERE entry_type = 'adjust'`)).rows[0].n, 0, '没有原因不补发');
  await a.post(`/users/${newUser.id}/credits`, { amount: '30.29', reason: '补偿故障' });
  const adjustment = (await pool.query("SELECT amount_units FROM credit_ledger WHERE user_id = $1 AND entry_type = 'adjust'", [newUser.id])).rows[0];
  assert.equal(adjustment.amount_units, '15145', '小数点数按整数额度补发，无浮点误差');
  await a.post(`/users/${newUser.id}/credits`, { amount: '0.001', reason: '无效精度' });
  assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM credit_ledger WHERE entry_type = 'adjust'")).rows[0].n, 1);
  await a.post(`/users/${newUser.id}/freeze`, { reason: '异常用量' });
  await a.post(`/users/${newUser.id}/revoke-sessions`, { reason: '排查' });
  const { rows: [u] } = await pool.query('SELECT hosted_frozen_at FROM users WHERE id = $1', [newUser.id]);
  assert.ok(u.hosted_frozen_at);
  assert.match(await a.text(`/users/${newUser.id}?tab=credits`), /管理员补发[\s\S]*\+30\.29[\s\S]*补偿故障/);

  const audit = await a.text('/audit');
  for (const action of ['settings.update', 'credits.adjust', 'user.freeze_hosted', 'user.revoke_sessions', 'admin.totp_enabled']) {
    assert.match(audit, new RegExp(action.replace('.', '\\.')), action);
  }
  for (const path of ['/', '/installs', '/audience', '/features', '/features?tab=shared', '/api-usage', '/api-usage/users', '/performance', '/events', '/events?tab=payments',
    '/business', '/expenses', '/subscriptions', '/subscriptions?tab=orders', '/ledger', '/ledger?tab=expense', '/ledger?tab=requests', '/radar', '/settings', '/audit',
    `/users/${newUser.id}?tab=usage`, `/users/${newUser.id}?tab=credits`, `/users/${newUser.id}?tab=installs`, '/?range=all', '/business?range=all', '/api-usage?range=last_month']) {
    assert.equal((await a.get(path)).status, 200, path);
  }

  await a.post('/logout');
  assert.equal((await a.get('/')).headers.get('location'), '/login');
});

test('删除用户：二次确认后删除账号及其数据，订单与防滥用记录保留但解除关联；管理员与有效订阅不能删除', async () => {
  const { app, config, mailbox } = buildApp({ pool, config: testConfig({ ADMIN_REQUIRE_2FA: '1' }) });
  const { a } = await adminLogin(app, config, mailbox);
  const member = await signInWithEmail(app, config, mailbox, 'leaving@example.com');
  const { rows: [u] } = await pool.query(`SELECT id FROM users WHERE email = 'leaving@example.com'`);
  await pool.query(`INSERT INTO usage_events (user_id, kind, chars, cost_units, status) VALUES ($1, 'text', 10, 10, 'ok')`, [u.id]);
  await pool.query(`INSERT INTO usage_rejections (user_id, reason, audience, chars) VALUES ($1, 'rate_limited', 'member', 5)`, [u.id]);
  await pool.query(`INSERT INTO orders (user_id, provider, provider_order_id, amount, currency, status) VALUES ($1, 'creem', 'ord_1', 399, 'USD', 'paid')`, [u.id]);
  await pool.query(`INSERT INTO subscriptions (user_id, provider, provider_subscription_id, plan, status, current_period_end, last_event_at)
    VALUES ($1, 'creem', 'sub_1', 'monthly', 'active', now() + interval '20 days', now())`, [u.id]);
  await pool.query(`INSERT INTO guest_claims (ip_hash, user_id, outcome, granted_units) VALUES ('hash', $1, 'granted', 25000)`, [u.id]);
  await pool.query(`INSERT INTO email_codes (email, purpose, code_hash, expires_at) VALUES ('leaving@example.com', 'login', 'x', now() + interval '5 minutes')`);
  const exists = async () => (await pool.query('SELECT 1 FROM users WHERE id = $1', [u.id])).rowCount === 1;

  assert.match(await a.text(`/users/${u.id}`), new RegExp(`href="/users/${u.id}/delete"`), '详情页有删除入口');
  // 有效订阅：确认页不给提交表单，直接提交也会被拒绝
  let page = await a.text(`/users/${u.id}/delete`);
  assert.match(page, /仍有有效订阅/);
  assert.doesNotMatch(page, /name="confirm"/);
  let res = await a.post(`/users/${u.id}/delete`, { confirm: 'leaving@example.com', reason: '用户申请' });
  assert.equal(res.status, 409);
  assert.ok(await exists());

  await pool.query(`UPDATE subscriptions SET status = 'canceled', current_period_end = now() - interval '1 day'`);
  page = await a.text(`/users/${u.id}/delete`);
  assert.match(page, /请输入 <code dir="ltr">leaving@example\.com<\/code> 确认删除/);
  assert.match(page, /点数流水<\/dt><dd>1</);
  assert.match(page, /托管请求记录<\/dt><dd>1</);
  assert.match(page, /订单<\/dt><dd>1</);
  // 第二次确认：原因与输入的邮箱都必须正确
  res = await a.post(`/users/${u.id}/delete`, { confirm: 'leaving@example.com' });
  assert.equal(res.status, 400);
  res = await a.post(`/users/${u.id}/delete`, { confirm: 'someone@example.com', reason: '用户申请' });
  assert.equal(res.status, 400);
  assert.match(await res.text(), /确认内容不一致/);
  assert.ok(await exists(), '确认失败不删除');

  res = await a.post(`/users/${u.id}/delete`, { confirm: ' Leaving@Example.com ', reason: '用户申请注销' });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/users');
  assert.equal(await exists(), false);
  for (const table of ['identities', 'sessions', 'credit_ledger', 'usage_events', 'usage_rejections']) {
    assert.equal((await pool.query(`SELECT COUNT(*)::int AS n FROM ${table} WHERE user_id = $1`, [u.id])).rows[0].n, 0, table);
  }
  assert.equal((await pool.query(`SELECT COUNT(*)::int AS n FROM email_codes WHERE email = 'leaving@example.com'`)).rows[0].n, 0, '未使用的验证码一并删除');
  const { rows: [order] } = await pool.query(`SELECT user_id, amount FROM orders WHERE provider_order_id = 'ord_1'`);
  assert.deepEqual([order.user_id, order.amount], [null, 399], '订单保留用于收入统计，但不再关联用户');
  assert.equal((await pool.query(`SELECT user_id FROM subscriptions WHERE provider_subscription_id = 'sub_1'`)).rows[0].user_id, null);
  assert.equal((await pool.query(`SELECT user_id FROM guest_claims WHERE ip_hash = 'hash'`)).rows[0].user_id, null, '防重复领取的哈希记录保留');
  assert.equal((await member.get('/')).headers.get('location')?.startsWith('/login'), true, '该用户的网页登录立即失效');

  const { rows: [entry] } = await pool.query(`SELECT target_id, reason, detail FROM admin_audit WHERE action = 'user.delete'`);
  assert.equal(entry.target_id, u.id);
  assert.equal(entry.reason, '用户申请注销');
  assert.equal(entry.detail.removed.ledger, 1);
  assert.doesNotMatch(JSON.stringify(entry), /leaving/, '审计不保存邮箱或用户名');
  assert.equal((await a.get(`/users/${u.id}/delete`)).status, 404);

  // 管理员自己不能被删除
  const { rows: [boss] } = await pool.query(`SELECT id, username FROM users WHERE email = 'boss@example.com'`);
  assert.match(await a.text(`/users/${boss.id}/delete`), /管理员账号不能在这里删除/);
  res = await a.post(`/users/${boss.id}/delete`, { confirm: 'boss@example.com', reason: '测试' });
  assert.equal(res.status, 409);
  assert.equal((await pool.query('SELECT 1 FROM users WHERE id = $1', [boss.id])).rowCount, 1);
});

test('本地开发默认跳过二步验证：邮箱验证码通过后直接进入管理端', async () => {
  const { app, config, mailbox } = buildApp({ pool });
  assert.equal(config.adminRequire2fa, false);
  await signInWithEmail(app, config, mailbox, 'dev@example.com');
  await pool.query(`INSERT INTO admins (user_id) SELECT id FROM users WHERE email = 'dev@example.com'`);
  const a = browser(app, config, ADMIN);
  await a.post('/login', { email: 'dev@example.com' });
  const res = await a.post('/login/verify', { code: mailbox.last('dev@example.com') });
  assert.equal(res.headers.get('location'), '/');
  assert.match(res.headers.getSetCookie().find((cookie) => cookie.startsWith('huaci_admin=')), /Max-Age=2592000(?:;|$)/);
  assert.match(await a.text('/'), /<h1>概览<\/h1>/);
  const { rows: [adminRow] } = await pool.query('SELECT totp_enabled_at FROM admins');
  assert.equal(adminRow.totp_enabled_at, null, '没有绑定 TOTP');

  // 打开二步验证时登录到一半留下的会话：本地关闭后直接可用，不再跳到 /2fa
  await pool.query('UPDATE admin_sessions SET verified_at = NULL');
  const resumed = await a.get('/');
  assert.equal(resumed.status, 200);
  assert.match(resumed.headers.getSetCookie().find((cookie) => cookie.startsWith('huaci_admin=')), /Max-Age=2592000(?:;|$)/);
  const { rows: [session] } = await pool.query('SELECT verified_at, expires_at FROM admin_sessions');
  assert.equal(session.expires_at - session.verified_at, 30 * 86400 * 1000);
  assert.equal((await a.get('/2fa')).headers.get('location'), '/');
});

test('运营报表：概览、安装、地区与语言、性能各自成页，按国家、语言、时段统计', async () => {
  const config = testConfig({ GEO_COUNTRY_HEADER: 'cf-ipcountry', TRUST_PROXY: '1', ADMIN_REQUIRE_2FA: '1' });
  const hosted = async ({ texts, target }) => ({
    translations: texts.map((t) => `[${target}] ${t}`),
    meta: { providerKey: 'primary', provider: 'deepseek', model: 'deepseek-flash', inputTokens: 1000, cachedTokens: 0, outputTokens: 800, latencyMs: 1500, fellBack: false },
  });
  const { app, mailbox } = buildApp({ pool, config, hosted });
  const ext = (path, { body, token, ip, country }) => app.request(new URL(`/api/extension${path}`, config.appOrigin), {
    method: 'POST',
    headers: { origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop', 'content-type': 'application/json', 'x-forwarded-for': ip, 'cf-ipcountry': country, 'x-huaci-version': '2.3.0', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body || {}),
  });
  for (const [ip, country, uiLanguage, target] of [['1.1.1.1', 'JP', 'ja', 'zh-Hans'], ['1.1.1.2', 'US', 'en', 'zh-Hans'], ['1.1.1.3', 'US', 'en', 'ja'], ['1.1.1.4', 'XX', 'de', 'en']]) {
    const { token } = await (await ext('/guest', { body: { uiLanguage }, ip, country })).json();
    assert.equal((await ext('/translate', { token, ip, country, body: { texts: ['Hello world'], target } })).status, 200);
  }
  const { rows: claims } = await pool.query('SELECT country, ui_lang FROM guest_claims ORDER BY created_at');
  assert.deepEqual(claims.map((c) => [c.country, c.ui_lang]), [['JP', 'ja'], ['US', 'en'], ['US', 'en'], [null, 'de']], 'XX 视为未知');
  const { rows: events } = await pool.query('SELECT country, target_lang FROM usage_events ORDER BY created_at');
  assert.deepEqual(events.map((e) => e.target_lang), ['zh-Hans', 'zh-Hans', 'ja', 'en']);
  // 响应速度：20 条流式划词请求与 2 条缓存命中（样本够 20 条才显示百分位）
  const { rows: [{ user_id: speedUser }] } = await pool.query('SELECT user_id FROM usage_events LIMIT 1');
  await pool.query(`INSERT INTO extension_upgrades (id, user_id, extension_id, from_version, to_version)
    SELECT gen_random_uuid(), $1, 'hogimafgjmlpdlnepojgigjkhaccbcbj', '2.2.0', '2.3.0' FROM generate_series(1, 2)`, [speedUser]);
  await pool.query(`INSERT INTO usage_events (user_id, kind, chars, cost_units, status, audience, country, surface, stream, provider, latency_ms, precheck_ms, ttft_ms, server_ms)
    SELECT $1, 'text', 10, 10, 'ok', 'member', 'SG', 'selection', true, 'deepseek', 700, 12, 300, 800 FROM generate_series(1, 20)`, [speedUser]);
  await pool.query(`INSERT INTO usage_events (user_id, kind, chars, cost_units, status, audience, country, surface, stream, provider, latency_ms, precheck_ms, server_ms)
    SELECT $1, 'text', 10, 10, 'ok', 'member', 'SG', 'selection', false, 'cache', 0, 10, 5 FROM generate_series(1, 2)`, [speedUser]);

  const { a } = await adminLogin(app, config, mailbox);
  const page = await a.text('/?range=7d');
  assert.match(page, /class="kpi"[\s\S]*安装[\s\S]*托管请求/);
  assert.match(page, /增长趋势[\s\S]*<svg class="chart"/);
  assert.match(page, /转化漏斗[\s\S]*class="funnel-steps"/);
  assert.doesNotMatch(page, /响应速度|目标语言|按服务商与模型|使用时段|扩展升级记录/, '专题内容不堆在首页');
  assert.match(page, /data-chart-date="[^"]+ Asia\/Shanghai"/);
  assert.match(page, /data-theme-form/, '页头有配色切换');
  // 首页的安装列表跟随所选时间范围
  const recent = [...page.matchAll(/<li class="recent-card"[\s\S]*?<\/time>[\s\S]*?class="recent-foot"/g)].map(([card]) => card.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '));
  assert.equal(recent.length, 4);
  assert.ok(recent.some((card) => /访客 日本 · 日语 .*2\.3\.0 安装 使用 注册 订阅 \d+ 次翻译/.test(card)), '状态、国家、界面语言、安装版本与安装后的用量');
  assert.ok(page.indexOf('id="recent-installs"') < page.indexOf('class="kpis"'), '最近安装在首页第一位');

  const installs = await a.text('/installs');
  assert.match(installs, /已开始使用[\s\S]*占安装 100\.0%/);
  assert.match(installs, /已注册[\s\S]*占安装 0\.0%/);
  assert.deepEqual(tableRows(installs, 'upgrades').map((row) => row.slice(1)), [['Chrome', '2.2.0', '2.3.0', '2']]);

  const audience = await a.text('/audience');
  assert.match(audience, /目标语言[\s\S]*简体中文[\s\S]*日语/);
  assert.match(audience, /aria-label="世界地图 · 使用分布"/);
  assert.match(audience, /data-country="US"[^>]*data-chart-values="[^>]*扩展安装[^>]*2/);
  assert.match(audience, /data-country="JP"[^>]*data-chart-values="[^>]*托管请求[^>]*1/);
  assert.match(await a.text('/audience?map=installs'), /按扩展安装数量着色/);
  assert.match(await a.text('/audience?map=revenue'), /所选范围内暂无收入分布数据/);
  assert.match(await a.text('/audience?map=constructor'), /aria-label="世界地图 · 使用分布"/);
  assert.deepEqual(tableRows(audience, 'countries').map((row) => [row[0], row[1], row[4]]),
    [['新加坡 · SG', '—', '22'], ['美国 · US', '2', '2'], ['日本 · JP', '1', '1']], '默认按请求数从多到少');

  const performance = await a.text('/performance');
  assert.match(performance, /使用时段[\s\S]*class="chart heat"/);
  assert.match(performance, /响应耗时[\s\S]*P50/);
  assert.deepEqual(tableRows(performance, 'speed').find((row) => row[0].endsWith('SG')).slice(1), ['22', '800 ms', '800 ms', '300 ms', '300 ms', '12 ms', '700 ms', '700 ms', '—', '9.1%', '—'],
    '总耗时含缓存命中；首字只算流式；模型耗时不含缓存命中');
  const surfaces = tableRows(await a.text('/performance?by=surface'), 'speed');
  assert.deepEqual(surfaces.map((row) => row.slice(0, 2)), [['划词弹窗', '22'], ['未标记（旧版扩展）', '4']]);
  assert.equal(surfaces[1][2], '—', '样本不足 20 条时不显示百分位');
  assert.match(await a.text('/api-usage'), /data-chart-values="[^<]*合计[^<]*7,200/);

  // 配色与用户端共用 theme Cookie
  await a.post('/preferences/theme', { theme: 'dark', next: '/' });
  assert.match(await a.text('/'), /<html lang="zh-CN" data-theme="dark">/);
});

test('功能统计：同一账户同一功能同一天只算 1 次；失败也算使用，仅被拒单列，旧版未分类请求单列，2.4.0+ 单独计数', async () => {
  const { app, config, mailbox } = buildApp({ pool, config: testConfig({ ADMIN_REQUIRE_2FA: '1' }) });
  const { a } = await adminLogin(app, config, mailbox);
  const { rows } = await pool.query(`INSERT INTO users (email, username, kind)
    SELECT CASE WHEN n > 1 THEN 'report-' || n || '@example.com' END, 'report-' || n,
           CASE WHEN n = 1 THEN 'guest' ELSE 'member' END
    FROM generate_series(1, 6) n RETURNING id`);
  const accounts = rows.map(({ id }) => id);
  const reference = new Date();
  // 版本：2.4.0 起上报功能类别；按数字比较，2.10.0 与 2.4.0.1（Firefox）都算新版，2.3.9 不算。
  for (const [kind, surface, status, users, requests, age, version] of [
    ['text', 'reader', 'ok', 6, 1, '1 day', '2.3.0'],
    ['text', 'image', 'ok', 5, 1, '1 day', null],
    ['image', null, 'ok', 3, 1, '1 day', '2.4.0.1'],
    ['text', 'image', 'ok', 5, 2, '1 day', '2.3.0'],
    ['text', 'pdf', 'ok', 4, 3, '1 day', '2.10.0'],
    ['text', 'pdf', 'failed', 6, 1, '1 day', '2.3.9'],
    ['text', 'pdf', 'ok', 6, 1, '8 days', '2.4.0'],
    ['text', null, 'ok', 6, 1, '0 seconds', null],
    // 截图翻译的识图带 surface，归截图翻译；在线视频双语字幕单独一项
    ['image', 'screenshot', 'ok', 2, 1, '1 day', '2.6.0'],
    ['text', 'stream', 'ok', 1, 2, '1 day', '2.6.0'],
  ]) {
    await pool.query(`INSERT INTO usage_events (user_id, kind, surface, status, chars, cost_units, created_at, ext_version)
      SELECT account, $2, $3, $4, 0, 0, $7::timestamptz - $6::interval, $8
      FROM unnest($1::uuid[]) AS u(account) CROSS JOIN generate_series(1, $5::int)`,
    [accounts.slice(0, users), kind, surface, status, requests, age, reference, version]);
  }

  // 被拒：用户 1 在三天前被拒双语阅读（那天没用成，两条去重成 1 天）；被拒整站翻译（从没用过）；
  // 当天已经用过 PDF 的被拒不重复计入。
  await pool.query(`INSERT INTO usage_rejections (user_id, reason, surface, created_at) VALUES
    ($1, 'insufficient_credits', 'reader', $2::timestamptz - interval '3 days'),
    ($1, 'rate_limited', 'reader', $2::timestamptz - interval '3 days'),
    ($1, 'insufficient_credits', 'site', $2::timestamptz - interval '1 day'),
    ($1, 'insufficient_credits', 'pdf', $2::timestamptz - interval '1 day')`, [accounts[0], reference]);

  const page = await a.text('/features?range=7d');
  const ranking = page.match(/<table data-table="features">[\s\S]*?<\/table>/)?.[0];
  assert.ok(ranking);
  const entries = tableRows(page, 'features');
  // 列：功能、使用天次、使用人数、2.4.0+ 天次、2.4.0+ 人数、人均天数、覆盖率、仅被拒天次、请求数。范围外（8 天前）的请求不计。
  // 图片翻译：用户 1–3 当天有新版识图，同一天的旧版图片文字翻译不影响这天算作新版。
  assert.deepEqual(entries, [
    ['双语阅读', '6', '6', '0', '0', '1.0', '100.0%', '1', '6'],
    ['整份 PDF 翻译', '6', '6', '4', '4', '1.0', '100.0%', '0', '18'],
    ['图片翻译', '5', '5', '3', '3', '1.0', '83.3%', '0', '18'],
    ['截图翻译', '2', '2', '2', '2', '1.0', '33.3%', '0', '2'],
    ['在线视频双语字幕', '1', '1', '1', '1', '1.0', '16.7%', '0', '2'],
    ['整站翻译', '0', '0', '0', '0', '—', '0.0%', '1', '0'],
    ['划词翻译', '0', '0', '0', '0', '—', '0.0%', '0', '0'], ['翻译面板', '0', '0', '0', '0', '—', '0.0%', '0', '0'],
    ['网页区域', '0', '0', '0', '0', '—', '0.0%', '0', '0'], ['视频字幕（实时 / 整份）', '0', '0', '0', '0', '—', '0.0%', '0', '0'],
    ['其他译法', '0', '0', '0', '0', '—', '0.0%', '0', '0'],
    ['未区分（旧版扩展）', '6', '6', '0', '0', '1.0', '100.0%', '0', '6'],
  ]);
  assert.match(page, /有托管请求被受理 · 其中 2\.4\.0\+ 4/);
  assert.match(ranking, /<tr class="muted"><td>划词翻译<\/td>/, '没用过也没被拒的功能淡化显示');
  // 换一列排序：未区分的旧版请求始终放在最后
  const byRequests = tableRows(await a.text('/features?range=7d&sort_features=-requests'), 'features').map((row) => row[0]);
  assert.deepEqual([byRequests[0], byRequests.at(-1)], ['整份 PDF 翻译', '未区分（旧版扩展）']);
  assert.doesNotMatch(ranking, /report-/);
  assert.match(page, /使用天次[\s\S]*?26[\s\S]*?已使用功能 5 \/ 11/);
  assert.match(page, /仅被拒天次[\s\S]*?>2</);
});

test('托管功能统计在管理端展示，用户端只保留常规用量页面', async () => {
  const timeZone = 'America/Los_Angeles';
  const config = testConfig({ REPORT_TIMEZONE: timeZone, ADMIN_REQUIRE_2FA: '1' });
  const { app, mailbox } = buildApp({ pool, config });
  const { a } = await adminLogin(app, config, mailbox);
  const customer = await signInWithEmail(app, config, mailbox, 'feature-user@example.com');
  const { rows: [{ id }] } = await pool.query("SELECT id FROM users WHERE email = 'feature-user@example.com'");
  const today = dayLabels(1, timeZone)[0];
  await pool.query(`INSERT INTO usage_events (user_id, kind, surface, status, chars, cost_units, created_at, browser, browser_major, os)
    SELECT $1, kind, surface, status, 0, 0, ($2::date::timestamp + age) AT TIME ZONE $3, $4, $5, $6 FROM (VALUES
      ('text', 'pdf', 'ok', interval '-3 days 16 hours'),
      ('text', 'pdf', 'ok', interval '-3 days 19 hours'),
      ('text', 'pdf', 'ok', interval '-1 day 1 hour'),
      ('image', NULL, 'ok', interval '-2 days 1 hour'),
      ('text', 'image', 'ok', interval '-2 days 2 hours'),
      ('text', 'site', 'failed', interval '-1 day 1 hour'),
      ('text', 'panel', 'ok', interval '0 hours')
    ) AS e(kind, surface, status, age)`, [id, today, timeZone, 'chrome', 142, 'windows']);

  const detail = `/users/${id}`;
  // 列：功能、使用天数、请求数。PDF 三条请求落在两天；识图与图片文字翻译同一天算 1 天；失败的整站翻译也算使用。
  const counts = /整份 PDF 翻译<\/td><td class="num">2<\/td><td class="num">3<\/td>[\s\S]*图片翻译<\/td><td class="num">1<\/td><td class="num">2<\/td>/;
  const personal = await customer.text('/usage');
  assert.match(personal, /用量与点数/);
  assert.doesNotMatch(personal, /\/usage\/features|托管功能使用/);
  // 页头的「功能」子菜单里有功能页名称（翻译面板等），只检查正文
  const personalMain = personal.match(/<main[\s\S]*<\/main>/)?.[0] || personal;
  assert.doesNotMatch(personalMain, /data-feature|整份 PDF 翻译|翻译面板|识图|未区分/, '用户端请求明细不显示功能类别');
  assert.equal((await customer.get('/usage/features')).status, 404);

  const adminDetail = await a.text(`${detail}?tab=usage`);
  const featureTable = adminDetail.match(/<table data-table="user-features">[\s\S]*?<\/table>/)?.[0];
  assert.ok(featureTable);
  assert.match(featureTable, counts);
  assert.match(featureTable, /翻译面板<\/td><td class="num">1<\/td><td class="num">1<\/td>/);
  assert.match(featureTable, /整站翻译<\/td><td class="num">1<\/td><td class="num">1<\/td>/);
  assert.doesNotMatch(adminDetail, /查看用户已授权的功能统计|授权范围内|向技术支持分享统计/);
  assert.match(await a.text(detail), /<dt>最近客户端<\/dt><dd>Chrome 142 · Windows<\/dd>/);
  assert.equal((await a.post(detail + '/feature-usage', {})).status, 404, '旧的授权查看入口已移除');

  // 访客也显示托管功能使用（访客合并进正式账户前就可能用过点数翻译）
  const { rows: [{ id: guest }] } = await pool.query("INSERT INTO users (kind, username) VALUES ('guest', 'feature-guest') RETURNING id");
  await pool.query(`INSERT INTO usage_events (user_id, kind, surface, status, chars, cost_units, created_at, ext_version)
    VALUES ($1, 'image', NULL, 'ok', 0, 0, now() - interval '1 minute', '2.4.0'), ($1, 'text', 'image', 'ok', 0, 0, now() - interval '1 minute', '2.4.0')`, [guest]);
  const guestPage = await a.text(`/users/${guest}?tab=usage`);
  const guestTable = guestPage.match(/<table data-table="user-features">[\s\S]*?<\/table>/)?.[0];
  // 请求明细逐条列出功能与扩展版本
  const features = [...guestPage.matchAll(/<td data-feature>([\s\S]*?)<\/td><td dir="ltr">([^<]*)<\/td>/g)].map(([, f, v]) => [f.replace(/<[^>]+>/g, '').trim(), v]);
  assert.deepEqual(features.sort(), [['图片翻译 识图', '2.4.0'], ['图片翻译', '2.4.0']]);
  assert.ok(guestTable, '访客详情页显示托管功能使用');
  assert.match(guestTable, /图片翻译<\/td><td class="num">1<\/td><td class="num">2<\/td>/);
  assert.equal((await customer.post('/usage/features/share', {})).status, 404, '分享入口已移除');
  assert.equal((await customer.post('/usage/features/revoke', {})).status, 404, '撤回入口已移除');
});

test('地区与语言：浏览器与系统按托管请求汇总', async () => {
  const { audiencePage } = await import('../ui/admin/pages/audience.js');
  const { rows: [user] } = await pool.query(
    "INSERT INTO users (email, username) VALUES ('client@example.com', 'client') RETURNING id",
  );
  await pool.query(`INSERT INTO usage_events (user_id, kind, surface, status, chars, cost_units, browser, browser_major, os, created_at)
    VALUES ($1, 'text', 'pdf', 'ok', 10, 10, 'chrome', 142, 'windows', now() - interval '1 minute'),
           ($1, 'text', 'pdf', 'ok', 10, 10, 'edge', 142, 'windows', now() - interval '1 minute'),
           ($1, 'text', 'reader', 'ok', 10, 10, 'firefox', 141, 'macos', now() - interval '1 minute')`, [user.id]);
  const range = await resolveRange(pool, { key: '7d' }, { timeZone: 'Asia/Shanghai' });
  const report = await audienceReport(pool, range);
  assert.deepEqual(Object.fromEntries(report.clients.map((row) => [
    `${row.browser}:${row.browser_major}:${row.os}`, row.requests,
  ])), { 'chrome:142:windows': 1, 'edge:142:windows': 1, 'firefox:141:macos': 1 });
  const page = String(await audiencePage({ admin: { email: 'client@example.com' }, range, report, geoConfigured: false }));
  assert.match(page, /浏览器与系统/);
  assert.match(page, /Chrome 142/);
  assert.match(page, /Windows/);
  assert.match(page, /macOS/);
});

test('运营报表：同一时区的自然日汇总与图表一致，历史无服务商记录也计入 token，缓存不重复', async () => {
  const { apiUsagePage } = await import('../ui/admin/pages/api-usage.js');
  const timeZone = 'America/New_York';
  const day = dayLabels(7, timeZone)[0];
  const { rows: [boundary] } = await pool.query('SELECT $1::date::timestamp AT TIME ZONE $2 AS start', [day, timeZone]);
  const { rows: [user] } = await pool.query("INSERT INTO users (email, username) VALUES ('legacy@example.com', 'legacy') RETURNING id");
  for (const offset of [-1, 1]) {
    await pool.query(`INSERT INTO usage_events (user_id, kind, chars, cost_units, status, input_tokens, cached_tokens, output_tokens, cost_micros, created_at)
      VALUES ($1, 'text', 250, 250, 'ok', 400, 100, 200, 12000, $2)`, [user.id, new Date(boundary.start.getTime() + offset)]);
  }
  const range = await resolveRange(pool, { key: '7d' }, { timeZone });
  const report = await apiReport(pool, range);
  assert.equal(report.current.requests, 1);
  assert.equal(report.previous.requests, 1);
  assert.equal(report.series[0].requests, 1);
  assert.equal(report.series.reduce((sum, row) => sum + row.requests, 0), report.current.requests);
  const first = report.series[0];
  assert.deepEqual([first.key, first.input_tokens, first.cached_tokens, first.output_tokens], [day, 300, 100, 200]);
  assert.equal(report.models.length, 0, '没有服务商标记，不伪造模型明细');
  const page = String(await apiUsagePage({ admin: { email: 'boss@example.com' }, range, report }));
  assert.match(page, /输入 token[\s\S]*<strong>400<\/strong>[\s\S]*缓存命中 25\.0%/);
  assert.match(page, /输出 token[\s\S]*<strong>200<\/strong>/);
  assert.match(page, /600 token/);
  assert.match(page, /data-chart-date="[^"]+ America\/New_York"/);
  assert.match(page, /&quot;合计&quot;,&quot;value&quot;:&quot;600&quot;/);
  const codes = ['US', 'JP', 'SG', 'CN', 'IN', 'GB', 'FR', 'DE', 'CA', 'AU', 'BR', 'MX', 'KR', 'TH', 'VN', 'MY', 'ID', 'PH', 'TW', 'HK'];
  await pool.query(`INSERT INTO usage_events (user_id, kind, chars, cost_units, status, country, created_at)
    SELECT $1, 'text', 1, 1, 'ok', code, now() - interval '1 second' FROM unnest($2::text[]) AS code`, [user.id, codes]);
  assert.equal((await audienceReport(pool, range)).countries.usage.length, codes.length, '地图与国家表提供全部地区，不截断');
});

test('支出分摊：一次性记在当天，每月按年 / 365 天分摊，结束日之后不再计入', async () => {
  const { allocateExpenses, parseExpense } = await import('../src/admin/finance.js');
  const labels = ['2026-10-01', '2026-10-02', '2026-10-03'];
  const byDay = allocateExpenses([
    { category: 'domain', amount_cents: 1200, recurring: 'none', start_date: '2026-10-02', end_date: null },
    { category: 'server', amount_cents: 3650, recurring: 'monthly', start_date: '2026-09-01', end_date: '2026-10-02' },
    { category: 'tools', amount_cents: 36500, recurring: 'yearly', start_date: '2026-10-03', end_date: null },
  ], labels);
  assert.deepEqual(byDay['2026-10-01'], { server: 120 });
  assert.deepEqual(byDay['2026-10-02'], { domain: 1200, server: 120 });
  assert.deepEqual(byDay['2026-10-03'], { tools: 100 });
  assert.equal(dayLabels(3, 'UTC', 0, new Date('2026-10-15T12:00:00Z')).join(), '2026-10-13,2026-10-14,2026-10-15');
  assert.equal(dayLabels(2, 'UTC', 2, new Date('2026-10-15T12:00:00Z')).join(), '2026-10-12,2026-10-13');
  assert.equal(parseExpense({ category: 'server', amount: '-1', start_date: '2026-10-01' }), null);
  assert.equal(parseExpense({ category: 'server', amount: '9.99', recurring: 'monthly', start_date: '2026-10-02', end_date: '2026-10-01' }), null);
  assert.deepEqual(parseExpense({ category: 'server', amount: '9.99', recurring: 'monthly', start_date: '2026-10-01', note: ' VPS ' }),
    { category: 'server', recurring: 'monthly', amountCents: 999, startDate: '2026-10-01', endDate: null, note: 'VPS' });
});

test('经营收支：收入、支出、利润与 API 消耗；录入支出写审计；模型成本可改按账单', async () => {
  const config = testConfig({ ADMIN_REQUIRE_2FA: '1' });
  const { app, mailbox, settings } = buildApp({ pool, config });
  const { a } = await adminLogin(app, config, mailbox);
  const { rows: [owner] } = await pool.query(`SELECT id FROM users WHERE email = 'boss@example.com'`);
  // 两笔订单：同一订阅的首期与续费，各 $29.99；一个请求的模型成本 $1.00
  await pool.query(
    `INSERT INTO orders (user_id, provider, provider_order_id, provider_subscription_id, plan, amount, currency, status, created_at)
     VALUES ($1, 'creem', 'tran_a', 'sub_x', 'yearly', 2999, 'USD', 'paid', now() - interval '2 days'),
            ($1, 'creem', 'tran_b', 'sub_x', 'yearly', 2999, 'USD', 'paid', now() - interval '1 hour')`, [owner.id]);
  await pool.query(
    `INSERT INTO usage_events (user_id, kind, chars, cost_units, status, audience, provider, model, input_tokens, cached_tokens, output_tokens, cost_micros, latency_ms)
     VALUES ($1, 'text', 1000, 2, 'ok', 'member', 'deepseek', 'deepseek-flash', 400, 100, 300, 1000000, 1200)`, [owner.id]);

  let res = await a.post('/expenses', { category: 'domain', amount: '12.00', recurring: 'none', start_date: new Date().toISOString().slice(0, 10), note: 'huaci.app' });
  assert.equal(res.headers.get('location'), '/expenses');
  await a.post('/expenses', { category: 'server', amount: 'abc', recurring: 'monthly', start_date: '2026-01-01' });
  const { rows: expenseRows } = await pool.query('SELECT category, amount_cents FROM expenses');
  assert.deepEqual(expenseRows, [{ category: 'domain', amount_cents: 1200 }], '无效金额不保存');
  assert.match(await a.text('/expenses'), /域名[\s\S]*US\$12\.00[\s\S]*huaci\.app/);

  const page = await a.text('/business?range=7d');
  assert.match(page, /净收入[\s\S]*US\$59\.98/);
  // 支出 = 模型 $1.00 + 手续费 2 × $0.40 + 3.9% × $59.98（$2.34）+ 域名 $12.00 = $16.14；利润 = $43.84
  assert.match(page, /总支出[\s\S]*US\$16\.14/);
  assert.match(page, /利润[\s\S]*US\$43\.84/);
  assert.match(page, /续费收入[\s\S]*US\$29\.99/);
  assert.match(await a.text('/'), /净收入[\s\S]*US\$59\.98/, '首页的净收入与经营页一致');
  const api = await a.text('/api-usage');
  assert.match(api, /输入 token[\s\S]*400[\s\S]*缓存命中 25\.0%/);
  assert.deepEqual(tableRows(api, 'models')[0].slice(0, 3), ['DeepSeek 官方', 'deepseek-flash', '1']);

  // 改按账单：没有录入模型 API 账单时，利润表的模型成本为 0
  await settings.set('api_cost_source', 'bills');
  assert.match(await a.text('/business?range=7d'), /总支出[\s\S]*US\$15\.14[\s\S]*模型成本按账单/);
  const report = await businessReport(pool, await resolveRange(pool, { key: 'all' }, { timeZone: 'Asia/Shanghai' }), await settings.all());
  assert.deepEqual([report.finance.previous, Math.round(report.finance.current.net)], [null, 5998], '全部时间没有上一周期');

  const { rows: [expense] } = await pool.query('SELECT id FROM expenses');
  await a.post(`/expenses/${expense.id}/delete`, { reason: '录错' });
  assert.equal((await pool.query('SELECT 1 FROM expenses WHERE deleted_at IS NULL')).rowCount, 0);
  assert.match(await a.text('/audit'), /expense\.delete[\s\S]*录错[\s\S]*expense\.create/);
});

test('每位用户的 API 使用都有记录：成功、失败与被拒（点数不足等），在 API 用量与用户详情里可查', async () => {
  const config = testConfig({ ADMIN_REQUIRE_2FA: '1' });
  let fail = false;
  const hosted = async ({ texts, target }) => {
    const meta = { providerKey: 'primary', provider: 'deepseek', model: 'deepseek-flash', latencyMs: 900 };
    if (fail) throw Object.assign(new Error('x'), { code: 'timeout', meta });
    return { translations: texts.map((t) => `[${target}] ${t}`), meta: { ...meta, inputTokens: 120, cachedTokens: 0, outputTokens: 80, fellBack: false } };
  };
  const { app, mailbox } = buildApp({ pool, config, hosted });
  const ext = (path, { token, body } = {}) => app.request(new URL(`/api/extension${path}`, config.appOrigin), {
    method: 'POST',
    headers: { origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop', 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body || {}),
  });
  const { token } = await (await ext('/guest')).json();
  assert.equal((await ext('/translate', { token, body: { texts: ['Hello'], target: 'fr' } })).status, 200);
  fail = true;
  assert.equal((await ext('/translate', { token, body: { texts: ['Hello'], target: 'fr' } })).status, 502);
  fail = false;
  assert.equal((await ext('/translate', { token, body: { texts: ['x'.repeat(7000)], target: 'fr' } })).status, 413);
  await pool.query(`UPDATE credit_ledger SET amount_units = 500 WHERE entry_type = 'guest_grant'`);
  assert.equal((await ext('/translate', { token, body: { texts: ['x'.repeat(2000)], target: 'ja' } })).status, 402);
  assert.equal((await ext('/translate', { token, body: { texts: [] } })).status, 400, '格式错误的请求不记录');

  const { rows: rejections } = await pool.query('SELECT reason, audience, chars, cost_units, target_lang FROM usage_rejections ORDER BY created_at');
  assert.deepEqual(rejections, [
    { reason: 'too_long', audience: 'guest', chars: 7000, cost_units: null, target_lang: 'fr' },
    { reason: 'insufficient_credits', audience: 'guest', chars: 2000, cost_units: '2000', target_lang: 'ja' },
  ]);
  assert.equal((await pool.query('SELECT 1 FROM usage_events')).rowCount, 2, '成功与失败各一条');

  const { a } = await adminLogin(app, config, mailbox);
  const list = await a.text('/api-usage/users?range=7d');
  assert.match(list, />guest_[a-z0-9]+<\/a>/);
  assert.deepEqual(tableRows(list, 'api-users')[0].slice(1, 5), ['访客', '2', '1', '2'], '请求 2（含失败 1）、被拒 2');
  assert.match(await a.text('/api-usage/users?sort=-rejected'), /<th class="num" aria-sort="descending"><a href="[^"]*sort=rejected[^"]*">被拒/, '再点一次改为升序');
  const { rows: [g] } = await pool.query(`SELECT id FROM users WHERE kind = 'guest'`);
  const detail = await a.text(`/users/${g.id}?tab=usage`);
  assert.match(detail, /请求[\s\S]*<strong>2<\/strong>[\s\S]*失败 1 · 被拒 2/);
  assert.match(detail, /用过的模型[\s\S]*deepseek-flash/);
  assert.match(detail, /被拒绝的请求[\s\S]*点数不足[\s\S]*超过单次字数上限/);
  assert.match(detail, /失败（已返还） <span class="muted" title="timeout">模型响应超时<\/span>/, '错误码显示中文说明，原码放在悬停提示里');
  const summary = await a.text('/api-usage');
  assert.match(summary, /被拒绝的请求<\/span><span class="delta down">新增/);
  assert.equal(tableRows(summary, 'rejections').length, 2);
  const events = await a.text('/events');
  assert.equal(tableRows(events, 'failures').length, 1);
  assert.match(events, /模型响应超时<b>1<\/b>/);
  assert.equal(tableRows(await a.text('/events?result=fallback'), 'failures').length, 0);
});

test('用户列表：显示扩展版本与最近使用；按类型、浏览器、版本、订阅、使用时间、冻结筛选，可排序与分页', async () => {
  const config = testConfig({ ADMIN_REQUIRE_2FA: '1' });
  const { app, mailbox } = buildApp({ pool, config });
  const { a } = await adminLogin(app, config, mailbox);
  const CHROME = 'hogimafgjmlpdlnepojgigjkhaccbcbj';
  const EDGE = 'mojcgjimlkkbohomcijkmoefpeekmohe';
  const user = async (username, kind = 'member') => (await pool.query(
    `INSERT INTO users (kind, email, username) VALUES ($1, $2, $3) RETURNING id`,
    [kind, kind === 'member' ? `${username}@example.com` : null, username])).rows[0].id;
  const ext = (id, extensionId, version, seenDaysAgo = 1) => pool.query(
    `INSERT INTO user_extensions (user_id, extension_id, version, version_seen_at, last_seen_at)
     VALUES ($1, $2, $3, CASE WHEN $3::text IS NULL THEN NULL ELSE now() END, now() - make_interval(days => $4))`,
    [id, extensionId, version, seenDaysAgo]);
  const newest = await user('newest');
  await ext(newest, CHROME, '2.3.0');
  const older = await user('older');
  await ext(older, CHROME, '2.2.0', 40);
  await ext(older, EDGE, '2.10.0', 40);
  const edgeOld = await user('edgeold');
  await ext(edgeOld, EDGE, '2.2.0', 3);
  const unknown = await user('unknown');
  await ext(unknown, CHROME, null, 100);
  const frozen = await user('frozenuser');
  await pool.query('UPDATE users SET hosted_frozen_at = now() WHERE id = $1', [frozen]);
  await pool.query(`INSERT INTO subscriptions (user_id, provider, provider_subscription_id, plan, status, current_period_end, last_event_at)
    VALUES ($1, 'creem', 'sub_1', 'monthly', 'active', now() + interval '20 days', now())`, [newest]);
  await pool.query(`INSERT INTO usage_events (user_id, kind, chars, cost_units, status) VALUES ($1, 'text', 900, 900, 'ok')`, [edgeOld]);
  const guest = await user('guestuser', 'guest');
  await ext(guest, CHROME, '2.3.0');

  const { rows: [{ username: boss }] } = await pool.query("SELECT username FROM users WHERE email = 'boss@example.com'");
  const names = async (query) => [...(await a.text(`/users${query}`)).matchAll(/<td><a href="\/users\/[^"]+">([^<]+)<\/a>/g)].map((m) => m[1]).filter((n) => n !== boss);
  const list = await a.text('/users');
  assert.match(list, /<td data-versions>Chrome 2\.2\.0 · Edge 2\.10\.0<\/td>/, '版本号按数字比较：2.10.0 比 2.3.0 新，不标旧版');
  assert.match(list, /<td data-versions>Edge 2\.2\.0 <span class="tag warn">旧版<\/span><\/td>/);
  assert.match(list, /<option value="outdated">非最新版（低于 2\.10\.0）<\/option>/);
  assert.match(list, /<option value="2\.10\.0">2\.10\.0（最新） · 1 人<\/option>/, '版本下拉带人数');
  assert.doesNotMatch(list, /guestuser/, '默认只列注册用户');

  assert.deepEqual((await names('?kind=guest')).sort(), ['guestuser']);
  assert.deepEqual((await names('?version=2.2.0')).sort(), ['edgeold', 'older']);
  assert.deepEqual(await names('?version=2.2.0&browser=edge'), ['edgeold'], '浏览器与版本作用于同一条扩展记录');
  assert.deepEqual((await names('?version=outdated')).sort(), ['edgeold', 'newest']);
  assert.deepEqual((await names('?version=none')).sort(), ['frozenuser', 'unknown']);
  assert.deepEqual(await names('?sub=active'), ['newest']);
  assert.ok(!(await names('?sub=none')).includes('newest'));
  assert.deepEqual((await names('?active=7')).sort(), ['edgeold', 'newest']);
  assert.deepEqual((await names('?active=idle30')).sort(), ['older', 'unknown']);
  assert.deepEqual(await names('?frozen=1'), ['frozenuser']);
  assert.equal((await names('?sort=-usage'))[0], 'edgeold');
  assert.deepEqual((await names('?sort=user')).slice(0, 2), ['edgeold', 'frozenuser'], '按用户名升序');
  assert.equal((await names('?sort=-version'))[0], 'older', '版本按数字排序：2.10.0 最新');
  assert.deepEqual((await names('?sort=-active')).slice(0, 2), ['edgeold', 'newest'], '最近使用取扩展请求与托管请求中较晚的一个');
  assert.deepEqual(await names('?q=older&kind=guest'), []);
  assert.match(await a.text('/users?version=nonsense&sort=bogus&page=-3'), /共 \d+ 位/, '无效参数按未设置处理');
  // 默认列出全部时间；按注册时间筛选，不受报表的时间范围影响
  await pool.query("UPDATE users SET created_at = now() - interval '200 days' WHERE id = $1", [older]);
  await a.get('/?range=7d');
  assert.ok((await names('')).includes('older'));
  assert.ok(!(await names('?range=30d')).includes('older'));
  const detail = await a.text(`/users/${older}`);
  assert.match(detail, /<dd data-ext-versions>Chrome <strong dir="ltr">2\.2\.0<\/strong> <span class="tag warn">旧版 · 最新 2\.10\.0<\/span> <span class="muted">记录于 [^<]+<\/span><br>Edge <strong dir="ltr">2\.10\.0<\/strong> <span class="tag ok">最新<\/span>/);
  assert.match(await a.text(`/users/${unknown}`), /<dd data-ext-versions>Chrome <span class="muted">未记录/);

  // 分页：每页 100 位
  await pool.query(`INSERT INTO users (kind, email, username) SELECT 'member', 'bulk' || i || '@example.com', 'bulk' || i FROM generate_series(1, 120) AS i`);
  const first = await a.text('/users');
  assert.match(first, /共 126 位 · 第 1 \/ 2 页/);
  assert.match(first, /<a href="\/users\?page=2#table-users">下一页 →<\/a>/);
  const second = await a.text('/users?page=2');
  assert.match(second, /<a href="\/users#table-users">← 上一页<\/a>/);
  assert.equal((await names('?page=2')).length + 1, 26, '第二页 26 位（含管理员）');
  assert.match(await a.text('/users?page=9'), /共 126 位 · 第 2 \/ 2 页/, '越过最后一页时回到最后一页');
});


test('扩展版本：Firefox 商店修订号（2.x.y.1）与 Chrome/Edge 的 2.x.y 同为最新，不把后者标成旧版', async () => {
  const config = testConfig({ ADMIN_REQUIRE_2FA: '1' });
  const { app, mailbox } = buildApp({ pool, config });
  const { a } = await adminLogin(app, config, mailbox);
  const user = async (username) => (await pool.query(
    `INSERT INTO users (kind, email, username) VALUES ('member', $1, $2) RETURNING id`, [`${username}@example.com`, username])).rows[0].id;
  const ext = (id, extensionId, version) => pool.query(
    `INSERT INTO user_extensions (user_id, extension_id, version, version_seen_at, last_seen_at) VALUES ($1, $2, $3, now(), now())`,
    [id, extensionId, version]);
  const chrome = await user('release-chrome');
  await ext(chrome, 'hogimafgjmlpdlnepojgigjkhaccbcbj', '9.4.0');
  const firefox = await user('release-firefox');
  await ext(firefox, 'huaci@huaci.app', '9.4.0.1');
  const behind = await user('release-behind');
  await ext(behind, 'mojcgjimlkkbohomcijkmoefpeekmohe', '9.3.0');

  assert.match(await a.text(`/users/${chrome}`), /<dd data-ext-versions>Chrome <strong dir="ltr">9\.4\.0<\/strong> <span class="tag ok">最新<\/span>/);
  assert.match(await a.text(`/users/${firefox}`), /<dd data-ext-versions>Firefox <strong dir="ltr">9\.4\.0\.1<\/strong> <span class="tag ok">最新<\/span>/);
  assert.match(await a.text(`/users/${behind}`), /<span class="tag warn">旧版 · 最新 9\.4\.0<\/span>/);
  const list = await a.text('/users?q=release-');
  assert.match(list, /<option value="outdated">非最新版（低于 9\.4\.0）<\/option>/);
  assert.match(list, /<td data-versions>Chrome 9\.4\.0<\/td>/);
  assert.match(list, /<td data-versions>Edge 9\.3\.0 <span class="tag warn">旧版<\/span><\/td>/);
  const outdated = [...(await a.text('/users?q=release-&version=outdated')).matchAll(/<td><a href="\/users\/[^"]+">(release-[^<]+)<\/a>/g)].map((m) => m[1]);
  assert.deepEqual(outdated, ['release-behind']);
});
