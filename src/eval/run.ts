/** 整套剧本评测的汇总：三段耗时的分布、虚构引用的总数、和预期对照的命中数；以及一次评测的结果文件和记分表。 */
import { isRecord } from '../json.ts';
import type { CitationTally, RoundTiming, ScenarioResult } from './measure.ts';

/**
 * 三段式输出，评测各算一段耗时。目标值来自规格 #1：连麦者说完后问题总结和追问 3 秒内、法规原文 5 秒内、结论 8 秒内开始输出。
 * 加一段只改这里。
 */
export const STAGE_INFO = {
  summary: { name: '问题总结和追问', field: 'summaryMs', targetMs: 3_000 },
  statutes: { name: '法规原文', field: 'statutesMs', targetMs: 5_000 },
  conclusionStart: { name: '结论开始输出', field: 'conclusionStartMs', targetMs: 8_000 },
} as const satisfies Record<string, { name: string; field: keyof RoundTiming; targetMs: number }>;
export type Stage = keyof typeof STAGE_INFO;
export const STAGES: readonly Stage[] = ['summary', 'statutes', 'conclusionStart'];

/** 毫秒写成「2.5 秒」，没有时写「—」。 */
export function secondsText(ms: number | null): string {
  return ms === null ? '—' : `${(ms / 1000).toFixed(1)} 秒`;
}

/**
 * 一段输出在整套剧本所有轮次里的耗时分布（毫秒）。分位数按最近秩，只在上了屏的轮次里取；一轮都没上屏时为 null。
 * missed 是没上屏、之后也没有更新的一轮补上的轮次（如法律检索超时，副屏上一直是旧的），算没达标；
 * 被更新一轮抢先上屏而丢掉的不算：律师看到的是更新的那版。
 */
export interface Distribution {
  targetMs: number;
  count: number;
  missed: number;
  p50: number | null;
  p90: number | null;
  max: number | null;
  /** 上了屏且不超过目标值的轮数；达标率的分母是 count + missed。 */
  withinTarget: number;
}

export interface Tally {
  hit: number;
  of: number;
}

export interface RunSummary {
  latency: Record<Stage, Distribution>;
  citations: Omit<CitationTally, 'unverifiedCited'>;
  hits: {
    caseTypes: Tally;
    region: Tally;
    followUps: Tally;
    statutesRetrieved: Tally;
    statutesCited: Tally;
  };
}

export function summarizeRun(results: readonly ScenarioResult[]): RunSummary {
  const sum = (pick: (r: ScenarioResult) => number) => results.reduce((total, r) => total + pick(r), 0);
  const tally = (pick: (r: ScenarioResult) => boolean[]): Tally => {
    const all = results.flatMap(pick);
    return { hit: all.filter(Boolean).length, of: all.length };
  };
  const rounds = results.map((r) => r.rounds);
  return {
    latency: {
      summary: distribution(rounds, 'summary'),
      statutes: distribution(rounds, 'statutes'),
      conclusionStart: distribution(rounds, 'conclusionStart'),
    },
    citations: {
      total: sum((r) => r.citations.total),
      verified: sum((r) => r.citations.verified),
      notInForce: sum((r) => r.citations.notInForce),
      unverified: sum((r) => r.citations.unverified),
      interrupted: sum((r) => r.citations.interrupted),
    },
    hits: {
      caseTypes: tally((r) => [r.expected.caseTypes.hit]),
      region: tally((r) => [r.expected.region.hit]),
      followUps: tally((r) => r.expected.followUps.map((f) => f.verdict === 'hit')),
      statutesRetrieved: tally((r) => r.expected.statutes.map((s) => s.retrieved)),
      statutesCited: tally((r) => r.expected.statutes.map((s) => s.cited)),
    },
  };
}

/**
 * 记分表的一行：秒数带一位小数（unit 为 's'）；条数、轮数是整数；命中写成 value/of。值没有时为 null（如一轮都没上屏）。
 * 并排比较只读记分表，不读别的字段，结果文件的其余部分改了格式也比得了。
 */
export interface ScoreRow {
  metric: string;
  value: number | null;
  unit?: 's';
  of?: number;
}

/** 记分表里整套那一节的标题；其余各节以剧本名为标题。 */
export const SUITE_TITLE = '整套';

export interface ScoreSection {
  /** 「整套」或剧本名。 */
  title: string;
  rows: ScoreRow[];
}

