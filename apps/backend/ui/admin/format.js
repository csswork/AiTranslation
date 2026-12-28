/** 管理端共用的格式化函数与名称表。只有中文。 */
import { html } from 'hono/html';
import { EXTENSION_STORES, extensionStore } from '../../src/auth/extension.js';
import { FEATURE_LABELS, UNCLASSIFIED_FEATURE, UNCLASSIFIED_LABEL } from '../../src/usage/features.js';

// 管理端所有时间按 REPORT_TIMEZONE 显示，与运营报表的日期切分一致（adminRoutes 启动时设置）。
let timeZone = 'Asia/Shanghai';
export const setTimeZone = (zone) => { timeZone = zone; };
export const currentTimeZone = () => timeZone;

export const dt = (value) => (value ? new Date(value).toLocaleString('zh-CN', { hour12: false, timeZone }) : '—');
export const d = (value) => (value ? new Date(value).toLocaleDateString('zh-CN', { timeZone }) : '—');
/** 报表时区里的日期（YYYY-MM-DD）与时刻（HH:MM）。 */
const dayKey = (value) => new Date(value).toLocaleDateString('en-CA', { timeZone });
export const clock = (value) => new Date(value).toLocaleTimeString('zh-CN', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const isYesterday = (day, now) => day === dayKey(now - 86_400_000);
/** 相对时间：刚刚、N 分钟前、N 小时前、昨天 21:40、12月3日。 */
export function ago(value, now = Date.now()) {
  const minutes = Math.max(0, Math.floor((now - new Date(value).getTime()) / 60_000));
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  if (dayKey(value) === dayKey(now)) return `${Math.floor(minutes / 60)} 小时前`;
  if (isYesterday(dayKey(value), now)) return `昨天 ${clock(value)}`;
  return new Date(value).toLocaleDateString('zh-CN', { timeZone, month: 'long', day: 'numeric' });
}
/** 日期分组标题：今天、昨天、12月20日 周日。day 是报表时区的 YYYY-MM-DD。 */
export function dayLabel(day, now = Date.now()) {
  if (day === dayKey(now)) return '今天';
  if (isYesterday(day, now)) return '昨天';
  const text = (options) => new Date(`${day}T00:00:00Z`).toLocaleDateString('zh-CN', { timeZone: 'UTC', ...options });
  return `${text({ month: 'long', day: 'numeric' })} ${text({ weekday: 'short' })}`;
}
/** 时长：40 秒、3 分钟、5 小时、2 天。 */
export function duration(seconds) {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} 秒`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} 分钟`;
  if (seconds < 86_400) return `${Math.round(seconds / 3600)} 小时`;
  return `${Math.round(seconds / 86_400)} 天`;
}
export const num = (value) => Number(value || 0).toLocaleString('zh-CN');
export const minor = (amount, currency) => new Intl.NumberFormat('zh-CN', { style: 'currency', currency: currency || 'USD' }).format(Number(amount || 0) / 100);
export const cents = (value) => minor(Math.round(value), 'USD');
export const usd = (micros) => {
  const n = Number(micros || 0);
  if (n > 0 && n < 50) return '<$0.0001';
  // 单次请求的成本很小，不足 1 美分时多显示两位。
  return `$${(n / 1_000_000).toFixed(n > 0 && n < 10_000 ? 4 : 2)}`;
};
export const pct = (part, whole) => (whole ? `${((part / whole) * 100).toFixed(1)}%` : '—');
export const shortId = (id) => (id ? String(id).slice(0, 8) : '');
/** 没有值或为 0 时显示「—」，让表格里真正有数的格子更显眼。 */
export const dash = (value, format = num) => (Number(value) ? format(value) : '—');

