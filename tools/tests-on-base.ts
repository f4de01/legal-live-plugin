/**
 * 新测试在旧代码上跑：把当前的测试文件放到基准版本（默认 main）的代码上跑一遍，
 * 列出这次新加、却在旧代码上也通过的测试。它们挡得住回归，但证明不了这次新加的行为。审查时用。
 *
 *   npm run tests:on-base [-- <基准，默认 main>]
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { isRecord } from '../src/json.ts';

const base = process.argv[2] ?? 'main';
const root = resolve('.');
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

const mergeBase = git('merge-base', base, 'HEAD');
const dir = mkdtempSync(join(tmpdir(), 'tests-on-base-'));
const worktree = join(dir, 'base');
git('worktree', 'add', '--detach', worktree, mergeBase);

try {
  symlinkSync(join(root, 'node_modules'), join(worktree, 'node_modules'), 'junction');
  const vitest = (...args: string[]) =>
    spawnSync(process.execPath, [join(root, 'node_modules/vitest/vitest.mjs'), ...args], { cwd: worktree, encoding: 'utf8' });

  // 基准版本自己有哪些测试
  const baseList = join(dir, 'base-list.json');
  if (existsSync(join(worktree, 'test'))) vitest('list', `--json=${baseList}`);
  const baseNames = new Set(existsSync(baseList) ? namesIn(JSON.parse(readFileSync(baseList, 'utf8'))) : []);

  // 换上当前的测试文件，在基准版本的代码上跑
  rmSync(join(worktree, 'test'), { recursive: true, force: true });
  cpSync(join(root, 'test'), join(worktree, 'test'), { recursive: true });
  const report = join(dir, 'report.json');
  vitest('run', '--reporter=json', `--outputFile=${report}`);
  if (!existsSync(report)) throw new Error('vitest 没有写出结果');

  const results = testResults(JSON.parse(readFileSync(report, 'utf8')));
  const fresh = results.filter((r) => !baseNames.has(r.name));
  const passing = fresh.filter((r) => r.status === 'passed');
  console.log(`基准：${base}（${mergeBase.slice(0, 7)}）。这次新加的测试 ${fresh.length} 条，在旧代码上变红 ${fresh.length - passing.length} 条。`);
  if (passing.length) {
    console.log('在旧代码上也通过的新测试：');
    for (const r of passing) console.log(`  - ${r.name}`);
  }
} finally {
  git('worktree', 'remove', '--force', worktree);
  rmSync(dir, { recursive: true, force: true });
}

/** vitest list --json：[{ name: "描述 > 测试名", file }]。 */
function namesIn(list: unknown): string[] {
  return Array.isArray(list) ? list.flatMap((item) => (isRecord(item) && typeof item.name === 'string' ? [item.name] : [])) : [];
}

/** vitest 的 json 报告：testResults[].assertionResults[]，fullName 用空格连接，这里改成和 list 一样用「 > 」。 */
function testResults(report: unknown): { name: string; status: string }[] {
  if (!isRecord(report) || !Array.isArray(report.testResults)) return [];
  return report.testResults.flatMap((file) => {
    if (!isRecord(file) || !Array.isArray(file.assertionResults)) return [];
    return file.assertionResults.flatMap((test) => {
      if (!isRecord(test) || typeof test.title !== 'string' || typeof test.status !== 'string') return [];
      const ancestors = Array.isArray(test.ancestorTitles) ? test.ancestorTitles.map(String) : [];
      return [{ name: [...ancestors, test.title].join(' > '), status: test.status }];
    });
  });
}
