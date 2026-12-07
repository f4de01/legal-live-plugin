/**
 * 单独跑开播前自检，量三个外部依赖自检请求的耗时，给「太慢」阈值攒数据（#52）。
 * 和 live 启动时发的请求一样：DeepSeek 取模型列表（不花钱）、法睿发不带 Key 的空请求（到不了检索）。
 * 不起采集、识别和副屏，不扣法睿积分。结果记进 docs/接口/连接失败.md「开播前自检」。
 *
 *   npm run self-check [-- --times 5] [--save 代理开]
 *
 * --times 跑几轮，每轮每个依赖 3 次，最后汇总每个依赖的最快、中位、最慢和失败次数。
 * --save 把这次打印的全部内容另存一份到 records/自检/<日期 时分秒> <标签>.txt（只留本机），标签写这次的条件，如「代理开」「代理关」。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { createNodeHost } from '../src/cli/host.ts';
import type { Dependency } from '../src/pipeline/timeout.ts';
import { selfCheck, SLOW_MS, type SelfCheckAttempt } from '../src/self-check.ts';

const { values } = parseArgs({
  options: { times: { type: 'string', default: '1' }, save: { type: 'string' } },
});
const times = Math.max(1, Number(values.times) || 1);
const host = createNodeHost();
const { config } = host;
const all = new Map<Dependency, SelfCheckAttempt[]>();

const lines: string[] = [];
const say = (line: string) => {
  console.log(line);
  lines.push(line);
};

const pad = (n: number) => String(n).padStart(2, '0');
const started = new Date();
const stamp = `${started.getFullYear()}-${pad(started.getMonth() + 1)}-${pad(started.getDate())} ${pad(started.getHours())}时${pad(started.getMinutes())}分${pad(started.getSeconds())}秒`;
say(`开播前自检 ${stamp}${values.save ? `，条件：${values.save}` : ''}`);

for (let round = 1; round <= times; round += 1) {
  say(`第 ${round} 轮`);
  const results = await selfCheck(config, { fetch: host.fetch, warn: () => {}, log: (line) => say(`  ${line}`) });
  for (const { dependency, attempts, sameAs } of results) {
    if (!sameAs) all.set(dependency, [...(all.get(dependency) ?? []), ...attempts]);
  }
}

say(`\n汇总（${times} 轮，「太慢」阈值现为 ${SLOW_MS} 毫秒）：`);
for (const [dependency, attempts] of all) {
  const ok = attempts.filter((a) => a.error === undefined).map((a) => a.ms).sort((a, b) => a - b);
  const failed = attempts.length - ok.length;
  const spread = ok.length ? `最快 ${ok[0]}、中位 ${ok[Math.floor(ok.length / 2)]}、最慢 ${ok.at(-1)} 毫秒` : '没有成功的';
  say(`  ${dependency}：${attempts.length} 次，失败 ${failed} 次；成功的 ${spread}`);
}

if (values.save) {
  const dir = join('records', '自检');
  mkdirSync(dir, { recursive: true });
  const label = values.save.replace(/[\\/:*?"<>|\r\n\t]/g, '').trim();
  const file = join(dir, `${stamp} ${label}.txt`);
  writeFileSync(file, `${lines.join('\n')}\n`);
  console.log(`\n已另存到 ${file}`);
}
