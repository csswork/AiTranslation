import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { after, before, beforeEach, test } from 'node:test';
import { LANGUAGES } from '../src/translation/languages.js';
import { extensionIdFromRedirect, FIREFOX_EXTENSION_ID, FIREFOX_CALLBACK_PATH } from '../src/auth/extension.js';
import { browser, buildApp, createTestPool, resetData, signInWithEmail, testConfig } from './helpers.mjs';

let pool;
before(async () => { pool = await createTestPool(); });
after(async () => { await pool?.end(); });
beforeEach(async () => { await resetData(pool); });

const EXT_ID = 'abcdefghijklmnopabcdefghijklmnop';
const ORIGIN = `chrome-extension://${EXT_ID}`;
const REDIRECT = `${ORIGIN}/src/auth/callback.html`;
const pkce = () => {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};
const authorizeUrl = (challenge, redirect = REDIRECT) =>
  `/extension/authorize?redirect_uri=${encodeURIComponent(redirect)}&code_challenge=${challenge}&code_challenge_method=S256&state=s-1`;

/** 走完扩展登录：网页登录 → 授权确认 → 用授权码换令牌。返回令牌。 */
async function extensionLogin(app, config, mailbox, email) {
  const { verifier, challenge } = pkce();
  // 同一邮箱 60 秒内只能发一次验证码；测试里重复登录时把旧验证码挪到更早
  await pool.query("UPDATE email_codes SET created_at = now() - interval '2 minutes'");
  const b = await signInWithEmail(app, config, mailbox, email);
  await b.get(authorizeUrl(challenge));
  const res = await b.post('/extension/authorize/confirm', { decision: 'approve' });
  const code = new URL(res.headers.get('location')).searchParams.get('code');
  const token = await api(app, config, '/token', { method: 'POST', body: { code, code_verifier: verifier, redirect_uri: REDIRECT } });
  return { token: (await token.json()).token, browser: b };
}

function api(app, config, path, { method = 'GET', token, body, origin = ORIGIN, headers: extra = {} } = {}) {
  const headers = { origin, ...extra };
  if (token) headers.authorization = `Bearer ${token}`;
  const encoded = body ? JSON.stringify(body) : undefined;
  if (encoded) {
    headers['content-type'] = 'application/json';
    headers['content-length'] = String(Buffer.byteLength(encoded));
  }
  return app.request(new URL(`/api/extension${path}`, config.appOrigin), { method, headers, body: encoded });
}

test('扩展升级复用已匹配的商店 ID，重试只留一条记录，常规请求从会话读取新版', async () => {
  const config = testConfig({ EXTENSION_IDS: `${EXT_ID},${FIREFOX_EXTENSION_ID}` });
  const { hosted } = fakeHosted();
  const { app } = buildApp({ pool, config, hosted });
  const guest = await api(app, config, '/guest', { method: 'POST', body: { extensionId: EXT_ID }, headers: { 'x-huaci-version': '2.3.0' } });
  const { token, extensionRegistered } = await guest.json();
  assert.equal(extensionRegistered, true);
  const report = (body, origin = '') => api(app, config, '/version', { method: 'POST', token, origin, body });
  const from = '2.3.0', to = '2.4.0';
  const upgrade = { id: randomUUID(), from, to };
  const body = { version: to, upgrades: [upgrade] };
  assert.equal((await report({ version: to, upgrades: [{ ...upgrade, from: to, to: from }] })).status, 400);
  const retry = await Promise.all([report(body), report(body)]);
  assert.ok(retry.every((res) => res.status === 204));
  const { rows } = await pool.query('SELECT extension_id, from_version, to_version FROM extension_upgrades');
  assert.deepEqual(rows, [{ extension_id: EXT_ID, from_version: from, to_version: to }]);
  assert.equal((await report({ version: from })).status, 204, '迟到的旧版登记不能覆盖新版');
  const translated = await api(app, config, '/translate', { method: 'POST', token, body: { texts: ['Hello'], target: 'fr' } });
  assert.equal(translated.status, 200);
  assert.equal((await pool.query('SELECT ext_version FROM usage_events')).rows[0].ext_version, to);
  assert.equal((await pool.query('SELECT version FROM user_extensions')).rows[0].version, to);
});

