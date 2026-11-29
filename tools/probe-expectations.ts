/**
 * 核对剧本预期里的核心法规：每条拿「名称 条号」去法睿真查一次，看这条法规查不查得到、是不是现行有效。
 * 预期法规是人写的，评测（#10）拿它判系统命没命中，预期本身先得对。会联网，每条扣 10 积分。
 *
 *   npm run probe:expectations [-- 剧本名 …]   不给剧本名时核对整套
 *
 * 每条一行：✓ 查到且现行有效；⚠ 查到但检索结果标明已失效或已修订；✗ 有返回但没有这条（附返回的前几条：多半是名称或条号写错）；
 * ？ 重试一次仍返回 0 条（法睿那次没给结果，或没收录这部法规；隔一会儿单独重跑这段剧本再看）。
 * 有 ✗ 时退出码为 1。对上与否用管线核对引用的同一套规则（src/pipeline/conclude.ts 的 checkCitations）；
 * 只写了名称、没写条号的地方规定，名称对上任意一条就算查到。
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig } from '../src/config.ts';
import { lawSearchBody, parseLawResult, postLawSearch } from '../src/law/farui.ts';
import type { Statute } from '../src/law/search.ts';
import { checkCitations } from '../src/pipeline/conclude.ts';
import { parseExpectations, type ExpectedStatute } from '../src/script/expectations.ts';

const DIR = 'scenarios';
/**
 * 同时在途的检索数。实测 4 个并发时约五分之一的检索等满 31 秒后返回 0 条，串着跑时同样的检索词 3 秒内正常返回；
 * 串着跑也偶有 31 秒空手的。默认串着跑，PROBE_CONCURRENCY 可调。
 */
const CONCURRENCY = Number(process.env.PROBE_CONCURRENCY ?? 1);

const { positionals } = parseArgs({ allowPositionals: true });
const farui = loadConfig().backends.farui;
if (!farui?.apiKey) throw new Error('配置文件里缺少 backends.farui.apiKey，先跑 bash scripts/setup-farui.sh');
const options = farui;

const files = readdirSync(DIR)
  .filter((file) => file.endsWith('.txt'))
  .filter((file) => positionals.length === 0 || positionals.some((name) => file.includes(name)));
if (files.length === 0) throw new Error(`${DIR}/ 里没有名字含 ${positionals.join('、')} 的剧本`);

const jobs = files.flatMap((file) =>
  parseExpectations(readFileSync(join(DIR, file), 'utf8'), file).statutes.map((expected) => ({ file, expected })),
);
console.log(`核对 ${files.length} 段剧本的 ${jobs.length} 条预期法规，约扣 ${jobs.length * 10} 积分`);

type Verdict = 'ok' | 'not-in-force' | 'missing' | 'empty';

async function verify(expected: ExpectedStatute): Promise<{ verdict: Verdict; detail: string }> {
  const query = [expected.lawName, expected.article].filter(Boolean).join(' ');
  let statutes: Statute[] = [];
  const started = Date.now();
  // 法睿偶尔对查得到的检索词一条不返回（常在三十秒上下），空手时重试一次
  for (let attempt = 0; attempt < 2 && statutes.length === 0; attempt++) {
    try {
      statutes = parseLawResult(await postLawSearch(options, lawSearchBody({ query, region: null })));
    } catch (error) {
      return { verdict: 'missing', detail: `检索失败：${error instanceof Error ? error.message : String(error)}` };
    }
  }
  if (statutes.length === 0) return { verdict: 'empty', detail: `两次都返回 0 条，共 ${Date.now() - started} 毫秒` };
  const returned = statutes
    .slice(0, 3)
    .map((s) => `${s.lawName}${s.article}`)
    .join('；');
  if (!expected.article) {
    const hit = statutes.find((s) => s.lawName.includes(expected.lawName) || expected.lawName.includes(s.lawName));
    if (!hit) return { verdict: 'missing', detail: `返回：${returned || '无'}` };
    return hit.inForce ? { verdict: 'ok', detail: hit.lawName } : { verdict: 'not-in-force', detail: `${hit.lawName}（${hit.validity}）` };
  }
  // 不加外层书名号：名称里套着《》的（如婚姻家庭编解释），带外层书名号时 checkCitations 认不出这处引用
  const [citation] = checkCitations(`${expected.lawName}${expected.article}`, statutes);
  if (!citation || citation.check === 'unverified') return { verdict: 'missing', detail: `返回：${returned || '无'}` };
  const { statute } = citation;
  return citation.check === 'verified'
    ? { verdict: 'ok', detail: `${statute.lawName}${statute.article}` }
    : { verdict: 'not-in-force', detail: `${statute.lawName}${statute.article}（${statute.validity}）` };
}

const results: { file: string; expected: ExpectedStatute; verdict: Verdict; detail: string }[] = [];
let next = 0;
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    while (next < jobs.length) {
      const job = jobs[next++];
      if (job) results.push({ ...job, ...(await verify(job.expected)) });
    }
  }),
);

const MARK: Record<Verdict, string> = { ok: '✓', 'not-in-force': '⚠', missing: '✗', empty: '？' };
for (const file of files) {
  console.log(`\n${file}`);
  for (const { expected, verdict, detail } of results.filter((r) => r.file === file)) {
    console.log(`  ${MARK[verdict]} 《${expected.lawName}》${expected.article}  ${detail}`);
  }
}
const count = (verdict: Verdict) => results.filter((r) => r.verdict === verdict).length;
console.log(`\n✓ ${count('ok')} 条  ⚠ ${count('not-in-force')} 条  ✗ ${count('missing')} 条  ？ ${count('empty')} 条`);
if (count('missing') > 0) process.exitCode = 1;
