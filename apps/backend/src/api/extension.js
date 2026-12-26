/**
 * Chrome 扩展使用的接口（/api/extension/*）。由扩展的 service worker 调用：
 *   POST /guest      安装后静默领取访客试用（见 src/guest），返回访客会话令牌与欢迎页地址
 *   POST /token      授权码 + PKCE 换取扩展会话令牌；带上访客令牌时把访客合并进正式账户
 *   GET  /me         当前用户名、用户类型、点数与订阅状态、托管翻译是否可用
 *   POST /logout     撤销当前扩展及其关联的网页登录
 *   GET  /ping       预热连接，不查库、不需要登录
 *   POST /translate  托管文字翻译：订阅用户不扣点，其他用户预扣点数、失败返还；每次记录统计元数据。
 *                    可带 glossary（扩展本机保存的用词偏好，最多 20 条）：只放进提示词，不保存、不计费。
 *                    单段文字带 stream: true 时以 SSE 返回：data: {delta} … 最后 data: {done, cost, credits…} 或 data: {error…}
 *                    开启进程内缓存时，相同请求直接返回上次的译文（扣点不变，用量记为 provider 'cache'），见 translation/cache.js
 *                    可带 surface（扩展里的使用场景，见 SURFACES），用于响应速度和功能报表。
 *   POST /alternatives 其他译法（双语阅读里点译文的词）：给出可直接替换选中部分的几种说法，按原文段落字数扣点
 *   POST /usage-share 用户自愿分享的功能使用记录（自带 Key / DeepL / 本机翻译的按天计数，不含内容），见 usage/shared.js
 *   POST /read-image 托管图片识别（purpose: 'regions' 时只找值得翻译的文字范围，'regions-sfx' 时连音效字一起找，'lines' 时读扩展在本机裁好、印上编号的各行文字）；文字随后走 /translate，按实际文字扣点
 *
 * 认证用 Authorization: Bearer <扩展会话令牌>，不用 Cookie，所以不受站内表单的同源校验约束；
 * 只接受扩展会话（网页会话不能调用）。跨源请求头只发给允许的扩展来源（chrome-extension://<ID>）。
 */
import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { compareExtensionVersions, extensionIdFromOrigin, extensionIdFromRedirect, isAllowedExtension, readExtensionVersion, recordExtension, recordExtensionVersion, redeemAuthCode, requestExtensionId } from '../auth/extension.js';
import { createSession, revokeExtensionLogin, validateSession } from '../auth/sessions.js';
import { accountState, activeSubscription } from '../billing/entitlements.js';
import { creditBalance, refundCredits, reserveCredits } from '../credits/ledger.js';
import { countCharacters, creditsToUnits, displayCredits } from '../credits/units.js';
import { transaction } from '../db/index.js';
import { IMAGE_PURPOSES } from '../translation/hosted.js';
import { createGuest, ipHash, mergeGuest } from '../guest/index.js';
import { requestClient } from '../http/client.js';
import { clientAddress, createRateLimiter, limitBody, requestCountry } from '../http/security.js';
import { estimateCostMicros } from '../settings/index.js';
import { LANGUAGES } from '../translation/languages.js';
import { pruneSharedUsage, readSharedRows, recordSharedUsage } from '../usage/shared.js';

const MAX_ITEMS = 100;
/** 其他译法：原文段落与译文的长度上限，选中部分最长 200 个 UTF-16 单位。 */
const MAX_CONTEXT = 4000;
const MAX_SELECTED = 200;
const MAX_IMAGE_BODY = 8 * 1024 * 1024;
/** 扩展里的使用场景（响应速度报表按此分组）；不认识的取值按未提供处理。 */
export const SURFACES = ['selection', 'panel', 'page', 'site', 'image', 'screenshot', 'pdf', 'reader', 'subtitle', 'stream'];
/** 识图请求可报的功能：右键翻译图片（默认）或截图翻译。 */
const IMAGE_SURFACES = ['image', 'screenshot'];
const readSurface = (value) => (SURFACES.includes(value) ? value : null);