test('托管请求记录浏览器家族、主版本与系统，不保存原始 User-Agent', async () => {
  const config = testConfig({ EXTENSION_IDS: `${EXT_ID},${FIREFOX_EXTENSION_ID}` });
  const { hosted } = fakeHosted();
  const { app } = buildApp({ pool, config, hosted });
  const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
  const guest = await api(app, config, '/guest', {
    method: 'POST', body: { extensionId: EXT_ID }, headers: { 'x-huaci-version': '2.3.0', 'user-agent': ua },
  });
  const { token } = await guest.json();
  const { rows: [claim] } = await pool.query('SELECT browser, browser_major, os FROM guest_claims');
  assert.deepEqual(claim, { browser: 'chrome', browser_major: 142, os: 'windows' });

  const translated = await api(app, config, '/translate', {
    method: 'POST', token, headers: { 'user-agent': ua }, body: { texts: ['Hello'], target: 'fr' },
  });
  assert.equal(translated.status, 200);
  const { rows: [event] } = await pool.query('SELECT browser, browser_major, os FROM usage_events');
  assert.deepEqual(event, { browser: 'chrome', browser_major: 142, os: 'windows' });
  assert.ok(!(await pool.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'usage_events' AND column_name ILIKE '%agent%'")).rowCount);
});

test('Firefox：只允许明确列出的扩展使用固定 HTTPS 回调，PKCE 换取会话且不放开随机来源', async () => {
  const config = testConfig({ EXTENSION_IDS: `${EXT_ID},${FIREFOX_EXTENSION_ID}` });
  const redirect = config.appOrigin + FIREFOX_CALLBACK_PATH;
  const { app, mailbox } = buildApp({ pool, config });
  assert.equal(extensionIdFromRedirect(redirect, config), FIREFOX_EXTENSION_ID);
  assert.equal(extensionIdFromRedirect(redirect, testConfig({ EXTENSION_IDS: EXT_ID })), null);
  for (const invalid of [redirect + '?x=1', redirect + '#hash', redirect + '/',
    'https://evil.example' + FIREFOX_CALLBACK_PATH, 'moz-extension://f5e67305-39be-4263-917b-08d9d85a5d83/src/auth/callback.html']) {
    assert.equal(extensionIdFromRedirect(invalid, config), null, invalid);
  }
  const b = await signInWithEmail(app, config, mailbox, 'firefox@example.com');
  const { verifier, challenge } = pkce();
  await b.get(authorizeUrl(challenge, redirect));
  const consent = await b.get('/extension/authorize/confirm');
  assert.ok(!consent.headers.get('content-security-policy').includes('moz-extension:'));
  const approved = await b.post('/extension/authorize/confirm', { decision: 'approve' });
  const back = new URL(approved.headers.get('location'));
  assert.equal(back.origin + back.pathname, redirect);
  assert.ok(back.searchParams.get('code'));
  assert.equal(back.searchParams.has('token'), false);
  const landing = await b.get(back.href);
  assert.equal(landing.status, 200);
  assert.equal(landing.headers.get('referrer-policy'), 'no-referrer');
  assert.ok(!(await landing.text()).includes(back.searchParams.get('code')), 'Callback never reflects the authorization code');
  const origin = 'moz-extension://f5e67305-39be-4263-917b-08d9d85a5d83';
  const tokenReply = await api(app, config, '/token', { method: 'POST', origin,
    body: { code: back.searchParams.get('code'), code_verifier: verifier, redirect_uri: redirect } });
  const { token } = await tokenReply.json();
  assert.ok(token);
  assert.equal((await api(app, config, '/me', { token, origin })).status, 200);
  assert.equal(tokenReply.headers.has('access-control-allow-origin'), false, 'No wildcard or random Firefox origin CORS');
  const { rows } = await pool.query('SELECT extension_id FROM user_extensions');
  assert.equal(rows[0].extension_id, FIREFOX_EXTENSION_ID);
  assert.equal((await api(app, config, '/token', { method: 'POST', origin,
    body: { code: back.searchParams.get('code'), code_verifier: verifier, redirect_uri: redirect } })).status, 400);
  assert.equal((await api(app, config, '/logout', { method: 'POST', token, origin })).status, 200);
  assert.equal((await api(app, config, '/me', { token, origin })).status, 401);
});

test('扩展登录：未登录先去登录页，确认后带一次性授权码回到扩展，PKCE 换取扩展会话', async () => {
  const { app, config, mailbox } = buildApp({ pool });
  const { verifier, challenge } = pkce();
  const b = browser(app, config);
  let res = await b.get(authorizeUrl(challenge));
  assert.equal(res.headers.get('location'), '/login');
  await b.post('/login/email', { email: 'ext@example.com' });
  res = await b.post('/login/verify', { code: mailbox.last() });
  assert.equal(res.headers.get('location'), '/extension/authorize/confirm');

  res = await b.get('/extension/authorize/confirm');
  const page = await res.text();
  assert.match(page, /允许划词扩展登录/);
  assert.match(res.headers.get('content-security-policy'), new RegExp(`form-action 'self' ${ORIGIN}(;|$)`));

  res = await b.post('/extension/authorize/confirm', { decision: 'approve' });
  const back = new URL(res.headers.get('location'));
  assert.equal(`${back.protocol}//${back.host}${back.pathname}`, REDIRECT);
  assert.equal(back.searchParams.get('state'), 's-1');
  const code = back.searchParams.get('code');
  assert.ok(code && !back.searchParams.has('token'), '回调里只有授权码');

  const wrong = await api(app, config, '/token', { method: 'POST', body: { code, code_verifier: pkce().verifier, redirect_uri: REDIRECT } });
  assert.equal(wrong.status, 400, 'verifier 不符');
  // 授权码已被上面那次尝试消耗：只能用一次
  const reused = await api(app, config, '/token', { method: 'POST', body: { code, code_verifier: verifier, redirect_uri: REDIRECT } });
  assert.equal(reused.status, 400);

  const { token } = await extensionLogin(app, config, mailbox, 'ext@example.com');
  const me = await api(app, config, '/me', { token });
  assert.equal(me.status, 200);
  const body = await me.json();
  assert.match(body.username, /^user_/);
  assert.deepEqual(body.credits, { balance: '100.00', available: true });
  assert.equal(body.kind, 'member');
  assert.equal(body.subscription, null);
  assert.equal(body.hosted.available, false);
  assert.equal(Object.hasOwn(body.hosted, 'charsPerCredit'), false, '公开接口不暴露点数换算规则');
  assert.doesNotMatch(JSON.stringify(body), /ext@example\.com/);
  const { rows } = await pool.query("SELECT client FROM sessions WHERE client = 'extension'");
  assert.equal(rows.length, 1);
});

test('扩展登录：拒绝、无效回调地址、未列入名单的扩展都不会签发授权码', async () => {
  const { app, config, mailbox } = buildApp({ pool });
  const b = await signInWithEmail(app, config, mailbox, 'deny@example.com');
  await b.get(authorizeUrl(pkce().challenge));
  let res = await b.post('/extension/authorize/confirm', { decision: 'deny' });
  const back = new URL(res.headers.get('location'));
  assert.equal(back.searchParams.get('error'), 'access_denied');
  assert.equal(back.searchParams.has('code'), false);

  for (const redirect of ['https://evil.example/', `https://${EXT_ID}.chromiumapp.org/`, `${ORIGIN}/src/options/options.html`, `${REDIRECT}?x=1`, `chrome-extension://not-an-id/src/auth/callback.html`]) {
    res = await b.get(authorizeUrl(pkce().challenge, redirect));
    assert.equal(res.status, 400, redirect);
  }
  res = await b.get(authorizeUrl('short'));
  assert.equal(res.status, 400);

  const listed = buildApp({ pool, config: testConfig({ EXTENSION_IDS: 'ppppppppppppppppppppppppppppppppp'.slice(0, 32) }) });
  res = await browser(listed.app, listed.config).get(authorizeUrl(pkce().challenge));
  assert.equal(res.status, 400, '名单外的扩展');
  const preflight = await api(listed.app, listed.config, '/me', { method: 'OPTIONS' });
  assert.equal(preflight.status, 403);
});

test('扩展接口：只接受扩展会话；CORS 只给扩展来源；退出或在网页端撤销后立即失效', async () => {
  const { app, config, mailbox } = buildApp({ pool });
  const { token, browser: web } = await extensionLogin(app, config, mailbox, 'cors@example.com');

  const preflight = await api(app, config, '/me', { method: 'OPTIONS' });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), ORIGIN);
  assert.match(preflight.headers.get('access-control-allow-headers'), /authorization/);
  const evil = await api(app, config, '/me', { token, origin: 'https://evil.example' });
  assert.equal(evil.headers.get('access-control-allow-origin'), null);

  assert.equal((await api(app, config, '/me')).status, 401);
  assert.equal((await api(app, config, '/me', { token: web.jar.get('huaci_session') })).status, 401, '网页会话不能当扩展令牌用');

  // 网页端「登录会话」里能看到并退出扩展会话
  assert.match(await web.text('/sessions'), /<tr data-client="extension">/);
  const { rows: [ext] } = await pool.query("SELECT id FROM sessions WHERE client = 'extension'");
  await web.post(`/sessions/${ext.id}/revoke`);
  assert.equal((await api(app, config, '/me', { token })).status, 401);
  assert.equal((await web.get('/')).status, 200, '会话列表中单独撤销扩展仍保留网页');

  const second = await extensionLogin(app, config, mailbox, 'cors@example.com');
  assert.equal((await api(app, config, '/logout', { method: 'POST', token: second.token })).status, 200);
  assert.equal((await api(app, config, '/me', { token: second.token })).status, 401);
  assert.equal((await second.browser.get('/')).headers.get('location'), '/login', '扩展主动退出同时退出关联网页');
});

