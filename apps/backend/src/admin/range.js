/**
 * 管理端共用的时间范围：预设、自定义起止日期与全部时间，按 REPORT_TIMEZONE 的自然日切分。
 *
 * 报表和记录列表都用这里算出的边界，同一页的汇总、图表与表格因此对得上：
 * - from（含）到 to（不含）是查询用的时刻；fromDay / toDay 是显示用的首尾日期（都含）。
 * - 没有开始日期时（「全部」，或自定义里只填了结束日期），from 为 1970 年，图表从最早有数据的那天画起。
 * - 图表按天、周或月分组（unit），范围再长也不会画出几百根柱子。
 * - previous 是紧挨着的上一个等长周期；没有开始日期时无从对比，为 null。
 */
import { dayLabels } from './finance.js';

export const RANGE_PRESETS = {
  today: '今天', '7d': '7 天', '30d': '30 天', '90d': '90 天', month: '本月', last_month: '上月', all: '全部',
};
export const DEFAULT_RANGE = { key: '30d' };

const DAY_MS = 86_400_000;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const dayMs = (day) => Date.parse(`${day}T00:00:00Z`);
const addDays = (day, n) => isoDay(dayMs(day) + n * DAY_MS);
const daysBetween = (from, to) => Array.from({ length: (dayMs(to) - dayMs(from)) / DAY_MS + 1 }, (_, i) => addDays(from, i));
const validDay = (value) => {
  const day = String(value ?? '');
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(dayMs(day)) && isoDay(dayMs(day)) === day ? day : '';
};

/** 从查询参数读取所选范围；没有指定或无效时返回 null。起止填反时对调。 */
export function readRange(query) {
  if (Object.hasOwn(RANGE_PRESETS, String(query.range ?? ''))) return { key: query.range };
  const from = validDay(query.from);
  const to = validDay(query.to);
  if (!from && !to) return null;
  return from && to && from > to ? { key: 'custom', from: to, to: from } : { key: 'custom', from, to };
}

/** 存进 Cookie 的写法与查询参数相同，换页面后沿用上次选的范围。 */
export const rangeToken = ({ key, from, to }) => new URLSearchParams(key === 'custom' ? { from, to } : { range: key }).toString();
export const parseRangeToken = (token) => readRange(Object.fromEntries(new URLSearchParams(token || '')));

/** 最早有业务数据的日期（报表时区）；空库为 null。 */
async function firstDataDay(db, timeZone) {
  const { rows: [row] } = await db.query(
    `SELECT to_char(LEAST(
       (SELECT MIN(created_at) FROM guest_claims) AT TIME ZONE $1, (SELECT MIN(created_at) FROM users) AT TIME ZONE $1,
       (SELECT MIN(created_at) FROM usage_events) AT TIME ZONE $1, (SELECT MIN(created_at) FROM orders) AT TIME ZONE $1,
       (SELECT MIN(start_date) FROM expenses WHERE deleted_at IS NULL)::timestamp), 'YYYY-MM-DD') AS day`, [timeZone]);
  return row.day;
}

const unitFor = (days) => (days <= 92 ? 'day' : days <= 730 ? 'week' : 'month');
/** 某一天所在分组的起始日期，与 PostgreSQL 的 date_trunc 一致（周从周一开始）。 */
function bucketStart(day, unit) {
  if (unit === 'day') return day;
  if (unit === 'month') return `${day.slice(0, 8)}01`;
  return addDays(day, -((new Date(dayMs(day)).getUTCDay() + 6) % 7));
}

/** 把所选范围换算成查询边界、日期列表与图表分组。 */
export async function resolveRange(db, picked, { timeZone, now = new Date() }) {
  const today = dayLabels(1, timeZone, 0, now)[0];
  const month = `${today.slice(0, 8)}01`;
  const open = picked.key === 'all' || (picked.key === 'custom' && !picked.from);
  let fromDay = null;
  let toDay = today;
  if (picked.key === 'today') fromDay = today;
  else if (picked.key === 'month') fromDay = month;
  else if (picked.key === 'last_month') {
    toDay = addDays(month, -1);
    fromDay = `${toDay.slice(0, 8)}01`;
  } else if (picked.key === 'custom') {
    if (picked.to && picked.to < today) toDay = picked.to;
    if (picked.from) fromDay = picked.from < toDay ? picked.from : toDay;
  } else if (!open) fromDay = addDays(today, 1 - Number.parseInt(picked.key, 10));

  // 图表不画没有任何数据的早期日期；自定义的开始日期更早时，也从最早的数据画起。
  if (open || picked.key === 'custom') {
    const first = await firstDataDay(db, timeZone);
    if (!fromDay || (first && fromDay < first)) fromDay = first && first < toDay ? first : toDay;
  }

  const labels = daysBetween(fromDay, toDay);
  const previousLabels = open ? [] : daysBetween(addDays(fromDay, -labels.length), addDays(fromDay, -1));
  // 边界由 PostgreSQL 按时区换算，含夏令时。
  const { rows: [bounds] } = await db.query(
    `SELECT $1::date::timestamp AT TIME ZONE $4 AS start, $2::date::timestamp AT TIME ZONE $4 AS finish, $3::date::timestamp AT TIME ZONE $4 AS previous`,
    [fromDay, addDays(toDay, 1), previousLabels[0] || fromDay, timeZone],
  );
  const unit = unitFor(labels.length);
  const buckets = [];
  for (const day of labels) {
    const key = bucketStart(day, unit);
    if (buckets.at(-1)?.key === key) buckets.at(-1).to = day;
    else buckets.push({ key, from: day, to: day });
  }
  return {
    key: picked.key, timeZone, today, fromDay, toDay, labels, unit, buckets,
    from: open ? new Date(0) : bounds.start,
    to: bounds.finish,
    previous: open ? null : { from: bounds.previous, to: bounds.start, labels: previousLabels },
  };
}

/** 把每日数据（{ day, … }）按图表分组相加；字段值可以是 Number 或 BigInt。 */
export function sumBuckets(rows, range, fields) {
  const zero = Object.fromEntries(fields.map((field) => [field, typeof rows[0]?.[field] === 'bigint' ? 0n : 0]));
  const byKey = new Map(range.buckets.map(({ key }) => [key, { key, ...zero }]));
  for (const row of rows) {
    const bucket = byKey.get(bucketStart(row.day, range.unit));
    if (bucket) for (const field of fields) bucket[field] += row[field];
  }
  return [...byKey.values()];
}
