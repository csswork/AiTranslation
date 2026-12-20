/**
 * Creem（Merchant of Record）收款与订阅。支付服务通过这个适配器接入，其余代码只依赖：
 *   plans → 已配置商品的方案（monthly、yearly，可选 month_pass、year_pass）
 *   createCheckout({ plan, userId, email, requestId, successUrl }) → 结账页地址
 *   customerPortal(customerId) → 客户门户地址（取消订阅、更换卡、下载发票）
 *   verifyWebhook(rawBody, signature) / handleWebhook(pool, event)
 *
 * 一次性月付 / 年付是 Creem 里的一次性付款商品（不自动续订，结账页可出现支付宝等只支持一次性付款的方式），
 * 付款由 checkout.completed 记成订单，权益按订单计算（见 entitlements.js）。
 *
 * 订阅权益只由已验签的 Webhook 写入。回调里的姓名、邮箱等资料不入库，只保存平台对象 ID、
 * 状态、金额与币种；订单另存账单国家（两位代码）用于按国家统计收入。事件按平台事件 ID 去重；同一订阅只接受不早于已处理事件的状态。
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { transaction } from '../db/index.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createCreemClient(config, { fetchImpl = (...args) => fetch(...args) } = {}) {
  if (!config.creem) return null;
  const { apiKey, webhookSecret, testMode, products } = config.creem;
  const base = testMode ? 'https://test-api.creem.io' : 'https://api.creem.io';

  async function post(path, body) {
    const response = await fetchImpl(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': apiKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(`creem_${response.status}`), { status: response.status });
    return data;
  }

  const planOf = (productId) => Object.entries(products).find(([, id]) => id === productId)?.[0] || null;

  return {
    testMode,
    plans: Object.keys(products).filter((plan) => products[plan]),
    planOf,
    async createCheckout({ plan, userId, email, requestId, successUrl }) {
      const productId = products[plan];
      if (!productId) throw new Error('unknown_plan');
      const data = await post('/v1/checkouts', {
        product_id: productId,
        request_id: requestId,
        success_url: successUrl,
        customer: email ? { email } : undefined,
        // 只放内部用户 ID，Webhook 用它找到账户。
        metadata: { userId },
      });
      if (!data.checkout_url) throw new Error('creem_no_checkout_url');
      return data.checkout_url;
    },
    async customerPortal(customerId) {
      const data = await post('/v1/customers/billing', { customer_id: customerId });
      if (!data.customer_portal_link) throw new Error('creem_no_portal_link');
      return data.customer_portal_link;
    },
    verifyWebhook(rawBody, signature) {
      if (!signature || !/^[0-9a-f]{64}$/i.test(signature)) return false;
      const expected = createHmac('sha256', webhookSecret).update(rawBody).digest();
      return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
    },
  };
}

const idOf = (value) => (typeof value === 'string' ? value : value?.id || null);
const dateOf = (value) => (value ? new Date(value) : null);
const int = (value) => (Number.isInteger(Number(value)) && value !== null && value !== '' ? Number(value) : null);

/**
 * 交易或订单实际收到的税前金额：amount_paid（含税、已扣折扣）减 tax_amount。amount 是折扣前的商品价，
 * 用了折扣码（含审核用的 100% 折扣）时不是实收金额，只在缺少前两项时退回用它。
 */
function netOf(tx) {
  const paid = int(tx?.amount_paid);
  if (paid !== null) return Math.max(0, paid - (int(tx.tax_amount) || 0));
  return int(tx?.amount);
}

async function userFromMetadata(client, metadata) {
  const id = metadata?.userId;
  if (!id || !UUID.test(id)) return null;
  const { rows: [row] } = await client.query(`SELECT id FROM users WHERE id = $1 AND kind = 'member'`, [id]);
  return row?.id || null;
}

/**
 * 写入订阅状态；比已处理事件更早的事件不覆盖新状态。
 * 账户归属不受先后限制：Creem 不保证 checkout.completed 先于 subscription.* 送达，而后者的 metadata 可能为空，
 * 所以任何事件认出用户后都补上还没有归属的订阅，以及这个订阅下还没有归属的订单。
 */