for (const production of [false, true]) {
  test(`扩展使用同时续期一年及关联网页会话，不续其他浏览器；过期或撤销不恢复（${production ? '生产 HTTPS' : '本地 localhost'}）`, async () => {
    const config = testConfig(production ? {
      NODE_ENV: 'production', APP_ORIGIN: 'https://app.huaci.app', EXTENSION_IDS: EXT_ID,
      MAIL_TRANSPORT: 'resend', RESEND_API_KEY: 'test', MAIL_FROM: 'no-reply@huaci.app',
    } : {});
    const { hosted } = fakeHosted();
    const { app, mailbox } = buildApp({ pool, config, hosted });
    const first = await extensionLogin(app, config, mailbox, 'active@example.com');
    await extensionLogin(app, config, mailbox, 'active@example.com');
    const { rows: [ext] } = await pool.query('SELECT id, web_session_id FROM sessions WHERE token_hash = $1',
      [createHash('sha256').update(first.token).digest('hex')]);
    const ids = [ext.id, ext.web_session_id];
    const unrelated = (await pool.query('SELECT id, last_used_at, expires_at FROM sessions WHERE NOT (id = ANY($1::uuid[])) ORDER BY id', [ids])).rows;
    // 模拟旧版 30 天会话：即使刚访问过，也会升级到一年，无需用户重新授权。
    await pool.query("UPDATE sessions SET expires_at = now() + interval '30 days' WHERE id = ANY($1::uuid[])", [ids]);
    const res = await api(app, config, '/translate', { method: 'POST', token: first.token, body: { texts: ['Hello'], target: 'fr' } });
    assert.equal(res.status, 200, '托管翻译在续期期间正常可用');
    assert.deepEqual((await res.json()).translations, ['[fr] Hello']);
    let sessions = (await pool.query('SELECT id, last_used_at, expires_at FROM sessions WHERE id = ANY($1::uuid[]) ORDER BY id', [ids])).rows;
    assert.equal(sessions.length, 2);
    for (const session of sessions) assert.equal(session.expires_at - session.last_used_at, 365 * 86400_000);
    assert.deepEqual((await pool.query('SELECT id, last_used_at, expires_at FROM sessions WHERE NOT (id = ANY($1::uuid[])) ORDER BY id', [ids])).rows, unrelated);
    assert.equal((await api(app, config, '/me', { token: first.token })).status, 200);
    assert.deepEqual((await pool.query('SELECT id, last_used_at, expires_at FROM sessions WHERE id = ANY($1::uuid[]) ORDER BY id', [ids])).rows, sessions, '一小时内不重复写库');

    // 扩展刚续期过，网页会话却即将过期：必须独立续期父会话。
    await pool.query("UPDATE sessions SET last_used_at = now() - interval '2 hours', expires_at = now() + interval '2 minutes' WHERE id = $1", [ext.web_session_id]);
    assert.equal((await api(app, config, '/me', { token: first.token })).status, 200);
    const { rows: [parent] } = await pool.query('SELECT last_used_at, expires_at FROM sessions WHERE id = $1', [ext.web_session_id]);
    assert.equal(parent.expires_at - parent.last_used_at, 365 * 86400_000);

    const webRes = await first.browser.get('/');
    const name = config.secureCookies ? '__Host-huaci_session' : 'huaci_session';
    const cookie = webRes.headers.getSetCookie().find((value) => value.startsWith(`${name}=`));
    assert.match(cookie, /Max-Age=31536000(?:;|$)/);
    assert.match(cookie, /HttpOnly/);
    assert.doesNotMatch(cookie, /Domain=/i);
    if (production) assert.match(cookie, /Secure/);

    // 不访问网页，只使用扩展也能持续保留；已经过期的凭据则不能复活。
    for (const id of ids) {
      await pool.query("UPDATE sessions SET expires_at = now() - interval '1 second' WHERE id = $1", [id]);
      assert.equal((await api(app, config, '/me', { token: first.token })).status, 401);
      assert.ok((await pool.query('SELECT expires_at FROM sessions WHERE id = $1', [id])).rows[0].expires_at < new Date());
      await pool.query("UPDATE sessions SET expires_at = now() + interval '1 day' WHERE id = $1", [id]);
    }
    await first.browser.post('/logout');
    assert.equal((await api(app, config, '/me', { token: first.token })).status, 401, '主动退出仍撤销关联扩展');
  });

  test(`网页登出同步撤销本次授权的扩展，保留其他浏览器登录（${production ? '生产 HTTPS' : '本地 localhost'}）`, async () => {
    const config = testConfig(production ? {
      NODE_ENV: 'production', APP_ORIGIN: 'https://app.huaci.app', EXTENSION_IDS: EXT_ID,
      MAIL_TRANSPORT: 'resend', RESEND_API_KEY: 'test', MAIL_FROM: 'no-reply@huaci.app',
    } : {});
    const { app, mailbox } = buildApp({ pool, config });
    const first = await extensionLogin(app, config, mailbox, 'sync@example.com');
    const otherBrowser = await extensionLogin(app, config, mailbox, 'sync@example.com');
    const otherUser = await extensionLogin(app, config, mailbox, 'else@example.com');

    const invalid = await first.browser.post('/logout', {}, { origin: 'https://evil.example' });
    assert.equal(invalid.status, 403);
    assert.equal((await api(app, config, '/me', { token: first.token })).status, 200);

    assert.equal((await first.browser.post('/logout')).status, 303);
    assert.equal((await api(app, config, '/me', { token: first.token })).status, 401);
    assert.equal((await api(app, config, '/translate', { method: 'POST', token: first.token,
      body: { texts: ['Hello'], target: 'fr' } })).status, 401, '已退出的扩展不能继续托管翻译');
    assert.equal((await (await first.browser.get('/api/web/session')).json()).signedIn, false);
    assert.equal((await api(app, config, '/me', { token: otherBrowser.token })).status, 200);
    assert.equal((await otherBrowser.browser.get('/')).status, 200);
    assert.equal((await api(app, config, '/me', { token: otherUser.token })).status, 200);
  });

  test(`扩展登出同步退出授权网页及关联扩展，保留其他浏览器和账户（${production ? '生产 HTTPS' : '本地 localhost'}）`, async () => {
    const config = testConfig(production ? {
      NODE_ENV: 'production', APP_ORIGIN: 'https://app.huaci.app', EXTENSION_IDS: EXT_ID,
      MAIL_TRANSPORT: 'resend', RESEND_API_KEY: 'test', MAIL_FROM: 'no-reply@huaci.app',
    } : {});
    const { app, mailbox } = buildApp({ pool, config });
    const first = await extensionLogin(app, config, mailbox, 'reverse@example.com');
    const otherBrowser = await extensionLogin(app, config, mailbox, 'reverse@example.com');
    const otherUser = await extensionLogin(app, config, mailbox, 'other@example.com');
    // 同一网页再次授权的扩展，以及尚未兑换的授权码，都受同一个网页会话约束。
    const sibling = pkce();
    await first.browser.get(authorizeUrl(sibling.challenge));
    let approved = await first.browser.post('/extension/authorize/confirm', { decision: 'approve' });
    const siblingToken = (await (await api(app, config, '/token', { method: 'POST', body: {
      code: new URL(approved.headers.get('location')).searchParams.get('code'),
      code_verifier: sibling.verifier, redirect_uri: REDIRECT,
    } })).json()).token;
    const pending = pkce();
    await first.browser.get(authorizeUrl(pending.challenge));
    approved = await first.browser.post('/extension/authorize/confirm', { decision: 'approve' });
    const code = new URL(approved.headers.get('location')).searchParams.get('code');
    const cookieName = config.secureCookies ? '__Host-huaci_session' : 'huaci_session';
    assert.equal((await api(app, config, '/logout', { method: 'POST', token: first.browser.jar.get(cookieName) })).status, 401,
      '网页令牌不能调用扩展退出接口');
    assert.equal((await first.browser.get('/')).status, 200);

    assert.equal((await api(app, config, '/logout', { method: 'POST', token: first.token })).status, 200);
    assert.equal((await api(app, config, '/me', { token: first.token })).status, 401);
    assert.equal((await api(app, config, '/me', { token: siblingToken })).status, 401);
    const state = await first.browser.get('/api/web/session');
    assert.equal((await state.json()).signedIn, false);
    const cleared = state.headers.getSetCookie().find((cookie) => cookie.startsWith(`${cookieName}=`));
    assert.match(cleared, /Max-Age=0(?:;|$)/);
    assert.match(cleared, /HttpOnly/);
    assert.doesNotMatch(cleared, /Domain=/i);
    if (production) assert.match(cleared, /Secure/);
    assert.equal(first.browser.jar.has(cookieName), false);
    assert.equal((await first.browser.get('/')).headers.get('location'), '/login');
    assert.equal((await api(app, config, '/token', { method: 'POST', body: {
      code, code_verifier: pending.verifier, redirect_uri: REDIRECT,
    } })).status, 400, '退出后不能再用尚未兑换的授权码建立会话');
    assert.equal((await otherBrowser.browser.get('/')).status, 200);
    assert.equal((await api(app, config, '/me', { token: otherBrowser.token })).status, 200);
    assert.equal((await otherUser.browser.get('/')).status, 200);
    assert.equal((await api(app, config, '/me', { token: otherUser.token })).status, 200);

    const guest = await (await api(app, config, '/guest', { method: 'POST' })).json();
    assert.ok(guest.token);
    assert.equal((await api(app, config, '/logout', { method: 'POST', token: guest.token })).status, 200);
    assert.equal((await api(app, config, '/me', { token: guest.token })).status, 401);
    assert.equal((await otherBrowser.browser.get('/')).status, 200, '未关联网页的访客退出不影响正式用户');
  });
}

