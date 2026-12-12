/**
 * 推广机会雷达：跑一轮后退出（见 docs/backend/opportunity-radar.md）。结果在管理端「推广机会」页查看。
 *
 *   npm run radar                         全部数据源，养号模式（草稿不提产品）
 *   npm run radar -- --promote            允许在合适的帖子里提产品（标明开发者身份）
 *   npm run radar -- --sources=hn         只跑指定数据源（hn、stackexchange，逗号分隔）
 *   npm run radar -- --no-score           只抓取入库，不调用模型
 *
 * 只读取公开接口，不发帖、不保存任何社区账号。模型 Key 沿用 HOSTED_DEEPSEEK_API_KEY。
 */
import { loadLocalEnv, readConfig } from '../src/config/index.js';
import { createPool } from '../src/db/index.js';
import { pendingMigrations } from '../src/db/migrate.js';
import { useProxyFromEnv } from '../src/http/proxy.js';
import { runRadar, SOURCES } from '../src/radar/run.js';
import { createScorer } from '../src/radar/score.js';

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const value = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

loadLocalEnv();
const config = readConfig();
await useProxyFromEnv();
const pool = createPool(config.databaseUrl);

try {
  const pending = await pendingMigrations(pool);
  if (pending.length) throw new Error(`有未执行的数据库迁移：${pending.join('、')}。请先运行 npm run migrate。`);
  const sources = value('sources') ? value('sources').split(',').map((s) => s.trim()).filter(Boolean) : Object.keys(SOURCES);
  const quiet = !flag('promote');
  const score = flag('no-score') ? null : createScorer(config, { quiet });
  if (!score && !flag('no-score')) console.log('未配置 HOSTED_DEEPSEEK_API_KEY，只抓取入库，不打分。');
  const result = await runRadar(pool, {
    score,
    sources,
    options: { stackexchange: { key: process.env.RADAR_STACKEXCHANGE_KEY || '' } },
  });
  for (const c of result.collected) {
    console.log(c.error ? `${c.source}：失败（${c.error}）` : `${c.source}：取到 ${c.fetched} 条，新入库 ${c.kept} 条${c.note ? `，${c.note}` : ''}`);
  }
  if (result.scoring) {
    const s = result.scoring;
    console.log(`打分 ${s.scored} 条，起草 ${s.drafted} 条（${quiet ? '养号模式' : '可提产品'}），token ${s.tokensIn} / ${s.tokensOut}${s.error ? `；${s.error}` : ''}`);
  }
  if (result.removed.items || result.removed.runs) console.log(`清理过期条目 ${result.removed.items} 条、运行记录 ${result.removed.runs} 条`);
  if (result.collected.some((c) => c.error) || result.scoring?.error) process.exitCode = 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