/** 用词偏好：[{ source, target }]，最多 20 条，每项 1–100 个字符。缺省为空；格式不对返回 null。 */
function readGlossary(value) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 20) return null;
  const out = [];
  for (const item of value) {
    const source = typeof item?.source === 'string' ? item.source.trim() : '';
    const target = typeof item?.target === 'string' ? item.target.trim() : '';
    if (!source || !target || source.length > 100 || target.length > 100) return null;
    out.push({ source, target });
  }
  return out;
}

/** 只把图片输入交给模型，不在 VPS 上抓取用户提供的 URL。拒绝本地文件、SVG 与非图片数据。 */
function validImage(image) {
  if (typeof image !== 'string') return false;
  if (/^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/.test(image)) {
    const data = image.slice(image.indexOf(',') + 1);
    return data.length % 4 === 0 && image.length < MAX_IMAGE_BODY;
  }
  if (image.length > 8192) return false;
  try {
    const url = new URL(image);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
      && !/^(?:localhost|127\.|0\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|\[|.*\.localhost$)/i.test(url.hostname);
  } catch { return false; }
}

export function extensionApi({ config, pool, settings, hosted = null, log = console }) {
  const app = new Hono();
  // 每个用户每分钟最多 60 次托管请求；每个来源地址每小时最多新建 10 个访客（内存计数，不落库）。
  const translateLimiter = createRateLimiter({ limit: 60, windowMs: 60_000 });
  const guestLimiter = createRateLimiter({ limit: 10, windowMs: 60 * 60_000 });
  const versionLimiter = createRateLimiter({ limit: 12, windowMs: 60_000 });
  // 扩展每天只发一次；留出重试余地。
  const shareLimiter = createRateLimiter({ limit: 6, windowMs: 60 * 60_000 });

  app.use('*', async (c, next) => {
    // 响应速度拆分（precheck_ms、ttft_ms、server_ms）都从这里开始计时。
    c.set('startedAt', performance.now());
    c.set('extVersion', readExtensionVersion(c.req.header('x-huaci-version')));
    c.set('client', requestClient(c));
    const origin = c.req.header('origin') || '';
    const id = extensionIdFromOrigin(origin);
    const allowed = id && isAllowedExtension(id, config);
    if (c.req.method === 'OPTIONS') {
      if (!allowed) return c.body(null, 403);
      return c.body(null, 204, {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET, POST',
        'Access-Control-Allow-Headers': 'authorization, content-type, x-huaci-version, x-huaci-extension',
        'Access-Control-Max-Age': '600',
        Vary: 'Origin',
      });
    }
    await next();
    c.res.headers.set('Cache-Control', 'no-store');
    c.res.headers.set('Vary', 'Origin');
    if (allowed) c.res.headers.set('Access-Control-Allow-Origin', origin);
  });
  app.use('*', (c, next) => limitBody(c.req.path === '/api/extension/read-image' ? MAX_IMAGE_BODY : 64 * 1024,
    (c) => c.json({ error: 'too_large' }, 413))(c, next));

  const readJson = async (c) => {
    try {
      return await c.req.json();
    } catch {
      return {};
    }
  };

  // 保留 Origin / Firefox 固定 ID 匹配。浏览器未发送 Origin 时才核对客户端提供的公开商店 ID。
  const matchExtension = (c, reportedId) => {
    const origin = c.req.header('origin');
    const matched = requestExtensionId(origin, reportedId, config);
    if (matched || origin) return matched;
    const id = extensionIdFromOrigin(`chrome-extension://${reportedId}`);
    return id && isAllowedExtension(id, config) ? id : null;
  };

  app.post('/guest', async (c) => {
    const address = clientAddress(c, config);
    if (!guestLimiter(address)) return c.json({ error: 'rate_limited' }, 429);
    // 扩展可以带上自己的界面语言（24 种语言 ID 之一），只用于报表。
    const body = await readJson(c);
    const uiLang = LANGUAGES[body.uiLanguage] ? body.uiLanguage : null;
    // 扩展 ID 区分来源商店（Chrome / Edge），只用于报表与管理端。
    // Firefox's supplied add-on ID is only a store reporting label, never authentication.
    const extensionId = matchExtension(c, body.extensionId);
    const result = await createGuest(pool, config, await settings.all(), address, {
      country: requestCountry(c, config), uiLang, extensionId, extVersion: c.get('extVersion'), ...c.get('client'),
    });
    return c.json({
      token: result.token,
      tokenType: 'Bearer',
      outcome: result.outcome,
      granted: displayCredits(result.grantedUnits),
      extensionRegistered: Boolean(extensionId),
      welcomeUrl: `${config.appOrigin}/welcome?link=${encodeURIComponent(result.linkCode)}`,
    });
  });

  // 本地测试专用，必须显式设置 DEV_TRIAL_RESET=1 才挂载（生产环境设置会拒绝启动）。不接受任何参数：
  // 删除本机这个网络的访客领取记录（领取次数重新计算），以及与这些访客、转成的账户关联的浏览器标记和已无主的标记；
  // 浏览器里旧的标记 Cookie 在库里找不到对应记录，欢迎页就会当成新浏览器。
  if (config.devTrialReset) {
    app.post('/dev/reset-trial', async (c) => {
      const hash = ipHash(config, clientAddress(c, config));
      const removed = await transaction(pool, async (client) => {
        const marks = await client.query(
          `DELETE FROM browser_marks WHERE user_id IS NULL OR user_id IN (
             SELECT user_id FROM guest_claims WHERE ip_hash = $1 AND user_id IS NOT NULL
             UNION SELECT merged_user_id FROM guest_claims WHERE ip_hash = $1 AND merged_user_id IS NOT NULL)`,
          [hash],
        );
        const claims = await client.query('DELETE FROM guest_claims WHERE ip_hash = $1', [hash]);
        return { claims: claims.rowCount, marks: marks.rowCount };
      });
      return c.json({ ok: true, removed });
    });
  } else {
    // 未开启时明确返回 404，不落到站内其他路由（扩展据此提示需要开启 DEV_TRIAL_RESET）。
    app.post('/dev/reset-trial', (c) => c.json({ error: 'not_found' }, 404));
  }

  app.post('/token', async (c) => {
    const body = await readJson(c);
    const grant = await redeemAuthCode(pool, { code: body.code, codeVerifier: body.code_verifier, redirectUri: body.redirect_uri });
    if (!grant) return c.json({ error: 'invalid_grant' }, 400);
    const { userId, webSessionId } = grant;
    // 扩展原来是访客：合并进刚登录的正式账户（剩余点数转入），访客会话随访客账户删除。
    const guest = typeof body.guest_token === 'string' && await validateSession(pool, config, body.guest_token);
    let transferred = 0n;
    if (guest && guest.user.kind === 'guest' && guest.session.client === 'extension') {
      transferred = await transaction(pool, (client) => mergeGuest(client, guest.user.id, userId));
    }
    const extensionId = extensionIdFromRedirect(body.redirect_uri, config);
    const extVersion = c.get('extVersion');
    const token = await createSession(pool, config, userId, 'extension', { webSessionId, extensionId, extVersion });
    if (extensionId && extVersion) await recordExtensionVersion(pool, userId, extensionId, extVersion);
    else await recordExtension(pool, userId, extensionId);
    return c.json({ token, tokenType: 'Bearer', transferred: displayCredits(transferred), extensionRegistered: Boolean(extensionId) });
  });

  /**
   * 扩展版本（X-Huaci-Version）：版本变化时立即写入 user_extensions，同一版本每小时至多再写一次（顺带更新最近使用时间）。
   * 进程内只记最近写过的值，不为每个请求多写一次库；重启后各账户首个请求补写一次。
   */
  const versionWrites = new Map();
  const noteVersion = async (c, userId) => {
    const version = c.get('extVersion');
    const extensionId = requestExtensionId(c.req.header('origin'), c.req.header('x-huaci-extension'), config);
    if (!version || !extensionId) return;
    const key = `${userId}:${extensionId}`;
    const last = versionWrites.get(key);
    if (last && last.version === version && Date.now() - last.at < 3_600_000) return;
    if (versionWrites.size >= 100_000) versionWrites.clear();
    versionWrites.set(key, { version, at: Date.now() });
    try {
      await recordExtensionVersion(pool, userId, extensionId, version);
    } catch (err) {
      versionWrites.delete(key);
      log.warn(`记录扩展版本失败：${err.message}`);
    }
  };

  /** 只接受扩展会话；令牌无效、过期或已在用户端被退出时返回 401，扩展据此回到未登录状态。 */
  const requireExtension = async (c, next) => {
    const token = (c.req.header('authorization') || '').match(/^Bearer ([\w-]{20,100})$/)?.[1];
    const auth = token && await validateSession(pool, config, token);
    if (!auth || auth.session.client !== 'extension') return c.json({ error: 'unauthorized' }, 401);
    c.set('auth', auth);
    // 兼容旧扩展。新版常规请求不再发送版本，性能报表读取这个会话自己的版本。
    if (c.req.header('x-huaci-version') !== undefined) await noteVersion(c, auth.user.id);
    else c.set('extVersion', auth.session.extVersion);
    await next();
  };

  app.post('/version', requireExtension, async (c) => {
    const { session, user } = c.get('auth');
    if (!versionLimiter(user.id)) return c.json({ error: 'rate_limited' }, 429);
    const body = await readJson(c);
    const version = readExtensionVersion(body.version);
    const supplied = body.upgrades ?? [];
    if (!version || !Array.isArray(supplied) || supplied.length > 32) return c.json({ error: 'invalid_version' }, 400);
    const upgrades = supplied.map((event) => ({
      id: event?.id, from: readExtensionVersion(event?.from), to: readExtensionVersion(event?.to),
    }));
    if (upgrades.some(({ id, from, to }) => typeof id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)
      || !from || !to || compareExtensionVersions(from, to) >= 0)) return c.json({ error: 'invalid_upgrade' }, 400);

    const browserId = matchExtension(c, body.extensionId);
    if (!session.extensionId && !browserId) return c.json({ error: 'unknown_extension' }, 400);
    const recorded = await transaction(pool, async (client) => {
      const { rows: [saved] } = await client.query(
        `SELECT extension_id, ext_version FROM sessions WHERE id = $1 AND user_id = $2
         AND revoked_at IS NULL AND expires_at > now() FOR UPDATE`, [session.id, user.id],
      );
      if (!saved) return false;
      const extensionId = saved.extension_id || browserId;
      if (browserId && browserId !== extensionId) return false;
      if (upgrades.length) {
        await client.query(
          `INSERT INTO extension_upgrades (id, user_id, extension_id, from_version, to_version)
           SELECT id, $1, $2, from_version, to_version FROM unnest($3::uuid[], $4::text[], $5::text[]) AS x(id, from_version, to_version)
           ON CONFLICT (id) DO NOTHING`,
          [user.id, extensionId, upgrades.map((x) => x.id), upgrades.map((x) => x.from), upgrades.map((x) => x.to)],
        );
      }
      if (!saved.extension_id || !saved.ext_version || compareExtensionVersions(version, saved.ext_version) > 0) {
        await client.query('UPDATE sessions SET extension_id = $2, ext_version = $3 WHERE id = $1', [session.id, extensionId, version]);
        await recordExtensionVersion(client, user.id, extensionId, version);
      }
      return true;
    });
    return recorded ? c.body(null, 204) : c.json({ error: 'extension_session_changed' }, 409);
  });

  /**
   * 自愿分享的功能使用记录（扩展设置里默认关闭）：只有自带 Key / DeepL / 本机翻译的按天计数，见 usage/shared.js。
   * 顺带每小时至多清理一次超过保留期的记录。
   */
  let prunedAt = 0;
  app.post('/usage-share', requireExtension, async (c) => {
    const { user } = c.get('auth');
    if (!shareLimiter(user.id)) return c.json({ error: 'rate_limited' }, 429);
    const rows = readSharedRows((await readJson(c)).rows);
    if (!rows) return c.json({ error: 'invalid_rows' }, 400);
    await recordSharedUsage(pool, user.id, rows, { extVersion: c.get('extVersion'), ...c.get('client') });
    if (Date.now() - prunedAt > 3_600_000) {
      prunedAt = Date.now();
      await pruneSharedUsage(pool).catch((err) => log.warn(`清理分享的功能使用记录失败：${err.message}`));
    }
    return c.body(null, 204);
  });

  const status = async (user) => {
    const { kind, credits, subscription } = await accountState(pool, user);
    return { kind, credits, subscription };
  };

  app.get('/me', requireExtension, async (c) => {
    const { user } = c.get('auth');
    const s = await settings.all();
    return c.json({
      username: user.kind === 'guest' ? '' : user.username,
      ...(await status(user)),
      hosted: {
        available: Boolean(hosted) && s.hosted_enabled && !user.hosted_frozen_at,
        maxChars: s.hosted_max_chars,
        images: Boolean(hosted?.readImageText) && s.hosted_enabled && s.hosted_image_hourly_requests > 0 && !user.hosted_frozen_at,
      },
      // 引导文案用：注册可得的点数（访客显示「注册再送 N 点」）。
      offers: { signupCredits: displayCredits(creditsToUnits(s.signup_credits)) },
    });
  });

  // 预热连接：扩展在用户选中文字或右键时先请求一次，翻译请求就能复用已建好的 TLS 连接。不查库、不需要登录。
  app.get('/ping', (c) => c.body(null, 204));

  app.post('/logout', requireExtension, async (c) => {
    const { user, session } = c.get('auth');
    await revokeExtensionLogin(pool, user.id, session.id);
    return c.json({ ok: true });
  });

  /** 从收到请求到现在的毫秒数。 */
  const since = (c) => Math.max(0, Math.round(performance.now() - c.get('startedAt')));

  /** 订阅用户本月已用字数（隐藏上限用）。 */
  const monthChars = async (userId) => (await pool.query(
    `SELECT COALESCE(SUM(chars), 0)::int AS chars FROM usage_events
     WHERE user_id = $1 AND status <> 'failed' AND created_at >= date_trunc('month', now())`,
    [userId],
  )).rows[0].chars;

  // 被拒绝的请求也记录（usage_rejections），但每个用户每种原因每分钟最多记 10 条，避免被刷写库。
  // 按功能分开计数，一个功能被拒刷满不会挤掉其他功能的记录（功能统计按天去重，每天有一条即可）。
  const rejectionLogLimiter = createRateLimiter({ limit: 10, windowMs: 60_000 });
  const logRejection = async (c, user, reason, { audience, chars = 0, cost = null, target = null, surface = null }) => {
    if (!rejectionLogLimiter(`${user.id}:${reason}:${surface || ''}`)) return;
    await pool.query(
      `INSERT INTO usage_rejections (user_id, reason, audience, chars, cost_units, target_lang, country, surface)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [user.id, reason, audience, chars, cost, target, requestCountry(c, config), surface],
    );
  };

  app.post('/read-image', requireExtension, async (c) => {
    const s = await settings.all();
    const { user } = c.get('auth');
    const subscribed = user.kind === 'member' && Boolean(await activeSubscription(pool, user.id));
    const body = await readJson(c);
    // 识图来自右键翻译图片还是截图翻译；旧版扩展不传，按图片翻译算
    const surface = IMAGE_SURFACES.includes(body.surface) ? body.surface : 'image';
    // 被拒的识图也记一条（功能为图片 / 截图翻译），功能统计才能看到点数用完后仍想用的需求。
    const reject = async (reason, code, extra = {}) => {
      await logRejection(c, user, reason, { audience: subscribed ? 'subscriber' : user.kind, surface });
      return c.json({ error: reason, ...extra }, code);
    };
    if (!hosted?.readImageText || !s.hosted_enabled || !s.hosted_image_hourly_requests) return reject('hosted_unavailable', 503);
    if (user.hosted_frozen_at) return reject('frozen', 403);
    if (!validImage(body.image)) return c.json({ error: 'invalid_image' }, 400);
    if (!subscribed && (await creditBalance(pool, user.id)) <= 0n) {
      return reject('insufficient_credits', 402, await status(user));
    }
    if (subscribed && s.subscriber_monthly_chars && (await monthChars(user.id)) >= s.subscriber_monthly_chars) {
      return reject('fair_use', 429);
    }
    if (!translateLimiter(user.id)) return reject('rate_limited', 429);
    const eventId = randomUUID();
    const accepted = await transaction(pool, async (client) => {
      // 包括 pending 与 failed；并发与连续失败不能绕过图片次数上限。
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`images:${user.id}`]);
      const { rows: [row] } = await client.query(
        "SELECT COUNT(*)::int AS requests FROM usage_events WHERE user_id = $1 AND kind = 'image' AND created_at >= now() - interval '1 hour'", [user.id]);
      if (row.requests >= s.hosted_image_hourly_requests) return false;
      await client.query(
        `INSERT INTO usage_events (id, user_id, kind, chars, cost_units, status, audience, country, ext_version, browser, browser_major, os, surface)
         VALUES ($1, $2, 'image', 0, 0, 'pending', $3, $4, $5, $6, $7, $8, $9)`,
        [eventId, user.id, subscribed ? 'subscriber' : user.kind, requestCountry(c, config), c.get('extVersion'),
          c.get('client').browser, c.get('client').browserMajor, c.get('client').os, surface]);
      return true;
    });
    if (!accepted) return reject('rate_limited', 429);
    const precheckMs = since(c);
    const record = (meta, state, error = null) => pool.query(
      `UPDATE usage_events SET status = $2, provider = $3, model = $4, input_tokens = $5, cached_tokens = $6,
       output_tokens = $7, cost_micros = $8, latency_ms = $9, error = $10, precheck_ms = $11, server_ms = $12 WHERE id = $1`,
      [eventId, state, meta?.provider ?? null, meta?.model ?? null, meta?.inputTokens ?? null, meta?.cachedTokens ?? null,
        meta?.outputTokens ?? null, meta?.inputTokens != null ? estimateCostMicros(s, meta.providerKey, meta) : null,
        meta?.latencyMs ?? null, error, precheckMs, since(c)]);
    let result;
    try {
      result = await hosted.readImageText({ image: body.image, purpose: IMAGE_PURPOSES.includes(body.purpose) ? body.purpose : 'text' });
    } catch (err) {
      // 不把模型响应或请求内容写进日志；识别没有扣点，不需要写返还流水。
      const state = await status(user);
      await record(err.meta, 'failed', /^[a-z_\d]{1,60}$/.test(err.code) ? err.code : 'image_failed');
      return c.json({ error: 'translation_failed', ...state }, 502);
    }
    const state = await status(user);
    await record(result.meta, 'ok');
    return c.json({ raw: result.raw, ...state });
  });

  /**
   * 托管文字请求（翻译、其他译法）共用的前置检查与预扣：可用性、冻结、长度、限频、订阅合理用量、余额。
   * 通过时返回 { eventId, cost, record }（record 写回用量元数据与耗时拆分）；被拒时返回 { response }，并记一条 usage_rejections。
   */
  async function startCharge(c, s, user, { chars, target, source, surface = null, stream = false }) {
    const subscribed = user.kind === 'member' && Boolean(await activeSubscription(pool, user.id));
    const audience = subscribed ? 'subscriber' : user.kind;
    /** 记录一次被拒绝的请求并返回对应的响应（不调用模型、不扣点、不保存原文）。 */
    const reject = async (reason, status, extra = {}, cost = null) => {
      await logRejection(c, user, reason, { audience, chars, cost, target, surface });
      return { response: c.json({ error: reason, ...extra }, status) };
    };

    if (!hosted || !s.hosted_enabled) return reject('hosted_unavailable', 503);
    if (user.hosted_frozen_at) return reject('frozen', 403);
    if (chars > s.hosted_max_chars) return reject('too_long', 413, { maxChars: s.hosted_max_chars });
    if (!translateLimiter(user.id)) return reject('rate_limited', 429);
    if (subscribed && s.subscriber_monthly_chars && (await monthChars(user.id)) + chars > s.subscriber_monthly_chars) {
      return reject('fair_use', 429);
    }
    const cost = subscribed ? 0n : BigInt(chars);
    const eventId = randomUUID();
    const reserved = await transaction(pool, async (client) => {
      await client.query(
        `INSERT INTO usage_events (id, user_id, kind, chars, cost_units, status, audience, country, target_lang, source_lang, surface, stream, ext_version, browser, browser_major, os)
         VALUES ($1, $2, 'text', $3, $4, 'pending', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [eventId, user.id, chars, cost, audience, requestCountry(c, config), target, source, surface, stream, c.get('extVersion'),
          c.get('client').browser, c.get('client').browserMajor, c.get('client').os],
      );
      if (await reserveCredits(client, user.id, cost, eventId)) return true;
      await client.query('DELETE FROM usage_events WHERE id = $1', [eventId]);
      return false;
    });
    if (!reserved) return reject('insufficient_credits', 402, { cost: displayCredits(cost), ...(await status(user)) }, cost);

    /** fields：status、error，以及 precheckMs、ttftMs；server_ms 取写记录这一刻（调用方先准备好响应内容再写）。 */
    const record = (meta, fields) => pool.query(
      `UPDATE usage_events SET status = $2, provider = $3, model = $4, input_tokens = $5, cached_tokens = $6,
         output_tokens = $7, cost_micros = $8, latency_ms = $9, error = $10, precheck_ms = $11, ttft_ms = $12, server_ms = $13 WHERE id = $1`,
      [eventId, fields.status, meta?.provider ?? null, meta?.model ?? null, meta?.inputTokens ?? null, meta?.cachedTokens ?? null,
        meta?.outputTokens ?? null, meta?.inputTokens != null ? estimateCostMicros(s, meta.providerKey, meta) : null,
        meta?.latencyMs ?? null, fields.error ?? null, fields.precheckMs ?? null, fields.ttftMs ?? null, since(c)],
    );
    return { eventId, cost, record };
  }

  app.post('/translate', requireExtension, async (c) => {
    const s = await settings.all();
    const { user } = c.get('auth');
    const body = await readJson(c);
    const texts = Array.isArray(body.texts) ? body.texts : [];
    if (!texts.length || texts.length > MAX_ITEMS || texts.some((t) => typeof t !== 'string')) return c.json({ error: 'invalid_texts' }, 400);
    if (!LANGUAGES[body.target] || (body.source && !LANGUAGES[body.source])) return c.json({ error: 'invalid_language' }, 400);
    const glossary = readGlossary(body.glossary);
    if (!glossary) return c.json({ error: 'invalid_glossary' }, 400);
    const chars = countCharacters(texts);
    if (!chars) return c.json({ error: 'invalid_texts' }, 400);
    const streaming = body.stream === true && texts.length === 1 && Boolean(hosted?.stream);
    const charge = await startCharge(c, s, user, {
      chars, target: body.target, source: body.source || null, surface: readSurface(body.surface), stream: streaming,
    });
    if (charge.response) return charge.response;
    const { eventId, cost, record } = charge;
    const precheckMs = since(c);

    // 单段文字可以流式返回（划词弹窗、翻译面板），边生成边显示；扣点、返还与记录和一次性返回相同。
    // 客户端中途断开时继续读完模型输出并照常结算，与一次性返回的行为一致。
    if (streaming) {
      const encoder = new TextEncoder();
      let sink, open = true;
      const send = (payload) => {
        if (!open) return;
        try { sink.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`)); } catch { open = false; }
      };
      let ttftMs = null;
      const run = async () => {
        try {
          const result = await hosted.stream({ text: texts[0], target: body.target, source: body.source || null, glossary }, (delta) => {
            if (ttftMs === null) ttftMs = since(c);
            send({ delta });
          });
          const state = await status(user);
          await record(result.meta, { status: 'ok', error: result.meta.fellBack ? 'primary_failed' : null, precheckMs, ttftMs });
          send({ done: true, cost: displayCredits(cost), ...state });
        } catch (err) {
          try {
            await refundCredits(pool, eventId);
            const state = await status(user);
            await record(err.meta, { status: 'failed', error: String(err.code || 'error').slice(0, 60), precheckMs, ttftMs });
            log.warn(`托管翻译失败：${err.code || err.message}`);
            send({ error: 'translation_failed', ...state });
          } catch (inner) {
            log.error(`托管翻译结算失败：${inner.message}`);
            send({ error: 'translation_failed' });
          }
        } finally {
          if (open) try { sink.close(); } catch { /* 已关闭 */ }
        }
      };
      const stream = new ReadableStream({
        start(controller) { sink = controller; run(); },
        cancel() { open = false; },
      });
      return new Response(stream, {
        headers: { 'content-type': 'text/event-stream; charset=utf-8', 'x-accel-buffering': 'no' },
      });
    }

    let result;
    try {
      result = await hosted({ texts, target: body.target, source: body.source || null, glossary });
    } catch (err) {
      await refundCredits(pool, eventId);
      const state = await status(user);
      await record(err.meta, { status: 'failed', error: String(err.code || 'error').slice(0, 60), precheckMs });
      log.warn(`托管翻译失败：${err.code || err.message}`);
      return c.json({ error: 'translation_failed', ...state }, 502);
    }
    const state = await status(user);
    await record(result.meta, { status: 'ok', error: result.meta.fellBack ? 'primary_failed' : null, precheckMs });
    return c.json({ translations: result.translations, cost: displayCredits(cost), ...state });
  });

  // 其他译法：模型要同时看原文段落与整段译文，按原文段落字数扣点（与重新翻译这一段相同），失败返还。
  app.post('/alternatives', requireExtension, async (c) => {
    const s = await settings.all();
    const { user } = c.get('auth');
    const body = await readJson(c);
    const { source, translation, start, end } = body;
    if (typeof source !== 'string' || typeof translation !== 'string' || !source.trim()
      || source.length > MAX_CONTEXT || translation.length > MAX_CONTEXT
      || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > translation.length
      || end - start < 1 || end - start > MAX_SELECTED || !translation.slice(start, end).trim()) {
      return c.json({ error: 'invalid_request' }, 400);
    }
    if (!LANGUAGES[body.target]) return c.json({ error: 'invalid_language' }, 400);
    const note = LANGUAGES[body.note] ? body.note : 'en';
    if (!hosted?.alternatives) return c.json({ error: 'hosted_unavailable' }, 503);
    const chars = countCharacters([source]);
    const charge = await startCharge(c, s, user, {
      chars, target: body.target, source: null, surface: 'alternatives',
    });
    if (charge.response) return charge.response;
    const { eventId, cost, record } = charge;
    const precheckMs = since(c);
    let result;
    try {
      result = await hosted.alternatives({ source, translation, start, end, target: body.target, note });
    } catch (err) {
      await refundCredits(pool, eventId);
      const state = await status(user);
      await record(err.meta, { status: 'failed', error: String(err.code || 'error').slice(0, 60), precheckMs });
      log.warn(`其他译法失败：${err.code || err.message}`);
      return c.json({ error: 'translation_failed', ...state }, 502);
    }
    const state = await status(user);
    await record(result.meta, { status: 'ok', error: result.meta.fellBack ? 'primary_failed' : null, precheckMs });
    return c.json({ source: result.source, options: result.options, cost: displayCredits(cost), ...state });
  });

  return app;
}