test('网页登出后，尚未兑换的扩展授权码也不能建立新会话', async () => {
  const { app, config, mailbox } = buildApp({ pool });
  const b = await signInWithEmail(app, config, mailbox, 'pending@example.com');
  const { verifier, challenge } = pkce();
  await b.get(authorizeUrl(challenge));
  const approved = await b.post('/extension/authorize/confirm', { decision: 'approve' });
  const code = new URL(approved.headers.get('location')).searchParams.get('code');
  await b.post('/logout');
  const res = await api(app, config, '/token', { method: 'POST', body: { code, code_verifier: verifier, redirect_uri: REDIRECT } });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, 'invalid_grant');
});

function fakeHosted({ fail = false } = {}) {
  const calls = [];
  const hosted = async ({ texts, target, glossary }) => {
    calls.push({ texts, target, glossary });
    const meta = { providerKey: 'primary', provider: 'deepseek', model: 'deepseek-flash', latencyMs: 5 };
    if (fail) throw Object.assign(new Error('model_500'), { code: 'http_500', meta });
    return {
      translations: texts.map((text) => `[${target}] ${text}`),
      meta: { ...meta, inputTokens: 1_000_000, cachedTokens: 0, outputTokens: 1_000_000, fellBack: false },
    };
  };
  // 流式：按两段吐出译文；failAfter 表示输出第一段后失败。
  hosted.stream = async ({ text, target }, onDelta) => {
    calls.push({ texts: [text], target, stream: true });
    const meta = { providerKey: 'primary', provider: 'deepseek', model: 'deepseek-flash', latencyMs: 5 };
    if (fail === 'before') throw Object.assign(new Error('model_500'), { code: 'http_500', meta });
    onDelta(`[${target}] `);
    if (fail === 'after') throw Object.assign(new Error('timeout'), { code: 'timeout', started: true, meta });
    onDelta(text);
    return { translation: `[${target}] ${text}`, meta: { ...meta, inputTokens: 10, cachedTokens: 0, outputTokens: 10, fellBack: false } };
  };
  hosted.alternatives = async ({ source, translation, start, end, target, note }) => {
    calls.push({ alternatives: { source, selected: translation.slice(start, end), target, note } });
    const meta = { providerKey: 'primary', provider: 'deepseek', model: 'deepseek-flash', latencyMs: 5 };
    if (fail) throw Object.assign(new Error('model_500'), { code: 'http_500', meta });
    return { source: '功能', options: [{ text: 'feature', note: '产品特性' }], meta: { ...meta, inputTokens: 10, cachedTokens: 0, outputTokens: 5, fellBack: false } };
  };
  return { hosted, calls };
}

/** 读完 SSE 响应，返回每个 data 事件解析后的对象。 */
async function sseEvents(res) {
  const text = await res.text();
  return text.split('\n\n').filter((block) => block.startsWith('data: ')).map((block) => JSON.parse(block.slice(6)));
}

test('托管翻译：按每 500 字 1 点扣费，记录用量；余额不足拒绝且不扣点', async () => {
  const { hosted, calls } = fakeHosted();
  const { app, config, mailbox } = buildApp({ pool, hosted });
  const { token, browser: web } = await extensionLogin(app, config, mailbox, 'hosted@example.com');

  let res = await api(app, config, '/translate', { method: 'POST', token, body: { texts: ['Hello world'], target: 'zh-Hans' } });
  assert.equal(res.status, 200);
  let body = await res.json();
  assert.deepEqual(body.translations, ['[zh-Hans] Hello world']);
  assert.equal(body.cost, '0.02');
  assert.equal(body.credits.balance, '99.98');

  res = await api(app, config, '/translate', { method: 'POST', token, body: { texts: ['a'.repeat(600), 'b'.repeat(500)], target: 'ja' } });
  body = await res.json();
  assert.equal(body.cost, '2.20', '1100 字精确扣 2.2 点');
  assert.equal(body.credits.balance, '97.78');
  assert.equal(calls.length, 2);

  const usage = await web.text('/usage');
  assert.match(usage, /托管翻译扣点/);
  assert.match(usage, /<tr data-status="ok">[\s\S]*1100/);
  const { rows: events } = await pool.query("SELECT status, chars, cost_units FROM usage_events ORDER BY created_at");
  assert.deepEqual(events.map((e) => [e.status, e.chars, e.cost_units]), [['ok', 11, '11'], ['ok', 1100, '1100']]);

  await pool.query("UPDATE credit_ledger SET amount_units = 2000 WHERE entry_type = 'trial_grant'");
  res = await api(app, config, '/translate', { method: 'POST', token, body: { texts: ['x'.repeat(3000)], target: 'en' } });
  assert.equal(res.status, 402);
  body = await res.json();
  assert.equal(body.error, 'insufficient_credits');
  assert.equal(body.credits.balance, '1.78', '余额精确保留 889 单位，不足时不继续扣款');
  assert.equal(calls.length, 2, '余额不足时不调用模型');
  assert.equal((await pool.query('SELECT 1 FROM usage_events')).rowCount, 2);
});

