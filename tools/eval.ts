/**
 * 评测：用配置文件里选定的真实后端（大模型、法律检索、政府网站搜索）跑完整套模拟连麦剧本，
 * 统计三段各自的耗时、结论里法条引用的核对结果（未核实的即可能虚构），并和每段剧本头部写的预期对照。
 * 会联网、会花钱（法睿每次检索扣积分），手动触发，不在 npm run check 里跑。
 *
 *   npm run eval -- <剧本名 …> | --all [--speed 倍速] [--out 目录]
 *   npm run eval -- --into <上一次的结果目录> [剧本名 … | --all]
 *
 * 开跑前第一行打印预估的检索次数和积分（每段按最近一次结果里记的实测次数，没有就按 30 次）。
 * 不给剧本名（跑整套，或 --into 补跑全部）又没加 --all 时只报预估、不跑，退出码 1：整套要律师同意，见 docs/评测.md 的「成本」。
 *
 * --into 是补跑：只跑上一次没跑到的和出过错的剧本（给了剧本名就只跑名字含这些字样的），结果写回那个目录，其余剧本沿用上一次的。
 * 法律检索的额度用完（法睿积分用尽）时立刻停下：这一段不记，之后的检索注定空手，不再往下跑；
 * 已跑完的照样写盘，退出码为 2，列出要补跑的剧本。充值后用 --into 接着跑。
 *
 * 加 --all 时跑整套，给了剧本名时名字含给定字样的才跑。剧本一段接一段地跑，不并发：法睿并发时会成批空手返回（见 tools/probe-expectations.ts），耗时也就不准了。
 * 每段按剧本里的时间喂转写片段；管线手上没有在途的处理时，直接跳到下一句（跳过的只是空等，量出来的耗时不变），
 * 所以一段剧本跑下来通常比它的时长短。--speed 是另外再按倍速压缩说话的间隔，会让一轮还没出完下一句就到，耗时偏长，只供试跑。
 *
 * 结果写到 <目录>/<开始时间> <模型>/：结果.json（并排比较读它）和 报告.md（律师读、打分）。每跑完一段就重写一次，中途停下也留着已跑完的。
 * 两次比较：npm run eval:compare -- <前一次的结果.json> <后一次的结果.json>
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig } from '../src/config.ts';
import { measureScenario, type Observed, type ScenarioResult } from '../src/eval/measure.ts';
import { renderReport } from '../src/eval/report.ts';
import { admitRun, buildRunFile, mergeScenarios, planResume, secondsText as seconds, STAGE_INFO, STAGES } from '../src/eval/run.ts';
import { createGovSearch } from '../src/gov/create.ts';
import { createLawSearch } from '../src/law/create.ts';
import { QuotaExhaustedError } from '../src/law/search.ts';
import { createLlmBackend } from '../src/llm/create.ts';
import { createPipeline } from '../src/pipeline/pipeline.ts';
import { parseExpectations } from '../src/script/expectations.ts';
import { parseScript } from '../src/script/parse.ts';

const DIR = 'scenarios';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    speed: { type: 'string', default: '1' },
    out: { type: 'string', default: 'evals' },
    into: { type: 'string' },
    all: { type: 'boolean', default: false },
  },
});
const speed = Number(values.speed);
if (!(speed > 0)) {
  console.error('用法：npm run eval -- <剧本名 …> | --all [--speed 倍速] [--out 目录 | --into 上一次的结果目录]');
  process.exit(1);
}

const nameOf = (file: string) => file.replace(/\.txt$/, '');
const allNames = readdirSync(DIR).filter((file) => file.endsWith('.txt')).map(nameOf);
const named = allNames.filter((name) => positionals.length === 0 || positionals.some((part) => name.includes(part)));
if (named.length === 0) throw new Error(`${DIR}/ 里没有名字含 ${positionals.join('、')} 的剧本`);

const config = loadConfig();
const llm = createLlmBackend(config);
const law = createLawSearch(config);
const gov = createGovSearch(config);
let lawCalls = 0;
/** 检索额度用完时记下那次的错误：手上这一段不再喂转写片段，也不记结果。 */
const stopped: { quota: QuotaExhaustedError | null } = { quota: null };
const countedLaw: typeof law = {
  async search(request, signal) {
    lawCalls += 1;
    try {
      return await law.search(request, signal);
    } catch (error) {
      if (error instanceof QuotaExhaustedError) stopped.quota ??= error;
      throw error;
    }
  },
};

