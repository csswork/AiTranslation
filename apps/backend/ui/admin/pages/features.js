/** 功能使用统计：点数翻译与自愿分享的数据分成两个标签页，数字不能相加。 */
import { html } from 'hono/html';
import { CLASSIFIED_SINCE, FEATURE_LABELS, UNCLASSIFIED_FEATURE, UNCLASSIFIED_LABEL } from '../../../src/usage/features.js';
import { SHARED_PROVIDER_LABELS, SHARED_PROVIDERS, SHARED_RETENTION_DAYS } from '../../../src/usage/shared.js';
import { kpiCard, kpis, pageHead, sortedTable, tabs } from '../components.js';
import { featureLabel, num, pct } from '../format.js';
import { layout } from '../layout.js';

const count = (key, label, options = {}) => ({ key, label, num: true, value: (r) => r[key], cell: (r) => num(r[key]), ...options });
const feature = { key: 'feature', label: '功能', value: (r) => featureLabel(r.key) };
const unclassified = (r) => r.key === UNCLASSIFIED_FEATURE;

function hostedSection({ rows, activeAccounts, currentActiveAccounts }, range) {
  const sum = (field) => rows.reduce((n, row) => n + row[field], 0);
  const used = rows.filter((row) => !unclassified(row) && row.userDays).length;
  return html`${kpis([
    kpiCard({ label: '活跃账户', value: num(activeAccounts), sub: `有托管请求被受理 · 其中 ${CLASSIFIED_SINCE}+ ${num(currentActiveAccounts)}` }),
    kpiCard({ label: '使用天次', value: num(sum('userDays')), sub: `已使用功能 ${num(used)} / ${num(Object.keys(FEATURE_LABELS).length)}` }),
    kpiCard({ label: '仅被拒天次', value: num(sum('rejectedDays')), sub: '点数不足、限频等，当天没用成' }),
  ])}
<section class="card"><h2>点数翻译（全部用户）</h2>${sortedTable({
    name: 'features', rows, fallback: '-userDays', pinLast: unclassified, rowAttrs: (r) => (r.userDays || r.rejectedDays ? '' : html` class="muted"`),
    columns: [
      feature,
      count('userDays', '使用天次', { title: '账户 × 自然日，当天这个功能至少有一条被受理的请求就算 1 次' }),
      count('accounts', '使用人数'),
      count('currentDays', `${CLASSIFIED_SINCE}+ 天次`),
      count('currentAccounts', `${CLASSIFIED_SINCE}+ 人数`),
      count('average', '人均天数', { value: (r) => (r.accounts ? r.userDays / r.accounts : null), cell: (r) => (r.accounts ? (r.userDays / r.accounts).toFixed(1) : '—') }),
      count('coverage', '覆盖率', { value: (r) => r.accounts, cell: (r) => pct(r.accounts, activeAccounts), title: '使用人数 / 活跃账户' }),
      count('rejectedDays', '仅被拒天次', { title: '当天只有被拒绝的请求' }),
      count('requests', '请求数'),
    ],
  })}
<details class="fine explain"><summary>统计口径</summary><p>同一账户、同一功能、同一天（${range.timeZone}）只算 1 次；一次 PDF、整站或图片翻译发出的多条请求不重复计算，成功、失败或处理中都算使用。覆盖率以活跃账户为分母。${CLASSIFIED_SINCE}+ 天次与人数是其中来自 ${CLASSIFIED_SINCE} 及以上扩展的部分。更早的扩展不上报功能类别，记为「${UNCLASSIFIED_LABEL}」；它们的识图请求仍计入图片翻译，但识图后的文字翻译计入未区分。新版的「未区分」天次不为 0 时，说明新版有入口漏报了功能类别。这里只统计点数翻译；自带 Key 和本机翻译不经过服务器，只有用户自愿分享的部分在另一个标签页。</p></details></section>`;
}

/** 自愿分享的「自带 Key / 本机」功能使用：只含开启分享的账户。 */
function sharedSection({ rows, sharingAccounts }, range) {
  const used = rows.filter((row) => row.userDays).length;
  return html`<section class="card" id="shared-usage"><h2>自带 Key / 本机翻译（自愿分享）</h2>
<p class="muted">样本只含开启分享的 ${num(sharingAccounts)} 个账户，不代表全部用户；不要与点数翻译的数字相加。</p>
${sharingAccounts ? sortedTable({
    name: 'shared', rows, fallback: '-userDays', rowAttrs: (r) => (r.userDays ? '' : html` class="muted"`),
    columns: [
      feature,
      count('userDays', '使用天次'),
      count('accounts', '使用人数'),
      count('coverage', '覆盖率', { value: (r) => r.accounts, cell: (r) => pct(r.accounts, sharingAccounts) }),
      count('requests', '请求数'),
      count('failures', '失败率', { value: (r) => (r.requests ? r.failures / r.requests : null), cell: (r) => pct(r.failures, r.requests) }),
      ...SHARED_PROVIDERS.map((p) => count(p, SHARED_PROVIDER_LABELS[p], {
        value: (r) => r.providers[p].userDays, cell: (r) => num(r.providers[p].userDays),
        attrs: (r) => html` title="${SHARED_PROVIDER_LABELS[p]}：${r.providers[p].accounts} 人，${r.providers[p].requests} 次请求"`,
      })),
    ],
  }) : html`<p class="table-empty">这段时间没有收到分享的记录。</p>`}
<p class="fine">已使用功能 ${num(used)} / ${num(rows.length)}。日期是用户浏览器的本地日期（${range.fromDay} — ${range.toDay}），不按报表时区换算。各平台列为该平台的使用天次，悬停看人数与请求数。用户在扩展设置里开启后才会分享，默认关闭；记录保留 ${SHARED_RETENTION_DAYS} 天。</p></section>`;
}

export function featuresPage({ admin, range, tab, ranking, shared }) {
  return layout({
    title: '功能统计',
    admin,
    active: 'features',
    body: html`${pageHead({ title: '功能统计', desc: '哪些功能真的有人用。', range })}
${tabs([['/features', '点数翻译', 'hosted'], ['/features?tab=shared', '自愿分享', 'shared']], tab)}
${tab === 'shared' ? sharedSection(shared, range) : hostedSection(ranking, range)}`,
  });
}