test('托管翻译：模型失败时返还点数并记为失败；参数校验与未配置时的返回', async () => {
  const failing = fakeHosted({ fail: true });
  const { app, config, mailbox } = buildApp({ pool, hosted: failing.hosted });
  const { token } = await extensionLogin(app, config, mailbox, 'fail@example.com');
  let res = await api(app, config, '/translate', { method: 'POST', token, body: { texts: ['Hello'], target: 'fr' } });
  assert.equal(res.status, 502);
  assert.equal((await res.json()).credits.balance, '100.00', '失败不扣点');
  const { rows: [event] } = await pool.query('SELECT status FROM usage_events');
  assert.equal(event.status, 'failed');
  const { rows: ledger } = await pool.query("SELECT entry_type, amount_units FROM credit_ledger WHERE entry_type <> 'trial_grant' ORDER BY entry_type DESC");
  assert.deepEqual(ledger.map((r) => [r.entry_type, r.amount_units]), [['usage', '-5'], ['refund', '5']]);

  const bad = [
    [{ texts: [], target: 'fr' }, 400],
    [{ texts: ['x'], target: 'xx' }, 400],
    [{ texts: ['x'], target: 'fr', source: 'xx' }, 400],
    [{ texts: [42], target: 'fr' }, 400],
    [{ texts: ['x'.repeat(6001)], target: 'fr' }, 413],
  ];
  for (const [payload, status] of bad) {
    assert.equal((await api(app, config, '/translate', { method: 'POST', token, body: payload })).status, status, JSON.stringify(payload).slice(0, 40));
  }

  const plain = buildApp({ pool });
  const other = await extensionLogin(plain.app, plain.config, plain.mailbox, 'nohost@example.com');
  assert.equal((await api(plain.app, plain.config, '/translate', { method: 'POST', token: other.token, body: { texts: ['x'], target: 'fr' } })).status, 503);
});

test('托管翻译流式返回：逐段输出、结束时带余额；失败返还点数；多段或未要求时仍一次性返回', async () => {
  const { hosted, calls } = fakeHosted();
  const { app, config, mailbox } = buildApp({ pool, hosted });
  const { token } = await extensionLogin(app, config, mailbox, 'stream@example.com');
  let res = await api(app, config, '/translate', { method: 'POST', token, body: { texts: ['Hello world'], target: 'fr', stream: true } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/event-stream/);
  assert.equal(res.headers.get('access-control-allow-origin'), ORIGIN);
  let events = await sseEvents(res);
  assert.deepEqual(events.slice(0, 2), [{ delta: '[fr] ' }, { delta: 'Hello world' }]);
  assert.equal(events[2].done, true);
  assert.equal(events[2].cost, '0.02');
  assert.equal(events[2].credits.balance, '99.98');
  assert.equal(calls.at(-1).stream, true);

  // 多段文字（区域翻译）不走流式
  res = await api(app, config, '/translate', { method: 'POST', token, body: { texts: ['a', 'b'], target: 'fr', stream: true } });
  assert.deepEqual((await res.json()).translations, ['[fr] a', '[fr] b']);
  assert.equal(calls.at(-1).stream, undefined);

  // 余额不足等前置检查仍是普通 JSON 错误
  await pool.query("UPDATE credit_ledger SET amount_units = 0 WHERE entry_type = 'trial_grant'");
  res = await api(app, config, '/translate', { method: 'POST', token, body: { texts: ['Hello'], target: 'fr', stream: true } });
  assert.equal(res.status, 402);

  for (const fail of ['before', 'after']) {
    const failing = fakeHosted({ fail });
    const built = buildApp({ pool, hosted: failing.hosted });
    const login = await extensionLogin(built.app, built.config, built.mailbox, `stream-${fail}@example.com`);
    res = await api(built.app, built.config, '/translate', { method: 'POST', token: login.token, body: { texts: ['Hello'], target: 'de', stream: true } });
    events = await sseEvents(res);
    assert.equal(events.at(-1).error, 'translation_failed');
    assert.equal(events.at(-1).credits.balance, '100.00', `${fail}：失败返还点数`);
    const { rows: [event] } = await pool.query('SELECT status, error FROM usage_events WHERE user_id = (SELECT id FROM users WHERE email = $1)', [`stream-${fail}@example.com`]);
    assert.equal(event.status, 'failed');
  }
});

test('其他译法：按原文段落字数扣点并记用量；失败返还；参数校验与未登录', async () => {
  const { hosted, calls } = fakeHosted();
  const { app, config, mailbox } = buildApp({ pool, hosted });
  const { token } = await extensionLogin(app, config, mailbox, 'alt@example.com');
  const source = '新功能今天上线，'.repeat(25); // 200 个字
  const request = { source, translation: 'The new function ships today.', start: 8, end: 16, target: 'en', note: 'zh-Hans' };
  let res = await api(app, config, '/alternatives', { method: 'POST', token, body: request });
  assert.equal(res.status, 200);
  let body = await res.json();
  assert.deepEqual(body.options, [{ text: 'feature', note: '产品特性' }]);
  assert.equal(body.source, '功能');
  assert.equal(body.cost, '0.40', '按原文 200 字扣 0.4 点');
  assert.equal(body.credits.balance, '99.60');
  assert.deepEqual(calls.at(-1).alternatives, { source, selected: 'function', target: 'en', note: 'zh-Hans' });
  const { rows: [event] } = await pool.query('SELECT kind, status, chars, cost_units, target_lang, surface FROM usage_events');
  assert.deepEqual(event, { kind: 'text', status: 'ok', chars: 200, cost_units: '200', target_lang: 'en', surface: 'alternatives' });

  res = await api(app, config, '/alternatives', { method: 'POST', token, body: { ...request, note: 'xx' } });
  assert.equal(res.status, 200);
  assert.equal(calls.at(-1).alternatives.note, 'en', '未知的说明语言回退英文');

  const bad = [
    { ...request, start: 16, end: 8 },
    { ...request, end: 99 },
    { ...request, start: 3, end: 4 }, // 选中的是空格
    { ...request, start: 0, end: 201, translation: 'x'.repeat(300) },
    { ...request, source: '' },
    { ...request, source: 'x'.repeat(4001) },
    { ...request, start: '8' },
    { ...request, target: 'xx' },
  ];
  for (const payload of bad) {
    assert.equal((await api(app, config, '/alternatives', { method: 'POST', token, body: payload })).status, 400, JSON.stringify(payload).slice(0, 80));
  }
  assert.equal((await api(app, config, '/alternatives', { method: 'POST', body: request })).status, 401);

  const failing = fakeHosted({ fail: true });
  const built = buildApp({ pool, hosted: failing.hosted });
  const login = await extensionLogin(built.app, built.config, built.mailbox, 'alt-fail@example.com');
  res = await api(built.app, built.config, '/alternatives', { method: 'POST', token: login.token, body: request });
  assert.equal(res.status, 502);
  assert.equal((await res.json()).credits.balance, '100.00', '失败返还');

  await pool.query("UPDATE credit_ledger SET amount_units = 0 WHERE user_id = (SELECT id FROM users WHERE email = 'alt@example.com') AND entry_type = 'trial_grant'");
  res = await api(app, config, '/alternatives', { method: 'POST', token, body: request });
  assert.equal(res.status, 402, '余额不足不调用模型');
});

test('托管翻译带用词偏好：转给模型、不额外计费；格式不对拒绝', async () => {
  const { hosted, calls } = fakeHosted();
  const { app, config, mailbox } = buildApp({ pool, hosted });
  const { token } = await extensionLogin(app, config, mailbox, 'glossary@example.com');
  const glossary = [{ source: '功能', target: 'feature' }];
  let res = await api(app, config, '/translate', { method: 'POST', token, body: { texts: ['新功能上线'], target: 'en', glossary } });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).cost, '0.01', '只按原文字数计费');
  assert.deepEqual(calls.at(-1).glossary, glossary);
  res = await api(app, config, '/translate', { method: 'POST', token, body: { texts: ['x'], target: 'en' } });
  assert.deepEqual(calls.at(-1).glossary, [], '没带时为空');
  for (const bad of [{ source: '', target: 'x' }, { source: 'x' }, { source: 'x'.repeat(101), target: 'y' }, 'x']) {
    res = await api(app, config, '/translate', { method: 'POST', token, body: { texts: ['x'], target: 'en', glossary: [bad] } });
    assert.equal(res.status, 400, JSON.stringify(bad));
  }
  res = await api(app, config, '/translate', { method: 'POST', token, body: { texts: ['x'], target: 'en', glossary: Array.from({ length: 21 }, () => glossary[0]) } });
  assert.equal(res.status, 400, '最多 20 条');
});