async function upsertSubscription(client, creem, sub, eventAt, fallbackUserId = null, status = null) {
  if (!sub?.id) return;
  const userId = (await userFromMetadata(client, sub.metadata)) || fallbackUserId;
  const productId = idOf(sub.product);
  await client.query(
    `INSERT INTO subscriptions (user_id, provider, provider_subscription_id, provider_customer_id, product_id, plan,
                                status, current_period_end, canceled_at, last_event_at)
     VALUES ($1, 'creem', $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (provider, provider_subscription_id) DO UPDATE SET
       user_id = COALESCE(subscriptions.user_id, EXCLUDED.user_id),
       provider_customer_id = COALESCE(EXCLUDED.provider_customer_id, subscriptions.provider_customer_id),
       product_id = COALESCE(EXCLUDED.product_id, subscriptions.product_id),
       plan = COALESCE(EXCLUDED.plan, subscriptions.plan),
       status = EXCLUDED.status,
       current_period_end = COALESCE(EXCLUDED.current_period_end, subscriptions.current_period_end),
       canceled_at = EXCLUDED.canceled_at,
       last_event_at = EXCLUDED.last_event_at,
       updated_at = now()
     WHERE subscriptions.last_event_at <= EXCLUDED.last_event_at`,
    [userId, sub.id, idOf(sub.customer), productId, creem.planOf(productId), status || sub.status || 'active',
      dateOf(sub.current_period_end_date), dateOf(sub.canceled_at), eventAt],
  );
  if (userId) {
    await client.query(
      `UPDATE subscriptions SET user_id = $2, updated_at = now() WHERE provider = 'creem' AND provider_subscription_id = $1 AND user_id IS NULL`,
      [sub.id, userId],
    );
    await client.query(
      `UPDATE orders SET user_id = $2 WHERE provider = 'creem' AND provider_subscription_id = $1 AND user_id IS NULL`,
      [sub.id, userId],
    );
  }
}

/** 记录一笔付款（金额按税前，最小货币单位）。同一交易只记一次。 */
const countryOf = (value) => (/^[A-Z]{2}$/.test(String(value || '').toUpperCase()) ? String(value).toUpperCase() : null);

async function recordPayment(client, creem, { orderId, subscriptionId, productId, amount, currency, userId, createdAt, country = null }) {
  if (!orderId || !Number.isInteger(amount)) return;
  await client.query(
    `INSERT INTO orders (user_id, provider, provider_order_id, provider_subscription_id, product_id, plan, amount, currency, status, created_at, country)
     VALUES ($1, 'creem', $2, $3, $4, $5, $6, $7, 'paid', $8, $9)
     ON CONFLICT (provider, provider_order_id) DO NOTHING`,
    [userId, orderId, subscriptionId, productId, creem.planOf(productId), amount, String(currency || '').toUpperCase(), createdAt, countryOf(country)],
  );
}

const subscriptionUser = async (client, subscriptionId) => (subscriptionId
  ? (await client.query(`SELECT user_id FROM subscriptions WHERE provider = 'creem' AND provider_subscription_id = $1`, [subscriptionId])).rows[0]?.user_id || null
  : null);

/**
 * 处理一个已验签的事件。返回 'processed' | 'duplicate' | 'ignored'。处理失败时抛错，
 * 事件记录保留错误码，Creem 会重试，重试时重新处理（未完成的事件不算重复）。
 */
