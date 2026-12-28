/** 点数收入与支出分别读取，图表直接聚合全部记录，不受明细条数限制。 */
import { usagePeriod } from './period.js';

export const INCOME_TYPES = ['trial_grant', 'guest_grant', 'transfer', 'adjust', 'refund'];
export const ACTIVITY_FIELDS = ['spent_units', 'usage_units', 'void_units', 'requests', 'ok', 'failed', 'pending', 'chars'];

/**
 * 每日点数支出与翻译请求（from 含、to 不含），labels 里没有记录的日期补 0。数值都是 BigInt。
 * userId 必须明确传入；只有管理端可传 null 读取全部用户。timeZone 决定按哪个时区切分自然日。
 */
export async function activityDays(db, userId, { from, to, labels, timeZone = 'UTC' }) {
  if (userId === undefined || userId === '') throw new Error('missing_activity_user');
  const scope = [userId, from, to, timeZone];
  const where = '($1::uuid IS NULL OR user_id = $1) AND created_at >= $2 AND created_at < $3';
  const [ledger, requests] = await Promise.all([
    db.query(
      `SELECT to_char(created_at AT TIME ZONE $4, 'YYYY-MM-DD') AS day,
              SUM(-amount_units)::text AS spent_units,
              COALESCE(SUM(-amount_units) FILTER (WHERE entry_type = 'usage'), 0)::text AS usage_units,
              COALESCE(SUM(-amount_units) FILTER (WHERE entry_type <> 'usage'), 0)::text AS void_units
       FROM credit_ledger WHERE amount_units < 0 AND ${where} GROUP BY 1`, scope),
    db.query(
      `SELECT to_char(created_at AT TIME ZONE $4, 'YYYY-MM-DD') AS day,
              COUNT(*)::text AS requests,
              COUNT(*) FILTER (WHERE status = 'ok')::text AS ok,
              COUNT(*) FILTER (WHERE status = 'failed')::text AS failed,
              COUNT(*) FILTER (WHERE status = 'pending')::text AS pending,
              COALESCE(SUM(chars), 0)::text AS chars
       FROM usage_events WHERE ${where} GROUP BY 1`, scope),
  ]);
  const byDay = new Map();
  for (const row of [...ledger.rows, ...requests.rows]) byDay.set(row.day, { ...byDay.get(row.day), ...row });
  const days = labels.map((day) => ({ day, ...Object.fromEntries(ACTIVITY_FIELDS.map((field) => [field, BigInt(byDay.get(day)?.[field] || 0)])) }));
  const totals = Object.fromEntries(ACTIVITY_FIELDS.map((field) => [field, days.reduce((sum, day) => sum + day[field], 0n)]));
  return { days, totals };
}

/** 用户端「用量与点数」：本人的收支明细与每日图表，按 UTC 日切分。 */
export async function creditActivity(db, userId, { period = 'month', now = new Date(), limit = 100 } = {}) {
  if (!userId) throw new Error('missing_activity_user');
  const range = usagePeriod(period, now);
  limit = Number.isInteger(limit) ? Math.min(300, Math.max(1, limit)) : 100;
  const labels = [];
  for (const date = new Date(range.from); date <= range.today; date.setUTCDate(date.getUTCDate() + 1)) labels.push(date.toISOString().slice(0, 10));
  const scope = [userId, range.from, now, limit];
  const [income, expenses, events, daily] = await Promise.all([
    db.query(
      `SELECT user_id, entry_type, amount_units, expires_at, reason, created_at FROM credit_ledger
       WHERE user_id = $1 AND amount_units > 0 ORDER BY created_at DESC, id DESC LIMIT $2`, [userId, limit]),
    db.query(
      `SELECT user_id, entry_type, amount_units, reason, created_at FROM credit_ledger
       WHERE user_id = $1 AND amount_units < 0 AND created_at >= $2 AND created_at <= $3
       ORDER BY created_at DESC, id DESC LIMIT $4`, scope),
    db.query(
      `SELECT kind, audience, chars, cost_units, target_lang, status, created_at FROM usage_events
       WHERE user_id = $1 AND created_at >= $2 AND created_at <= $3
       ORDER BY created_at DESC, id DESC LIMIT $4`, scope),
    // 上界不含，加 1 毫秒让恰好在 now 的记录与明细一致。
    activityDays(db, userId, { from: range.from, to: new Date(now.getTime() + 1), labels }),
  ]);
  return { ...range, limit, income: income.rows, expenses: expenses.rows, events: events.rows, ...daily };
}