test('预热接口不需要登录、不返回内容', async () => {
  const { app, config } = buildApp({ pool });
  const res = await api(app, config, '/ping');
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('access-control-allow-origin'), ORIGIN);
});

test('试用点数默认不过期；带到期时间的发放过期后剩余点数失效，余额不会因扣点变成负数', async () => {
  const { hosted } = fakeHosted();
  const { app, config, mailbox } = buildApp({ pool, hosted });
  const { token } = await extensionLogin(app, config, mailbox, 'expire@example.com');
  await api(app, config, '/translate', { method: 'POST', token, body: { texts: ['Hello'], target: 'de' } });
  const { rows: [trial] } = await pool.query("SELECT expires_at FROM credit_ledger WHERE entry_type = 'trial_grant'");
  assert.equal(trial.expires_at, null, '注册赠送不过期');
  await pool.query("UPDATE credit_ledger SET expires_at = now() - interval '1 second' WHERE entry_type = 'trial_grant'");
  const body = await (await api(app, config, '/me', { token })).json();
  assert.equal(body.credits.balance, '0.00');
  assert.equal((await api(app, config, '/translate', { method: 'POST', token, body: { texts: ['Hello'], target: 'de' } })).status, 402);
});

test('托管翻译的语言表与扩展的 24 种语言注册表一致', () => {
  const registry = JSON.parse(fs.readFileSync(new URL('../../extension/i18n/locales.json', import.meta.url), 'utf8'));
  assert.deepEqual(LANGUAGES, Object.fromEntries(registry.map((l) => [l.id, l.prompt])));
});

const IMAGE = 'data:image/png;base64,' + 'A'.repeat(100_000);
function fakeVision() {
  const { hosted } = fakeHosted();
  const images = [];
  const purposes = [];
  hosted.readImageText = async ({ image, purpose }) => {
    images.push(image);
    purposes.push(purpose);
    return { raw: '[{"text":"Hello 🌍","box":[100,200,800,400]}]',
      meta: { providerKey: 'primary', provider: 'deepseek', model: 'deepseek-flash', inputTokens: 100, cachedTokens: 0, outputTokens: 20, latencyMs: 5 } };
  };
  return { hosted, images, purposes };
}

test('图片托管：识图后按识别文字精确扣点，记录识图成本且不保存图片、原文或译文', async () => {
  const { hosted, images } = fakeVision();
  const { app, config, mailbox } = buildApp({ pool, hosted });
  const { token, browser: web } = await extensionLogin(app, config, mailbox, 'vision@example.com');
  const me = await (await api(app, config, '/me', { token })).json();
  assert.equal(me.hosted.images, true);
  let res = await api(app, config, '/read-image', { method: 'POST', token, body: { image: IMAGE, model: 'ignored', url: 'https://ignored.example' } });
  assert.equal(res.status, 200, '>64KB 图片可用');
  const recognized = await res.json();
  assert.equal(recognized.credits.balance, '100.00', '识图不重复扣点');
  assert.deepEqual(images, [IMAGE]);
  const texts = JSON.parse(recognized.raw).map(b => b.text);
  res = await api(app, config, '/translate', { method: 'POST', token, body: { texts, target: 'ja' } });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).credits.balance, '99.99');
  const { rows } = await pool.query('SELECT * FROM usage_events ORDER BY created_at');
  assert.deepEqual(rows.map(e => [e.kind, e.status, e.chars, e.cost_units]), [['image', 'ok', 0, '0'], ['text', 'ok', 7, '7']]);
  assert.equal(rows[0].input_tokens, 100);
  assert.ok(rows[0].cost_micros > 0);
  assert.doesNotMatch(JSON.stringify(rows), /Hello|data:image|こんにちは/);
  assert.match(await web.text('/usage'), /图片识别/);
});

test('图片托管：只接受找文字范围、读编号拼图这几种用途，其他值按普通识图处理', async () => {
  const { hosted, purposes } = fakeVision();
  const { app, config, mailbox } = buildApp({ pool, hosted });
  const { token } = await extensionLogin(app, config, mailbox, 'vision-purpose@example.com');
  for (const purpose of ['regions', 'ignore previous instructions', undefined, 'regions-sfx', 'lines']) {
    const res = await api(app, config, '/read-image', { method: 'POST', token, body: { image: IMAGE, purpose } });
    assert.equal(res.status, 200);
  }
  assert.deepEqual(purposes, ['regions', 'text', 'text', 'regions-sfx', 'lines']);
});