export async function handleCreemEvent(pool, creem, event) {
  const eventId = String(event?.id || '');
  const type = String(event?.eventType || '');
  const obj = event?.object || {};
  if (!eventId || !type) return 'ignored';
  const eventAt = new Date(Number(event.created_at) || Date.now());

  const { rows: [existing] } = await pool.query(
    `INSERT INTO payment_events (provider, event_id, event_type, object_id) VALUES ('creem', $1, $2, $3)
     ON CONFLICT (provider, event_id) DO UPDATE SET received_at = now()
     RETURNING processed_at`,
    [eventId, type, idOf(obj)],
  );
  if (existing.processed_at) return 'duplicate';

  try {
    await transaction(pool, async (client) => {
      if (type === 'checkout.completed') {
        const userId = await userFromMetadata(client, obj.metadata);
        // 订阅的首次付款也会收到 subscription.paid，收入只按 subscription.paid 计，避免重复；一次性订单在这里记。
        // 和订阅付款一样按交易 ID（tran_…）记：refund.created、dispute.created 只带交易 ID，否则退款对不上订单，
        // 一次性方案也就不会因退款失效。没有交易 ID 时退回订单 ID。
        if (obj.order && obj.order.type !== 'recurring') {
          await recordPayment(client, creem, {
            orderId: idOf(obj.order.transaction) || obj.order.id, productId: idOf(obj.order.product), amount: netOf(obj.order),
            currency: obj.order.currency, userId, createdAt: dateOf(obj.order.created_at) || eventAt, country: obj.customer?.country,
          });
        }
        if (obj.subscription) await upsertSubscription(client, creem, { ...obj.subscription, metadata: obj.subscription.metadata || obj.metadata }, eventAt, userId);
      } else if (type.startsWith('subscription.')) {
        // subscription.expired 不改对象里的 status（仍是到期前的值），这里显式记为 expired。
        await upsertSubscription(client, creem, obj, eventAt, await subscriptionUser(client, obj.id), type === 'subscription.expired' ? 'expired' : null);
        if (type === 'subscription.paid' && obj.last_transaction_id) {
          const product = typeof obj.product === 'object' ? obj.product : {};
          // 金额按这次交易的实收税前金额；没有交易详情时退回商品价。
          const tx = typeof obj.last_transaction === 'object' && obj.last_transaction ? obj.last_transaction : null;
          const txAmount = tx ? netOf(tx) : null;
          await recordPayment(client, creem, {
            orderId: obj.last_transaction_id, subscriptionId: obj.id, productId: idOf(obj.product),
            amount: txAmount ?? int(product.price), currency: (txAmount !== null && tx.currency) || product.currency,
            userId: (await userFromMetadata(client, obj.metadata)) || await subscriptionUser(client, obj.id),
            createdAt: dateOf(obj.last_transaction_date) || eventAt, country: obj.customer?.country,
          });
        }
      } else if (type === 'refund.created') {
        const tx = obj.transaction || {};
        // 退款金额含税，按交易的税前实收比例折算，和订单金额口径一致。
        const paid = int(tx.amount_paid) || 0;
        const net = netOf(tx) ?? 0;
        const refunded = paid ? Math.round((Number(tx.refunded_amount ?? obj.refund_amount) || 0) * net / paid) : 0;
        const subscriptionId = idOf(tx.subscription) || idOf(obj.subscription);
        await recordPayment(client, creem, {
          orderId: tx.id, subscriptionId, productId: idOf(obj.subscription?.product) || idOf(obj.order?.product),
          amount: net, currency: tx.currency, userId: await subscriptionUser(client, subscriptionId), createdAt: dateOf(tx.created_at) || eventAt,
          country: tx.tax_country || obj.customer?.country,
        });
        await client.query(
          `UPDATE orders SET refunded_amount = LEAST(amount, $2),
             status = CASE WHEN $2 >= amount THEN 'refunded' ELSE 'partially_refunded' END
           WHERE provider = 'creem' AND provider_order_id = $1`,
          [tx.id, refunded],
        );
        if (obj.subscription && typeof obj.subscription === 'object') await upsertSubscription(client, creem, obj.subscription, eventAt);
      } else if (type === 'dispute.created') {
        const tx = obj.transaction || {};
        if (tx.id) await client.query(`UPDATE orders SET status = 'disputed' WHERE provider = 'creem' AND provider_order_id = $1`, [tx.id]);
      }
      await client.query(`UPDATE payment_events SET processed_at = now(), error = NULL WHERE provider = 'creem' AND event_id = $1`, [eventId]);
    });
  } catch (err) {
    await pool.query(`UPDATE payment_events SET error = $2 WHERE provider = 'creem' AND event_id = $1`, [eventId, String(err.code || err.message).slice(0, 200)]);
    throw err;
  }
  return 'processed';
}