const label = `${config.llm.backend} ${config.llm.model} · 法规 ${config.lawSearch.backend} · 政府网站 ${config.govSearch.backend}${speed === 1 ? '' : ` · ${speed} 倍速`}`;
const { outDir, meta, previous, toRun, lastRun } = values.into ? resume(values.into) : fresh();
const gate = admitRun(toRun, { named: positionals.length > 0, all: values.all }, lastRun);
if (!gate.go) {
  console.error(gate.message);
  process.exit(1);
}
console.log(gate.message);
mkdirSync(outDir, { recursive: true });

console.log(`评测 ${toRun.length} 段剧本，后端：${label}`);
console.log(`结果写到 ${outDir}`);
if (toRun.length === 0) console.log('上一次的结果里没有要补跑的剧本。');

const results: ScenarioResult[] = [];
let all = mergeScenarios(previous, results, allNames);
for (const [index, name] of toRun.entries()) {
  const file = `${name}.txt`;
  const text = readFileSync(join(DIR, file), 'utf8');
  const t0 = Date.now();
  console.log(`\n[${index + 1}/${toRun.length}] ${name}`);
  const callsBefore = lawCalls;
  const { observed, errors } = await replay(parseScript(text, file));
  if (stopped.quota) break;
  const result = { ...measureScenario(name, observed, parseExpectations(text, file), errors), lawSearches: lawCalls - callsBefore };
  results.push(result);
  printScenario(result, Date.now() - t0);
  all = mergeScenarios(previous, results, allNames);
  const run = buildRunFile(meta, all);
  writeFileSync(join(outDir, '结果.json'), `${JSON.stringify(run, null, 2)}\n`);
  writeFileSync(join(outDir, '报告.md'), renderReport(run));
}

const { summary } = buildRunFile(meta, all);
console.log('\n== 整套');
for (const stage of STAGES) {
  const d = summary.latency[stage];
  console.log(
    `${STAGE_INFO[stage].name}：中位 ${seconds(d.p50)}，九成 ${seconds(d.p90)}，最长 ${seconds(d.max)}，` +
      `${d.targetMs / 1000} 秒内 ${d.withinTarget}/${d.count + d.missed} 轮（没上屏 ${d.missed} 轮）`,
  );
}
console.log(`法条引用 ${summary.citations.total} 处：核对通过 ${summary.citations.verified}，未核实 ${summary.citations.unverified}，已失效 ${summary.citations.notInForce}`);
console.log(`法规检索共 ${lawCalls} 次。报告：${join(outDir, '报告.md')}`);
if (stopped.quota) {
  const missing = toRun.slice(results.length);
  console.error(`\n法律检索的额度用完了（${stopped.quota.message}），评测停在「${missing[0] ?? ''}」，这一段不记。`);
  console.error(`没跑的 ${missing.length} 段：${missing.join('、')}`);
  console.error(`充值或额度恢复后接着跑：npm run eval -- --into "${outDir}"`);
  process.exit(2);
}