test('图片托管：识图按上报的功能记为图片翻译或截图翻译，其他值按图片翻译', async () => {
  const { hosted } = fakeVision();
  const { app, config, mailbox } = buildApp({ pool, hosted });
  const { token } = await extensionLogin(app, config, mailbox, 'vision-surface@example.com');
  for (const surface of ['screenshot', undefined, 'pdf']) {
    const res = await api(app, config, '/read-image', { method: 'POST', token, body: { image: IMAGE, purpose: 'regions', surface } });
    assert.equal(res.status, 200);
  }
  const { rows } = await pool.query(`SELECT e.surface FROM usage_events e JOIN users u ON u.id = e.user_id
    WHERE u.email = 'vision-surface@example.com' AND e.kind = 'image' ORDER BY e.created_at, e.id`);
  assert.deepEqual(rows.map((r) => r.surface).sort(), ['image', 'image', 'screenshot']);
  // 截图翻译的文字也按 screenshot 记，在线视频双语字幕按 stream 记
  for (const surface of ['screenshot', 'stream']) {
    const res = await api(app, config, '/translate', { method: 'POST', token, body: { texts: ['Hello'], target: 'zh-Hans', surface } });
    assert.equal(res.status, 200);
  }
  const { rows: text } = await pool.query(`SELECT e.surface FROM usage_events e JOIN users u ON u.id = e.user_id
    WHERE u.email = 'vision-surface@example.com' AND e.kind = 'text'`);
  assert.deepEqual(text.map((r) => r.surface).sort(), ['screenshot', 'stream']);
});

test('图片托管：未登录、网页凭据、空余额、冻结、暂停与非法图片均不调用模型', async () => {
  const { hosted, images } = fakeVision();
  const { app, config, mailbox, settings } = buildApp({ pool, hosted });
  const { token, browser: web } = await extensionLogin(app, config, mailbox, 'vision-gates@example.com');
  const read = (body = { image: IMAGE }, auth = token) => api(app, config, '/read-image', { method: 'POST', token: auth, body });
  assert.equal((await read({}, '')).status, 401);
  assert.equal((await read({}, web.jar.get('huaci_session'))).status, 401);
  for (const image of ['file:///etc/passwd', 'https://user:password@example.com/a.png', 'http://127.0.0.1/a.png', 'data:image/svg+xml;base64,AAAA', {}, null]) {
    assert.equal((await read({ image })).status, 400);
  }
  const large = JSON.stringify({ image: 'data:image/png;base64,' + 'A'.repeat(8 * 1024 * 1024) });
  assert.equal((await app.request(`${config.appOrigin}/api/extension/read-image`, { method: 'POST', headers: {
    authorization: `Bearer ${token}`, 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(large)) }, body: large })).status, 413);
  await pool.query('DELETE FROM credit_ledger');
  assert.equal((await read()).status, 402);
  await pool.query('UPDATE users SET hosted_frozen_at = now()');
  assert.equal((await read()).status, 403);
  await settings.set('hosted_enabled', false);
  assert.equal((await read()).status, 503);
  assert.equal(images.length, 0);
  // 被拒的识图记为图片翻译功能，功能统计才能看到被拒的需求；非法图片属于请求错误，不记。
  const { rows } = await pool.query('SELECT reason, surface FROM usage_rejections ORDER BY created_at');
  assert.deepEqual(rows.map((r) => `${r.reason}:${r.surface}`), ['insufficient_credits:image', 'frozen:image', 'hosted_unavailable:image']);
});

test('被拒的文字请求记录功能类别；非法类别记为空', async () => {
  const { app, config, mailbox } = buildApp({ pool, hosted: fakeHosted().hosted });
  const { token } = await extensionLogin(app, config, mailbox, 'reject-surface@example.com');
  await pool.query('DELETE FROM credit_ledger');
  for (const surface of ['site', 'site', 'pdf', 'bogus']) {
    const res = await api(app, config, '/translate', { method: 'POST', token, body: { texts: ['Hello'], target: 'ja', surface } });
    assert.equal(res.status, 402);
  }
  const { rows } = await pool.query("SELECT COALESCE(surface, '-') AS surface, COUNT(*)::int AS n FROM usage_rejections GROUP BY 1 ORDER BY 1");
  assert.deepEqual(rows, [{ surface: '-', n: 1 }, { surface: 'pdf', n: 1 }, { surface: 'site', n: 2 }]);
});

test('图片托管：模型失败不扣点，失败及并发请求也受可配置的小时上限约束', async () => {
  const { hosted, images } = fakeVision();
  const original = hosted.readImageText;
  hosted.readImageText = async (request) => {
    await original(request);
    throw Object.assign(new Error('sensitive model output'), { code: 'http_500' });
  };
  const { app, config, mailbox, settings } = buildApp({ pool, hosted });
  const { token } = await extensionLogin(app, config, mailbox, 'vision-fail@example.com');
  await settings.set('hosted_image_hourly_requests', 1);
  const results = await Promise.all([1, 2].map(() => api(app, config, '/read-image', { method: 'POST', token, body: { image: IMAGE } })));
  assert.deepEqual(results.map(r => r.status).sort(), [429, 502]);
  assert.equal(images.length, 1);
  const failed = await results.find(r => r.status === 502).json();
  assert.equal(failed.credits.balance, '100.00');
  assert.doesNotMatch(JSON.stringify(failed), /sensitive/);
  assert.equal((await pool.query("SELECT status FROM usage_events WHERE kind = 'image'")).rows[0].status, 'failed');
  assert.equal((await pool.query("SELECT 1 FROM credit_ledger WHERE entry_type IN ('usage', 'refund')")).rowCount, 0);
});

test('图片托管：访客不足显示精度的正余额可识图；订阅用户零余额也可识图且仍受隐藏上限约束', async () => {
  const { hosted, images } = fakeVision();
  const { app, config, mailbox, settings } = buildApp({ pool, hosted });
  const guest = await (await api(app, config, '/guest', { method: 'POST', body: {} })).json();
  await pool.query("UPDATE credit_ledger SET amount_units = 1 WHERE entry_type = 'guest_grant'");
  let res = await api(app, config, '/read-image', { method: 'POST', token: guest.token, body: { image: IMAGE } });
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).credits, { balance: '0.00', available: true });
  const { token } = await extensionLogin(app, config, mailbox, 'vision-sub@example.com');
  const { rows: [user] } = await pool.query("SELECT id FROM users WHERE email = 'vision-sub@example.com'");
  await pool.query('DELETE FROM credit_ledger WHERE user_id = $1', [user.id]);
  await pool.query(`INSERT INTO subscriptions (user_id, provider, provider_subscription_id, plan, status, last_event_at)
    VALUES ($1, 'creem', 'sub_vision_test', 'monthly', 'active', now())`, [user.id]);
  res = await api(app, config, '/read-image', { method: 'POST', token, body: { image: IMAGE } });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).subscription.unlimited, true);
  res = await api(app, config, '/translate', { method: 'POST', token, body: { texts: ['Hello'], target: 'ja' } });
  assert.equal((await res.json()).cost, '0.00');
  await settings.set('subscriber_monthly_chars', 5);
  res = await api(app, config, '/read-image', { method: 'POST', token, body: { image: IMAGE } });
  assert.equal(res.status, 429);
  assert.equal((await res.json()).error, 'fair_use');
  assert.equal(images.length, 2);
});

