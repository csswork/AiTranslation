/** 操作审计（A9）。 */
import { html } from 'hono/html';
import { filterBar, listTable, pageHead } from '../components.js';
import { dt } from '../format.js';
import { layout } from '../layout.js';

export function auditPage({ admin, range, list }) {
  const f = list.filters;
  return layout({
    title: '操作审计',
    admin,
    active: 'audit',
    body: html`${pageHead({ title: '操作审计', desc: '管理员做过的每一次修改。', range })}
<section class="card">
  ${filterBar({
    search: { value: f.q, placeholder: '管理员、原因或对象 ID' }, total: list.total, page: list.page, pages: list.pages,
    selects: [{ name: 'action', label: '操作', options: list.options, value: f.action }],
  })}
  ${listTable({
    name: 'audit', list, empty: '没有匹配的操作记录。',
    columns: [
      { key: 'time', label: '时间', desc: true, cell: (a) => dt(a.created_at) },
      { key: 'admin', label: '管理员', cell: (a) => a.admin_email || '—' },
      { key: 'action', label: '操作', cell: (a) => a.action },
      { key: 'target', label: '对象', attrs: () => html` dir="ltr"`, cell: (a) => (a.target_type ? html`${a.target_type} <code>${a.target_id}</code>` : '—') },
      { key: 'reason', label: '原因', cell: (a) => a.reason || '' },
      { label: '详情', attrs: () => html` class="detail" dir="ltr"`, cell: (a) => (a.detail ? html`<code>${JSON.stringify(a.detail)}</code>` : '') },
    ],
  })}
</section>`,
  });
}
