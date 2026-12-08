/**
 * 新测试在旧代码上跑：把当前的测试文件放到基准版本（默认 main）的代码上跑一遍，
 * 列出这次新加、却在旧代码上也通过的测试。它们挡得住回归，但证明不了这次新加的行为。
 * 名字里（含所在的 describe）带「（回归保护）」的算有意为之，其余的有一条就退出码 1：工单分支合进 main 前的把关。
 * 在旧代码上失败的新测试会再串行跑一遍，重跑通过的算在旧代码上也通过（失败是机器忙、超时，不是证明）。
 *
 *   npm run tests:on-base [-- <基准，默认 main>]
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { isRecord } from '../src/json.ts';

const REGRESSION_GUARD = '（回归保护）';
const base = process.argv[2] ?? 'main';
const root = resolve('.');
// 依赖按 Node 的规则往上找：agent worktree（.claude/worktrees/*）没有自己的 node_modules，用的是主仓库的（#35）
const nodeModules = dirname(dirname(createRequire(import.meta.url).resolve('vitest/package.json')));
const vitestEntry = join(nodeModules, 'vitest/vitest.mjs');
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

const mergeBase = git('merge-base', base, 'HEAD');
// 在 main 上（或刚合并完）跑，基准就是当前代码自己，「新加 0 条」看着像通过，其实什么也没比（#77 复盘）
if (mergeBase === git('rev-parse', 'HEAD')) {
  console.error(`当前代码就是基准 ${base}（${mergeBase.slice(0, 7)}），没有可比的。到工单分支上、合并进 ${base} 之前跑。`);
  process.exit(1);
}
const dir = mkdtempSync(join(tmpdir(), 'tests-on-base-'));
const worktree = join(dir, 'base');
git('worktree', 'add', '--detach', worktree, mergeBase);

try {
  symlinkSync(nodeModules, join(worktree, 'node_modules'), 'junction');
  const vitest = (...args: string[]) => spawnSync(process.execPath, [vitestEntry, ...args], { cwd: worktree, encoding: 'utf8' });

  // 基准版本自己有哪些测试。用 run 而不用 list：list 不展开 it.each 的名字（留着 %s），和下面 run 的结果对不上
  const baseReport = join(dir, 'base-report.json');
  if (existsSync(join(worktree, 'test'))) vitest('run', '--reporter=json', `--outputFile=${baseReport}`);
  const baseNames = new Set(existsSync(baseReport) ? testResults(JSON.parse(readFileSync(baseReport, 'utf8'))).map((r) => r.name) : []);

  // 换上当前的测试文件，在基准版本的代码上跑
  rmSync(join(worktree, 'test'), { recursive: true, force: true });
  cpSync(join(root, 'test'), join(worktree, 'test'), { recursive: true });
  const report = join(dir, 'report.json');
  vitest('run', '--reporter=json', `--outputFile=${report}`);
  if (!existsSync(report)) throw new Error('vitest 没有写出结果');

  const results = testResults(JSON.parse(readFileSync(report, 'utf8')));
  // 新测试的名单从当前代码上跑的结果来：测试文件在旧代码上加载就失败时（如读不到新加的文件），
  // vitest 不报这个文件里的任何测试名，只看旧代码上的结果会把这些新测试漏数成 0 条。没跑起来的算变红
  const currentReport = join(dir, 'current-report.json');
  spawnSync(process.execPath, [vitestEntry, 'run', '--reporter=json', `--outputFile=${currentReport}`], { cwd: root, encoding: 'utf8' });
  if (!existsSync(currentReport)) throw new Error('vitest 没有写出当前代码上的结果');
  const statusOnBase = new Map(results.map((r) => [r.name, r.status]));
  const freshNames = testResults(JSON.parse(readFileSync(currentReport, 'utf8')))
    .map((r) => r.name)
    .filter((name) => !baseNames.has(name));

  // 在旧代码上失败的新测试，所在文件单独串行再跑一遍，两次都失败才算变红：
  // 机器忙时（几个代理同时跑 vitest）靠计时的测试会超时，误算成「证明了新行为」（#41 回顾）
  const redFiles = [...new Set(results.filter((r) => freshNames.includes(r.name) && r.status === 'failed').map((r) => r.file))];
  if (redFiles.length) {
    const retryReport = join(dir, 'retry-report.json');
    vitest('run', '--no-file-parallelism', '--reporter=json', `--outputFile=${retryReport}`, ...redFiles);
    if (!existsSync(retryReport)) throw new Error('vitest 没有写出重跑的结果');
    const retried = testResults(JSON.parse(readFileSync(retryReport, 'utf8')));
    if (!retried.length) throw new Error(`重跑没有跑到任何测试：${redFiles.join('、')}`);
    for (const r of retried) {
      if (r.status === 'passed' && statusOnBase.get(r.name) === 'failed') statusOnBase.set(r.name, 'passed');
    }
  }
  const fresh = freshNames.map((name) => ({ name, status: statusOnBase.get(name) ?? 'not-run' }));
  const passing = fresh.filter((r) => r.status === 'passed');
  const guards = passing.filter((r) => r.name.includes(REGRESSION_GUARD));
  const unexplained = passing.filter((r) => !r.name.includes(REGRESSION_GUARD));
  console.log(`基准：${base}（${mergeBase.slice(0, 7)}）。这次新加的测试 ${fresh.length} 条，在旧代码上变红 ${fresh.length - passing.length} 条。`);
  if (guards.length) {
    console.log(`标了${REGRESSION_GUARD}的 ${guards.length} 条：`);
    for (const r of guards) console.log(`  - ${r.name}`);
  }
  if (unexplained.length) {
    console.log(`在旧代码上也通过、没标${REGRESSION_GUARD}的新测试（测试太弱就改断言，改动前就成立就在名字里标上，见 CODING_STANDARDS.md「新测试要证明新行为」）：`);
    for (const r of unexplained) {
      // 标记要原样写：「（回归保护：理由）」这类写法不算，理由写在测试上方的注释里（#32）
      const hint = r.name.includes('回归保护') ? `  ← 标记要原样写成${REGRESSION_GUARD}，理由写在测试上方的注释里` : '';
      console.log(`  - ${r.name}${hint}`);
    }
    process.exitCode = 1;
  }
} finally {
  git('worktree', 'remove', '--force', worktree);
  rmSync(dir, { recursive: true, force: true });
}

/** vitest 的 json 报告：testResults[].assertionResults[]，名字写成「描述 > 测试名」，file 是测试文件的绝对路径。 */
function testResults(report: unknown): { name: string; status: string; file: string }[] {
  if (!isRecord(report) || !Array.isArray(report.testResults)) return [];
  return report.testResults.flatMap((file) => {
    if (!isRecord(file) || !Array.isArray(file.assertionResults)) return [];
    const path = typeof file.name === 'string' ? file.name : '';
    return file.assertionResults.flatMap((test) => {
      if (!isRecord(test) || typeof test.title !== 'string' || typeof test.status !== 'string') return [];
      const ancestors = Array.isArray(test.ancestorTitles) ? test.ancestorTitles.map(String) : [];
      return [{ name: [...ancestors, test.title].join(' > '), status: test.status, file: path }];
    });
  });
}