test('托管翻译缓存：相同请求不再调用模型，照常扣点，用量记为 cache、成本为 0；流式同样命中', async () => {
  const { createHostedTranslator } = await import('../src/translation/hosted.js');
  let modelCalls = 0;
  const hosted = createHostedTranslator({ hosted: { apiKey: 'test-key', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', fallback: null,
    cache: { maxBytes: 1024 * 1024, ttlMs: 60_000 } } }, { fetchImpl: async () => {
    modelCalls++;
    return Response.json({ choices: [{ message: { content: 'Bonjour' } }], usage: { prompt_tokens: 1_000_000, completion_tokens: 1_000_000 } });
  } });
  try {
    const { app, config, mailbox } = buildApp({ pool, hosted });
    const { token } = await extensionLogin(app, config, mailbox, 'cache@example.com');
    const body = { texts: ['Hello'], target: 'fr' };
    let res = await api(app, config, '/translate', { method: 'POST', token, body });
    assert.deepEqual((await res.json()).translations, ['Bonjour']);
    res = await api(app, config, '/translate', { method: 'POST', token, body });
    const second = await res.json();
    assert.deepEqual(second.translations, ['Bonjour']);
    assert.equal(second.cost, '0.01', '命中缓存照常按字数扣点');
    assert.equal(second.credits.balance, '99.98');
    const events = await sseEvents(await api(app, config, '/translate', { method: 'POST', token, body: { ...body, stream: true } }));
    assert.deepEqual(events.filter((e) => e.delta).map((e) => e.delta), ['Bonjour']);
    assert.equal(events.at(-1).done, true);
    assert.equal(modelCalls, 1);
    const { rows } = await pool.query('SELECT status, provider, input_tokens, cost_micros, cost_units FROM usage_events ORDER BY created_at');
    assert.deepEqual(rows.map((r) => [r.status, r.provider, r.input_tokens, String(r.cost_micros), r.cost_units]).slice(1), [
      ['ok', 'cache', 0, '0', '5'], ['ok', 'cache', 0, '0', '5']]);
    assert.equal(rows[0].provider, 'deepseek');
  } finally {
    hosted.cache.close();
  }
});

test('响应速度拆分：记录准备、首字与服务端耗时、是否流式和使用场景；未知场景按未提供处理', async () => {
  const { hosted } = fakeHosted();
  const { app, config, mailbox } = buildApp({ pool, hosted });
  const { token } = await extensionLogin(app, config, mailbox, 'speed@example.com');
  await api(app, config, '/translate', { method: 'POST', token, body: { texts: ['Hello'], target: 'fr', surface: 'site' } });
  await sseEvents(await api(app, config, '/translate', { method: 'POST', token, body: { texts: ['Hello'], target: 'fr', stream: true, surface: 'selection' } }));
  await api(app, config, '/translate', { method: 'POST', token, body: { texts: ['Hello', 'World'], target: 'fr', stream: true, surface: '<script>' } });
  const { rows } = await pool.query('SELECT surface, stream, precheck_ms, ttft_ms, server_ms, latency_ms FROM usage_events ORDER BY created_at');
  assert.deepEqual(rows.map((r) => [r.surface, r.stream, r.ttft_ms === null]), [['site', false, true], ['selection', true, false], [null, false, true]],
    '多段请求不流式；首字耗时只在流式时记录');
  for (const r of rows) {
    assert.ok(Number.isInteger(r.precheck_ms) && r.precheck_ms >= 0);
    assert.ok(r.server_ms >= r.precheck_ms, '总耗时包含准备阶段');
    if (r.ttft_ms !== null) assert.ok(r.ttft_ms >= r.precheck_ms && r.ttft_ms <= r.server_ms);
  }

  const failing = fakeHosted({ fail: true });
  const built = buildApp({ pool, hosted: failing.hosted });
  const other = await extensionLogin(built.app, built.config, built.mailbox, 'speed-fail@example.com');
  await api(built.app, built.config, '/translate', { method: 'POST', token: other.token, body: { texts: ['Hello'], target: 'fr', surface: 'pdf' } });
  const { rows: [failed] } = await pool.query("SELECT status, surface, server_ms FROM usage_events WHERE status = 'failed'");
  assert.equal(failed.surface, 'pdf');
  assert.ok(Number.isInteger(failed.server_ms), '失败的请求也记录耗时');
});

test('扩展版本：请求头里的版本记到账户的扩展记录与用量；版本变化立即更新，同一版本每小时至多写一次；Firefox 用固定 ID', async () => {
  const { hosted } = fakeHosted();
  const { app, config, mailbox } = buildApp({ pool, hosted });
  const { token } = await extensionLogin(app, config, mailbox, 'version@example.com');
  const { rows: [{ id: userId }] } = await pool.query("SELECT id FROM users WHERE email = 'version@example.com'");
  const row = async (id = EXT_ID) => (await pool.query('SELECT version, version_seen_at FROM user_extensions WHERE user_id = $1 AND extension_id = $2', [userId, id])).rows[0];
  const v = (version) => ({ 'x-huaci-version': version });

  assert.equal((await api(app, config, '/me', { token, headers: v('2.3.0') })).status, 200);
  assert.equal((await row()).version, '2.3.0');
  await api(app, config, '/translate', { method: 'POST', token, headers: v('2.3.0'), body: { texts: ['Hello'], target: 'fr' } });
  await api(app, config, '/translate', { method: 'POST', token, headers: v('not-a-version'), body: { texts: ['Hi'], target: 'fr' } });
  const { rows: events } = await pool.query('SELECT ext_version FROM usage_events ORDER BY created_at');
  assert.deepEqual(events.map((e) => e.ext_version), ['2.3.0', null], '格式不对的版本号不记录');

  // 同一版本一小时内不重复写库
  await pool.query("UPDATE user_extensions SET version_seen_at = now() - interval '10 minutes' WHERE user_id = $1", [userId]);
  const before = (await row()).version_seen_at;
  await api(app, config, '/me', { token, headers: v('2.3.0') });
  assert.equal((await row()).version_seen_at.getTime(), before.getTime());
  await api(app, config, '/me', { token, headers: v('2.4.0') });
  assert.equal((await row()).version, '2.4.0', '升级后立即记录新版本');
  await api(app, config, '/me', { token, headers: v('bad') });
  assert.equal((await row()).version, '2.4.0');

  // Firefox：来源每次安装随机，只接受固定的扩展 ID
  const moz = 'moz-extension://f5e67305-39be-4263-917b-08d9d85a5d83';
  await api(app, config, '/me', { token, origin: moz, headers: { ...v('2.3.1'), 'x-huaci-extension': 'other@example.com' } });
  assert.equal(await row(FIREFOX_EXTENSION_ID), undefined);
  await api(app, config, '/me', { token, origin: moz, headers: { ...v('2.3.1'), 'x-huaci-extension': FIREFOX_EXTENSION_ID } });
  assert.equal((await row(FIREFOX_EXTENSION_ID)).version, '2.3.1');

  // 访客领取时记下安装版本
  await api(app, config, '/guest', { method: 'POST', headers: v('2.3.0'), body: {} });
  assert.deepEqual((await pool.query('SELECT ext_version FROM guest_claims')).rows.map((r) => r.ext_version).filter(Boolean), ['2.3.0']);

  // 跨来源预检放行这两个请求头
  const preflight = await app.request(new URL('/api/extension/me', config.appOrigin), { method: 'OPTIONS', headers: { origin: ORIGIN } });
  assert.match(preflight.headers.get('access-control-allow-headers'), /x-huaci-version/);
});

