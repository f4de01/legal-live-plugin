/**
 * 单独跑开播前自检，量三个外部依赖自检请求的耗时，给「太慢」阈值攒数据（#52）。
 * 和 live 启动时发的请求一样：DeepSeek 取模型列表（不花钱）、法睿发不带 Key 的空请求（到不了检索）。
 * 不起采集、识别和副屏，不扣法睿积分。结果记进 docs/接口/连接失败.md「开播前自检」。
 *
 *   npm run self-check [-- --times 5]
 *
 * --times 跑几轮，每轮每个依赖 3 次，最后汇总每个依赖的最快、中位、最慢和失败次数。
 */
import { parseArgs } from 'node:util';
import { loadConfig } from '../src/config.ts';
import type { Dependency } from '../src/pipeline/timeout.ts';
import { selfCheck, SLOW_MS, type SelfCheckAttempt } from '../src/self-check.ts';

const { values } = parseArgs({ options: { times: { type: 'string', default: '1' } } });
const times = Math.max(1, Number(values.times) || 1);
const config = loadConfig();
const all = new Map<Dependency, SelfCheckAttempt[]>();

for (let round = 1; round <= times; round += 1) {
  console.log(`第 ${round} 轮`);
  const results = await selfCheck(config, { warn: () => {}, log: (line) => console.log(`  ${line}`) });
  for (const { dependency, attempts } of results) all.set(dependency, [...(all.get(dependency) ?? []), ...attempts]);
}

console.log(`\n汇总（${times} 轮，「太慢」阈值现为 ${SLOW_MS} 毫秒）：`);
for (const [dependency, attempts] of all) {
  if (dependency === '政府网站搜索') continue; // 沿用大模型后端的结果
  const ok = attempts.filter((a) => a.error === undefined).map((a) => a.ms).sort((a, b) => a - b);
  const failed = attempts.length - ok.length;
  const spread = ok.length ? `最快 ${ok[0]}、中位 ${ok[Math.floor(ok.length / 2)]}、最慢 ${ok.at(-1)} 毫秒` : '没有成功的';
  console.log(`  ${dependency}：${attempts.length} 次，失败 ${failed} 次；成功的 ${spread}`);
}
