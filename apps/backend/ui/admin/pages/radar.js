/**
 * 管理端「推广机会」页（见 docs/backend/opportunity-radar.md）。只展示与标记，系统不发帖：
 * 运营者复制草稿、打开原帖自己回复。帖子内容来自外部，全部按文本转义输出。
 */
import { html } from 'hono/html';
import { TOPICS } from '../../../src/radar/catalog.js';
import { RADAR_SORTS, STATUSES } from '../../../src/radar/inbox.js';
import { MIN_RELEVANCE } from '../../../src/radar/score.js';
import { SOURCES } from '../../../src/radar/run.js';
import { filterBar, more, pageHead, sortedTable, tabs } from '../components.js';
import { dt, num } from '../format.js';
import { layout } from '../layout.js';

const INTENTS = { seeking_tool: '在找工具', complaining: '在抱怨', discussion: '讨论', off_topic: '无关' };
const LANGS = { en: '英文', zh: '中文', ja: '日文', ko: '韩文' };
const SOURCE_LABELS = { ...Object.fromEntries(Object.entries(SOURCES).map(([k, s]) => [k, s.label])), model: '模型打分' };

const tone = (score) => (score == null ? '' : score >= 80 ? 'ok' : score >= MIN_RELEVANCE ? '' : 'warn');

const statusForm = (item, status, label, { primary = false, sent = false } = {}) => html`<form method="post" action="/radar/${item.id}/status" class="radar-action">
  <input type="hidden" name="status" value="${status}">
  ${sent ? html`<textarea name="sent_text" rows="3" maxlength="4000" placeholder="实际发出的文字（可选，用来改进草稿）"></textarea>` : ''}
  <button class="button${primary ? ' primary' : ''}" type="submit">${label}</button>
</form>`;

const itemCard = (item) => html`<article class="card radar-item" data-radar-item="${item.id}">
  <header class="panel-head"><div>
    <h2><a href="${item.url}" target="_blank" rel="noopener noreferrer">${item.title || item.url}</a></h2>
    <p class="muted">${SOURCE_LABELS[item.source] || item.source} · ${LANGS[item.lang] || item.lang || '—'} · ${TOPICS[item.topic] || item.topic || '—'} · 发布于 ${dt(item.posted_at)}</p>
  </div>
  <div>${item.scored_at
    ? html`<span class="tag ${tone(item.relevance)}">相关度 ${item.relevance}</span> <span class="tag">${INTENTS[item.intent] || item.intent}</span>${item.mention_ok ? html` <span class="tag ok">可提产品</span>` : ''}`
    : html`<span class="tag warn">未打分</span>`}</div></header>
  ${item.excerpt ? html`<p class="radar-excerpt">${item.excerpt}</p>` : ''}
  ${item.angle ? html`<p class="fine">切入点：${item.angle}</p>` : ''}
  ${item.draft ? html`<label class="radar-draft"><span class="fine">回复草稿（点进文本框全选复制，改成自己的话再发）</span>
    <textarea readonly rows="6">${item.draft}</textarea></label>` : ''}
  ${item.status === 'replied' && item.sent_text ? html`<p class="fine">实际发出：</p><p class="radar-excerpt">${item.sent_text}</p>` : ''}
  <footer class="radar-actions">
    <a class="button" href="${item.url}" target="_blank" rel="noopener noreferrer">打开原帖</a>
    ${item.status === 'new'
      ? html`${statusForm(item, 'replied', '标记已回复', { primary: true, sent: true })}${statusForm(item, 'ignored', '忽略')}`
      : html`<span class="muted">${STATUSES[item.status]} · ${dt(item.acted_at)}</span>${statusForm(item, 'new', '移回待处理')}`}
  </footer>
</article>`;

export function radarPage({ admin, filters: f, items, counts, runs, note }) {
  return layout({
    title: '推广机会',
    admin,
    active: 'radar',
    note,
    body: html`${pageHead({ title: '推广机会', desc: html`从公开社区找到的相关讨论。系统不会发帖：打开原帖，把草稿改成自己的话再回复，然后在这里标记。运行 <code>npm run radar</code> 抓取新内容，默认养号模式，草稿不提产品。` })}
${tabs(Object.entries(STATUSES).map(([key, label]) => [key === 'new' ? '/radar' : `/radar?status=${key}`, label, key, counts[key] && (key === 'new' ? counts[key].relevant : counts[key].n)]), f.status, '状态')}
${filterBar({
    total: items.length,
    selects: [
      { name: 'source', label: '来源', options: Object.fromEntries(Object.entries(SOURCES).map(([key, s]) => [key, s.label])), value: f.source },
      { name: 'low', label: '相关度', options: { 1: '含低分与未打分' }, value: f.low ? '1' : '', empty: `相关度：${MIN_RELEVANCE} 分以上` },
      { name: 'sort', label: '排序', options: Object.fromEntries(Object.entries(RADAR_SORTS).slice(1)), value: f.sort === 'relevance' ? '' : f.sort, empty: `排序：${RADAR_SORTS.relevance}` },
    ],
  })}
${items.length ? items.map(itemCard) : html`<section class="card"><p class="table-empty">${f.status === 'new' ? '暂时没有待处理的机会。' : '没有记录。'}</p></section>`}
${more('最近运行', sortedTable({
    name: 'runs', rows: runs, fallback: '-started', empty: '还没有运行过。',
    columns: [
      { key: 'started', label: '开始', desc: true, value: (r) => r.started_at, cell: (r) => dt(r.started_at) },
      { key: 'source', label: '来源', value: (r) => SOURCE_LABELS[r.source] || r.source },
      { key: 'fetched', label: '取到', num: true, value: (r) => r.fetched, cell: (r) => num(r.fetched) },
      { key: 'kept', label: '入库 / 打分', num: true, value: (r) => r.kept, cell: (r) => num(r.kept) },
      { key: 'drafted', label: '起草', num: true, value: (r) => (r.source === 'model' ? r.drafted : null), cell: (r) => (r.source === 'model' ? num(r.drafted) : '—') },
      { key: 'tokens', label: 'token 输入 / 输出', num: true, value: (r) => (r.source === 'model' ? r.tokens_in + r.tokens_out : null), cell: (r) => (r.source === 'model' ? `${num(r.tokens_in)} / ${num(r.tokens_out)}` : '—') },
      { key: 'state', label: '状态', value: (r) => r.error || (r.finished_at ? '完成' : '进行中'), cell: (r) => (r.error ? html`<span class="tag warn">${r.error}</span>` : r.finished_at ? '完成' : '进行中') },
    ],
  }), { table: 'runs', note: runs.length ? `最近一次 ${dt(runs[0].started_at)}` : '还没有运行过' })}`,
  });
}