/** 新跑一次：结果写到 <--out>/<开始时间> <模型>/。 */
function fresh() {
  const started = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${started.getFullYear()}-${pad(started.getMonth() + 1)}-${pad(started.getDate())} ${pad(started.getHours())}时${pad(started.getMinutes())}分`;
  return {
    outDir: join(values.out, `${stamp} ${config.llm.model}`),
    meta: { label, startedAt: started.toISOString(), commit: commit() },
    previous: [],
    toRun: named,
    lastRun: latestRun(values.out),
  };
}

/** 补跑：读回 dir 里上一次的结果，给了剧本名时只补跑名字含这些字样的。 */
function resume(dir: string) {
  const lastRun: unknown = JSON.parse(readFileSync(join(dir, '结果.json'), 'utf8'));
  const plan = planResume(lastRun, label, commit(), allNames);
  return {
    outDir: dir,
    meta: plan.meta,
    previous: plan.previous,
    toRun: positionals.length === 0 ? plan.rerun : named,
    lastRun,
  };
}

/** out 目录下最近一次的结果文件（目录名以开始时间打头，按名字排最后的即最近的），估积分用；没有时为 null。 */
function latestRun(out: string): unknown {
  try {
    const dirs = readdirSync(out, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort().reverse();
    for (const dir of dirs) {
      try {
        return JSON.parse(readFileSync(join(out, dir, '结果.json'), 'utf8'));
      } catch {
        // 这一次没留下结果文件，往前找
      }
    }
  } catch {
    // 还没跑过
  }
  return null;
}

/** 回放一段剧本，收下 emit 的每一条（带轮次）。管线空闲时跳过剩下的空等。 */
async function replay(segments: ReturnType<typeof parseScript>): Promise<{ observed: Observed[]; errors: string[] }> {
  const observed: Observed[] = [];
  const errors: string[] = [];
  /**
   * 检索指示现在写的字。onError 只给错误本身（如「15 秒没有返回」），不说是哪个依赖；
   * 管线在调 onError 之前先更新检索指示，所以出错那一刻的指示写明了是谁。指示没变时不另发事件，沿用上一条。
   */
  let failing: string | null = null;
  const pipeline = createPipeline({
    llm,
    law: countedLaw,
    gov,
    clock: { now: () => Date.now() },
    emit: (event, round) => {
      observed.push(round ? { event, round } : { event });
      if (event.type === 'status') failing = event.ok ? null : event.reason;
    },
    onError: (error) => {
      const message = failing ?? (error instanceof Error ? error.message : String(error));
      errors.push(message);
      console.error(`  出错：${message}`);
    },
  });
  const start = Date.now();
  /** 跳过的空等累计多少毫秒，后面的转写片段跟着提前。 */
  let skipped = 0;
  for (const segment of segments) {
    if (stopped.quota) break;
    const due = start + segment.atMs / speed - skipped;
    const wait = due - Date.now();
    if (wait > 0) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([new Promise((resolve) => (timer = setTimeout(resolve, wait))), pipeline.idle()]);
      clearTimeout(timer);
      skipped += Math.max(0, due - Date.now());
    }
    pipeline.ingest(segment);
  }
  await pipeline.idle();
  pipeline.close();
  return { observed, errors };
}

function printScenario(result: ScenarioResult, elapsedMs: number) {
  const { rounds, citations, expected } = result;
  for (const r of rounds) {
    console.log(`  第 ${r.id} 轮：问题总结 ${seconds(r.summaryMs)}，法规原文 ${seconds(r.statutesMs)}，结论开始 ${seconds(r.conclusionStartMs)}`);
  }
  console.log(`  引用 ${citations.total} 处：核对通过 ${citations.verified}，未核实 ${citations.unverified}，已失效 ${citations.notInForce}`);
  if (citations.unverifiedCited.length) console.log(`  未核实：${citations.unverifiedCited.join('；')}`);
  const followUps = expected.followUps.filter((f) => f.verdict === 'hit').length;
  const retrieved = expected.statutes.filter((st) => st.retrieved).length;
  console.log(
    `  对照：案由 ${expected.caseTypes.hit ? '✓' : '✗'}，地域 ${expected.region.hit ? '✓' : `✗（${expected.region.shown ?? '无'}）`}，` +
      `追问 ${followUps}/${expected.followUps.length}，法规查到 ${retrieved}/${expected.statutes.length}；用时 ${seconds(elapsedMs)}`,
  );
}

/** 当前代码版本；工作区有没提交的改动时标出来，两次结果比较时知道比的是什么。 */
function commit(): string {
  try {
    const hash = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
    const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim() !== '';
    return dirty ? `${hash}（有未提交的改动）` : hash;
  } catch {
    return '未知';
  }
}