export const PLAN_NAMES = { monthly: '月付', yearly: '年付', month_pass: '一次性月付', year_pass: '一次性年付' };
export const PLAN_TONES = { monthly: 'c1', yearly: 'c2', month_pass: 'c3', year_pass: 'c4' };
export const KIND = { guest: '访客', member: '注册', subscriber: '订阅' };
export const AUDIENCE = { guest: ['访客', 'c3'], member: ['注册用户', 'c1'], subscriber: ['订阅用户', 'c2'] };
export const ENTRY = { trial_grant: '注册赠送', guest_grant: '访客赠送', transfer: '访客转入', adjust: '管理员补发', usage: '托管扣点', refund: '失败返还', void: '作废' };
export const OUTCOME = { granted: '已发放', ip_limited: '同网络超限', daily_cap: '当日总量已满', reinstall: '重装接回', claimed_member: '浏览器已注册' };
export const PROVIDER_NAMES = { deepseek: 'DeepSeek 官方', fireworks: 'Fireworks', cache: '缓存命中' };
export const REJECTIONS = {
  insufficient_credits: '点数不足',
  frozen: '托管服务已冻结',
  too_long: '超过单次字数上限',
  rate_limited: '请求过频',
  fair_use: '超过订阅月度上限',
  hosted_unavailable: '托管服务停用',
};

export const featureLabel = (key) => (key === UNCLASSIFIED_FEATURE ? UNCLASSIFIED_LABEL : FEATURE_LABELS[key] || key);

/** 托管请求的错误码（usage_events.error）对应的说明；没有收录的码原样显示。 */
const ERRORS = {
  primary_failed: '主力模型失败，已由备用模型完成',
  timeout: '模型响应超时',
  network: '连不上模型服务',
  empty: '模型返回了空内容',
  stream_error: '流式输出中途报错',
  batch_parse: '批量翻译：模型回复不是 JSON 数组，无法解析',
  batch_shape: '批量翻译：模型返回的条数与原文段数不一致',
  alternatives_parse: '其他译法：模型回复不是合法 JSON，无法解析',
  alternatives_shape: '其他译法：模型回复缺少候选列表',
  image_parse: '图片识别：模型回复无法解析',
  image_shape: '图片识别：模型回复格式不对',
  image_failed: '图片识别失败',
  interrupted: '请求中途服务重启或中断',
  error: '未知错误',
};
export const errorLabel = (code) => {
  if (!code) return '';
  if (ERRORS[code]) return ERRORS[code];
  const http = /^http_(\d{3})$/.exec(code);
  if (http) return `模型服务返回 HTTP ${http[1]}${http[1] === '429' ? '（限流）' : http[1].startsWith('5') ? '（服务端错误）' : ''}`;
  return code;
};

// 扩展来源：按正式扩展 ID 区分商店；迁移 012 之前的记录没有来源。
export const STORES = [...Object.values(EXTENSION_STORES), '其他', '未记录'];
export const STORE_TONES = { Chrome: 'c1', Edge: 'c4', Firefox: 'c3', 其他: 'c2', 未记录: 'c6' };
export const browserLabel = (id) => extensionStore(id) || '未记录';
export const browsersOf = (ids) => (ids?.length ? [...new Set(ids.map(browserLabel))].join(' · ') : '—');

export const BROWSER_NAMES = { chrome: 'Chrome', edge: 'Edge', firefox: 'Firefox', other: '其他' };
export const OS_NAMES = { windows: 'Windows', macos: 'macOS', linux: 'Linux', chromeos: 'ChromeOS', other: '其他' };

const regionNames = new Intl.DisplayNames(['zh-CN'], { type: 'region' });
const languageNames = new Intl.DisplayNames(['zh-CN'], { type: 'language' });
// 不用旗帜表情：不同系统的显示不一致，有的地区没有对应字形。
export const regionName = (code) => regionNames.of(code) || code;
export const country = (code) => (code ? `${regionName(code)} · ${code}` : '—');
export const language = (code) => {
  if (!code) return '—';
  if (code === 'auto') return '自动检测';
  try { return languageNames.of(code); } catch { return code; }
};

export const userLink = (id, name) => (id ? html`<a href="/users/${id}">${name || shortId(id)}</a>` : '—');
