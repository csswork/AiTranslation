/**
 * 补退被打断的托管请求。请求先预扣点数、再调用模型；中途进程结束（发布重启、崩溃）或数据库断开时，
 * 没有代码再去结算，记录会一直停在 pending，预扣的点数也不返还。
 *
 * 服务只有一个进程，所以启动前留下的 pending 都不会再有人结算，启动后立即处理；
 * 之后每 10 分钟再查一次超过 10 分钟仍未结算的（模型超时、改用备用和拆批重发加起来也到不了这么久）。
 */
import { transaction } from '../db/index.js';
import { refundCredits } from './ledger.js';

const STALE_MS = 10 * 60_000;

/** 把 before 之前仍是 pending 的请求记为失败并返还预扣，返回处理的条数。重复执行不会重复返还。 */
export const refundInterrupted = (pool, before) => transaction(pool, async (client) => {
  const { rows } = await client.query(
    `UPDATE usage_events SET status = 'failed', error = 'interrupted'
     WHERE status = 'pending' AND created_at < $1 RETURNING id`,
    [before],
  );
  if (rows.length) await refundCredits(client, rows.map((row) => row.id));
  return rows.length;
});

/** 启动时处理 startedAt 之前遗留的，之后定期复查。返回启动那次的结果，测试用。 */
export function watchInterrupted(pool, { startedAt, log = console }) {
  const run = async (before) => {
    try {
      const count = await refundInterrupted(pool, before);
      if (count) log.log(`${count} 个托管请求中途中断，已记为失败并返还预扣的点数`);
      return count;
    } catch (err) {
      log.error(`补退中断请求失败：${err.message}`);
      return 0;
    }
  };
  setInterval(() => run(new Date(Date.now() - STALE_MS)), STALE_MS).unref();
  return run(startedAt);
}
