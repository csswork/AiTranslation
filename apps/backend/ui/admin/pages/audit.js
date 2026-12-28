/** 操作审计（A9）：操作、对象和详情都写成能直接读的文字，不显示内部代码、ID 或 JSON（原代码放在悬停提示里）。 */
import { html } from 'hono/html';
import { EXPENSE_CATEGORIES, RECURRING } from '../../../src/admin/finance.js';
import { STATUSES as RADAR_STATUSES } from '../../../src/radar/inbox.js';
import { SETTINGS } from '../../../src/settings/index.js';
import { filterBar, listTable, pageHead } from '../components.js';
import { cents, dt, KIND, num, shortId } from '../format.js';
import { layout } from '../layout.js';

const ACTIONS = {
  'admin.login': '登录管理端', 'admin.totp_enabled': '绑定二步验证', 'admin.grant': '设为管理员', 'admin.revoke': '撤销管理员', 'admin.reset_2fa': '清除二步验证',
  'credits.adjust': '补发点数', 'user.freeze_hosted': '冻结托管服务', 'user.unfreeze_hosted': '恢复托管服务', 'user.revoke_sessions': '撤销全部会话', 'user.delete': '删除用户',
  'expense.create': '录入支出', 'expense.delete': '删除支出', 'settings.update': '修改规则配置',
  'radar.replied': '推广机会标记已回复', 'radar.ignored': '忽略推广机会', 'radar.new': '推广机会移回待处理',
  'review.create': '创建审核账号', 'review.rotate': '更换审核账号凭据', 'review.revoke': '撤销审核账号',
};
const actionLabel = (action) => ACTIONS[action] || action;
const REMOVED = { identities: '登录方式', sessions: '会话', ledger: '点数流水', usage: '托管请求', rejections: '被拒请求' };
const KEPT = { subscriptions: '订阅', orders: '订单', guestClaims: '领取记录', browserMarks: '浏览器标记' };
const slash = (day) => String(day).replaceAll('-', '/');

/** 有数量的项目：「会话 2、点数流水 3」。 */
const counts = (values, labels) => Object.entries(values || {}).filter(([, n]) => n).map(([key, n]) => `${labels[key] || key} ${num(n)}`).join('、') || '无';

/** 配置项的值：开关、选项写中文，空值写「未填」。 */
function settingValue(def, value) {
  if (value === '' || value == null) return '未填';
  if (def?.type === 'bool') return value ? '启用' : '停用';
  if (def?.type === 'choice') return def.options.find(([key]) => key === value)?.[1] || value;
  return def?.type === 'int' ? num(value) : String(value);
}

/** 没有专门写法的内容按「名称：值」列出，嵌套的用 . 连接。 */
const plain = (detail, prefix = '') => Object.entries(detail).flatMap(([key, value]) => (value && typeof value === 'object'
  ? plain(value, `${prefix}${key}.`) : [`${prefix}${key}：${value === null || value === '' ? '无' : value === true ? '是' : value === false ? '否' : value}`]));

/** 审计详情写成一行一条的文字。 */
export function describeAudit(action, detail) {
  if (!detail) return [];
  switch (action) {
    case 'admin.login': return detail.twoFactor === 'skipped_dev' ? ['本地开发环境，跳过二步验证'] : plain(detail);
    case 'credits.adjust': return [`补发 ${detail.amount} 点`];
    case 'user.revoke_sessions': return [`撤销 ${num(detail.revoked)} 个会话`];
    case 'user.delete': return [KIND[detail.kind] ? `${KIND[detail.kind]}用户` : '', `已删除：${counts(detail.removed, REMOVED)}`, `保留：${counts(detail.kept, KEPT)}`].filter(Boolean);
    case 'expense.create': return [
      `${EXPENSE_CATEGORIES[detail.category] || detail.category} · ${cents(detail.amountCents)} · ${RECURRING[detail.recurring] || detail.recurring}`,
      detail.recurring === 'none' ? slash(detail.startDate) : `${slash(detail.startDate)} 起，${detail.endDate ? `到 ${slash(detail.endDate)}` : '持续'}`,
      detail.note ? `备注：${detail.note}` : '',
    ].filter(Boolean);
    case 'settings.update': return Object.entries(detail).map(([key, { before, after }]) => {
      const def = SETTINGS.find((s) => s.key === key);
      return `${def?.label || key}：${settingValue(def, before)} → ${settingValue(def, after)}`;
    });
    case 'radar.replied': case 'radar.ignored': case 'radar.new': return [`原来是${RADAR_STATUSES[detail.previous] || detail.previous}`];
    default: return plain(detail);
  }
}

/** 操作对象：用户名、支出内容或帖子标题；已经删除的对象只剩编号。 */
function target(a) {
  if (!a.target_type) return '—';
  if (a.target_type === 'settings') return '规则与服务配置';
  if (a.target_type === 'user') return a.user_name ? html`<a href="/users/${a.target_id}">${a.user_name}</a>` : `已删除的用户 ${shortId(a.target_id)}`;
  if (a.target_type === 'expense') return a.expense_category ? `${EXPENSE_CATEGORIES[a.expense_category] || a.expense_category} ${cents(a.expense_cents)}${a.expense_note ? ` · ${a.expense_note}` : ''}` : `支出 ${shortId(a.target_id)}`;
  if (a.target_type === 'radar_item') return a.radar_title || `推广机会 ${shortId(a.target_id)}`;
  return `${a.target_type} ${shortId(a.target_id)}`;
}

export function auditPage({ admin, range, list }) {
  const f = list.filters;
  return layout({
    title: '操作审计',
    admin,
    active: 'audit',
    body: html`${pageHead({ title: '操作审计', desc: '管理员做过的每一次修改。', range })}
<section class="card">
  ${filterBar({
    search: { value: f.q, placeholder: '管理员、用户、原因或对象 ID' }, total: list.total, page: list.page, pages: list.pages,
    selects: [{ name: 'action', label: '操作', options: Object.fromEntries(Object.keys(list.options).map((action) => [action, actionLabel(action)])), value: f.action }],
  })}
  ${listTable({
    name: 'audit', list, empty: '没有匹配的操作记录。',
    columns: [
      { key: 'time', label: '时间', desc: true, cell: (a) => dt(a.created_at) },
      { key: 'admin', label: '管理员', cell: (a) => a.admin_email || (a.reason === 'cli' ? '服务器命令行' : '—') },
      { key: 'action', label: '操作', cell: (a) => html`<span title="${a.action}">${actionLabel(a.action)}</span>` },
      { key: 'target', label: '对象', attrs: (a) => html` class="wrap"${a.target_id ? html` title="${a.target_id}"` : ''}`, cell: target },
      { key: 'reason', label: '原因', attrs: () => html` class="wrap"`, cell: (a) => (a.reason === 'cli' ? '' : a.reason || '') },
      { label: '详情', attrs: () => html` class="wrap"`, cell: (a) => describeAudit(a.action, a.detail).map((line) => html`<div>${line}</div>`) },
    ],
  })}
</section>`,
  });
}
