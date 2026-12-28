/**
 * 用户端用量与点数页面的时间范围，按 UTC 自然日。管理端按 REPORT_TIMEZONE，见 src/admin/range.js。
 */
export function usagePeriod(period = 'month', now = new Date()) {
  period = ['month', '7d', '30d'].includes(period) ? period : 'month';
  const today = new Date(`${now.toISOString().slice(0, 10)}T00:00:00Z`);
  const from = new Date(today);
  if (period === 'month') from.setUTCDate(1);
  else from.setUTCDate(from.getUTCDate() - (period === '7d' ? 6 : 29));
  return { period, today, from, to: now };
}