/** 一次评测的结果文件。 */
export interface RunFile {
  /** 这次用的后端，如「deepseek deepseek-flash · 法规 farui · 政府网站 deepseek」。 */
  label: string;
  startedAt: string;
  /** 代码版本；改提示词前后 label 一样，并排比较时靠它和开始时间分清是哪一次。 */
  commit: string;
  summary: RunSummary;
  scorecard: ScoreSection[];
  scenarios: ScenarioResult[];
}

export function buildRunFile(meta: RunMeta, results: readonly ScenarioResult[]): RunFile {
  const summary = summarizeRun(results);
  return { ...meta, summary, scorecard: scorecard(summary, results), scenarios: [...results] };
}

type RunMeta = Pick<RunFile, 'label' | 'startedAt' | 'commit'>;

/**
 * 补跑（如法睿积分用尽、中途停下之后）：读回上一次的结果文件，挑出没跑到的和出过错的剧本。
 * 不用知道这次的后端，读配置之前就能算出要跑哪几段、报预估；last 是上一次的标签、开始时间和代码版本，交给 resumeMeta。
 */
export function planResume(previous: unknown, names: readonly string[]): { last: RunMeta; previous: ScenarioResult[]; rerun: string[] } {
  if (!isRecord(previous) || typeof previous.label !== 'string' || typeof previous.startedAt !== 'string' || !Array.isArray(previous.scenarios)) {
    throw new Error('要补跑的文件不是评测结果（缺 label、startedAt 或 scenarios）');
  }
  const scenarios = previous.scenarios.filter(isScenarioResult).filter((s) => names.includes(s.name));
  return {
    last: { label: previous.label, startedAt: previous.startedAt, commit: typeof previous.commit === 'string' ? previous.commit : '未知' },
    previous: scenarios,
    rerun: names.filter((name) => !scenarios.some((s) => s.name === name && s.errors.length === 0)),
  };
}

/** 补跑写回的结果头：后端不同的两次不能合在一份结果里。开始时间沿用上一次，代码版本不同时两个都记下。 */
export function resumeMeta(last: RunMeta, label: string, commit: string): RunMeta {
  if (last.label !== label) throw new Error(`上一次用的后端是「${last.label}」，这次是「${label}」，不能合在一份结果里`);
  return { label, startedAt: last.startedAt, commit: last.commit === commit ? commit : `${last.commit}，补跑 ${commit}` };
}

/** 法睿每次检索扣的积分；成本说明见 docs/评测.md。 */
export const POINTS_PER_SEARCH = 10;
/** 没有实测数时，每段剧本按这么多次法规检索估。 */
export const SEARCHES_PER_SCENARIO = 30;

/**
 * 开跑前的把关：不给剧本名（跑整套，或 --into 补跑上一次没跑完的全部）又没加 --all 时不跑，只报预估；
 * 其余照跑，message 是开跑前打印的预估。没有要跑的剧本时不花积分，也不拦。
 * 每段的检索次数取 lastRun（最近一次的结果文件）里记的实测数，没记的按 SEARCHES_PER_SCENARIO 估。
 */
export function admitRun(toRun: readonly string[], options: { byName: boolean; all: boolean }, lastRun: unknown): { go: boolean; message: string } {
  const measured = new Map<string, number>();
  if (isRecord(lastRun) && Array.isArray(lastRun.scenarios)) {
    for (const s of lastRun.scenarios.filter(isScenarioResult)) {
      if (typeof s.lawSearches === 'number') measured.set(s.name, s.lawSearches);
    }
  }
  const searches = toRun.reduce((total, name) => total + (measured.get(name) ?? SEARCHES_PER_SCENARIO), 0);
  const estimate = `${toRun.length} 段剧本，约 ${searches} 次法规检索、约 ${searches * POINTS_PER_SEARCH} 积分`;
  if (!options.byName && !options.all && toRun.length > 0) {
    return { go: false, message: `${estimate}。\n确认要跑整套就加 --all：npm run eval -- --all` };
  }
  return { go: true, message: `预估：${estimate}` };
}

/** 补跑的结果插回上一次的，按剧本顺序排；同名的取补跑的，没补跑的（包括出过错的）原样留着。 */
export function mergeScenarios(previous: readonly ScenarioResult[], fresh: readonly ScenarioResult[], names: readonly string[]): ScenarioResult[] {
  return names.flatMap((name) => {
    const result = fresh.find((s) => s.name === name) ?? previous.find((s) => s.name === name);
    return result ? [result] : [];
  });
}

