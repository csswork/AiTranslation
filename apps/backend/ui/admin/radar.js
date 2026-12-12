/**
 * 管理端「推广机会」页（见 docs/backend/opportunity-radar.md）。只展示与标记，系统不发帖：
 * 运营者复制草稿、打开原帖自己回复。帖子内容来自外部，全部按文本转义输出。
 */
import { html } from 'hono/html';
import { TOPICS } from '../../src/radar/catalog.js';
import { STATUSES } from '../../src/radar/inbox.js';
import { MIN_RELEVANCE } from '../../src/radar/score.js';
import { SOURCES } from '../../src/radar/run.js';
import { layout } from './views.js';

const INTENTS = { seeking_tool: '在找工具', complaining: '在抱怨', discussion: '讨论', off_topic: '无关' };
const LANGS = { en: '英文', zh: '中文', ja: '日文', ko: '韩文' };
const SOURCE_LABELS = { ...Object.fromEntries(Object.entries(SOURCES).map(([k, s]) => [k, s.label])), model: '模型打分' };

let timeZone = 'Asia/Shanghai';
export const setRadarTimeZone = (zone) => { timeZone = zone; };
const dt = (value) => (value ? new Date(value).toLocaleString('zh-CN', { hour12: false, timeZone }) : '—');
const num = (value) => Number(value || 0).toLocaleString('zh-CN');

const link = (f, changes) => {
  const params = new URLSearchParams();
  const next = { ...f, ...changes };
  if (next.status !== 'new') params.set('status', next.status);
  if (next.source) params.set('source', next.source);
  if (next.low) params.set('low', '1');
  const query = params.toString();
  return `/radar${query ? `?${query}` : ''}`;
};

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

export function radarPage({ admin, filters, items, counts, runs, note }) {
  const f = filters;
  return layout({
    title: '推广机会',
    admin,
    active: 'radar',
    note,
    body: html`<h1>推广机会</h1>
<p class="muted">从公开社区找到的相关讨论。系统不会发帖：打开原帖，把草稿改成自己的话再回复，然后在这里标记。运行 <code>npm run radar</code> 抓取新内容，默认养号模式，草稿不提产品。</p>
<nav class="seg" aria-label="状态">${Object.entries(STATUSES).map(([key, label]) => html`<a href="${link(f, { status: key })}"${f.status === key ? html` aria-current="page"` : ''}>${label}${counts[key] ? ` ${num(key === 'new' ? counts[key].relevant : counts[key].n)}` : ''}</a>`)}</nav>
<form method="get" action="/radar" class="search filters">
  ${f.status !== 'new' ? html`<input type="hidden" name="status" value="${f.status}">` : ''}
  <select name="source" aria-label="来源"><option value="">全部来源</option>${Object.entries(SOURCES).map(([key, s]) => html`<option value="${key}"${f.source === key ? html` selected` : ''}>${s.label}</option>`)}</select>
  <label><input type="checkbox" name="low" value="1"${f.low ? html` checked` : ''}> 显示低分与未打分的条目</label>
  <button class="button" type="submit">筛选</button>
</form>
${items.length ? items.map(itemCard) : html`<p class="muted">${f.status === 'new' ? '暂时没有待处理的机会。' : '没有记录。'}</p>`}
<section class="card">
  <h2>最近运行</h2>
  <div class="table-wrap"><table><thead><tr><th>开始</th><th>来源</th><th class="num">取到</th><th class="num">入库 / 打分</th><th class="num">起草</th><th class="num">token 输入 / 输出</th><th>状态</th></tr></thead>
  <tbody>${runs.map((r) => html`<tr><td>${dt(r.started_at)}</td><td>${SOURCE_LABELS[r.source] || r.source}</td><td class="num">${num(r.fetched)}</td><td class="num">${num(r.kept)}</td><td class="num">${r.source === 'model' ? num(r.drafted) : '—'}</td><td class="num">${r.source === 'model' ? `${num(r.tokens_in)} / ${num(r.tokens_out)}` : '—'}</td><td>${r.error ? html`<span class="tag warn">${r.error}</span>` : r.finished_at ? '完成' : '进行中'}</td></tr>`)}</tbody></table></div>
  ${runs.length ? '' : html`<p class="muted">还没有运行过。</p>`}
</section>`,
  });
}