/** 结果文件是本工具自己写的，只防拿错文件：看得出是一段剧本的结果就收下。 */
export function isScenarioResult(value: unknown): value is ScenarioResult {
  return (
    isRecord(value) &&
    typeof value.name === 'string' &&
    Array.isArray(value.rounds) &&
    Array.isArray(value.errors) &&
    isRecord(value.citations) &&
    isRecord(value.expected) &&
    isRecord(value.screen)
  );
}

function scorecard(summary: RunSummary, results: readonly ScenarioResult[]): ScoreSection[] {
  const seconds = (metric: string, ms: number | null): ScoreRow => ({ metric, value: ms === null ? null : ms / 1000, unit: 's' });
  const count = (metric: string, value: number): ScoreRow => ({ metric, value });
  const hits = (metric: string, { hit, of }: Tally): ScoreRow => ({ metric, value: hit, of });
  const suite: ScoreRow[] = [
    ...STAGES.flatMap((stage) => {
      const d = summary.latency[stage];
      const { name } = STAGE_INFO[stage];
      return [
        seconds(`${name}耗时中位（秒）`, d.p50),
        seconds(`${name}耗时九成分位（秒）`, d.p90),
        seconds(`${name}耗时最长（秒）`, d.max),
        hits(`${name} ${d.targetMs / 1000} 秒内的轮数`, { hit: d.withinTarget, of: d.count + d.missed }),
      ];
    }),
    count('法条引用（处，按版计）', summary.citations.total),
    count('核对通过的引用（处）', summary.citations.verified),
    count('未核实的引用（处）', summary.citations.unverified),
    count('已失效的引用（处）', summary.citations.notInForce),
    count('写到一半中断的结论（版）', summary.citations.interrupted),
    hits('案由命中', summary.hits.caseTypes),
    hits('地域命中', summary.hits.region),
    hits('追问命中', summary.hits.followUps),
    hits('预期法规查到', summary.hits.statutesRetrieved),
    hits('预期法规被结论引用', summary.hits.statutesCited),
  ];
  const perScenario = results.map((result): ScoreSection => {
    const own = summarizeRun([result]);
    return {
      title: result.name,
      rows: [
        ...STAGES.flatMap((stage) => [
          seconds(`${STAGE_INFO[stage].name}耗时中位（秒）`, own.latency[stage].p50),
          seconds(`${STAGE_INFO[stage].name}耗时最长（秒）`, own.latency[stage].max),
        ]),
        count('法条引用（处，按版计）', own.citations.total),
        count('未核实的引用（处）', own.citations.unverified),
        count('已失效的引用（处）', own.citations.notInForce),
        hits('案由命中', own.hits.caseTypes),
        hits('地域命中', own.hits.region),
        hits('追问命中', own.hits.followUps),
        hits('预期法规查到', own.hits.statutesRetrieved),
        hits('预期法规被结论引用', own.hits.statutesCited),
      ],
    };
  });
  return [{ title: SUITE_TITLE, rows: suite }, ...perScenario];
}

/**
 * 一段输出的耗时分布。each 是各段剧本（实时直播时只有一段）的轮次，「没上屏」只在同一段里往后看。
 * 评测汇总和 live 退出时报的耗时共用。
 */
export function distribution(each: readonly (readonly RoundTiming[])[], stage: Stage): Distribution {
  const { field, targetMs } = STAGE_INFO[stage];
  const shown: number[] = [];
  let missed = 0;
  for (const rounds of each) {
    rounds.forEach((round, i) => {
      const ms = round[field];
      if (ms !== null) shown.push(ms);
      // 问题总结出来了才编轮次号，没有问题总结的轮次是重新查，不算没出来
      else if (stage === 'summary') return;
      // 连麦者还没说出法律问题的一轮本来就不检索、不写结论
      else if (round.noLegalQuestion) return;
      // 之后的轮次都没让这一段上屏：这一轮的结果没有被谁取代，是没出来
      else if (rounds.slice(i + 1).every((later) => later[field] === null)) missed += 1;
    });
  }
  return { targetMs, ...spread(shown), missed, withinTarget: shown.filter((ms) => ms <= targetMs).length };
}

/** 一组毫秒数的条数、中位、九成分位、最长；分位数按最近秩，没有数时为 null。 */
export function spread(values: readonly number[]): { count: number; p50: number | null; p90: number | null; max: number | null } {
  const sorted = values.toSorted((a, b) => a - b);
  const rank = (p: number) => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)] ?? null;
  return { count: sorted.length, p50: rank(0.5), p90: rank(0.9), max: sorted.at(-1) ?? null };
}
