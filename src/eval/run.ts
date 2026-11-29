/** 整套剧本评测的汇总：三段耗时的分布、虚构引用的总数、和预期对照的命中数。 */
import type { RoundTiming, ScenarioResult } from './measure.ts';

/** 规格 #1 的目标值：连麦者说完后问题总结 3 秒内、法规原文 5 秒内、结论 8 秒内开始输出。 */
export const TARGETS_MS = { summary: 3_000, statutes: 5_000, conclusionStart: 8_000 } as const;
export type Stage = keyof typeof TARGETS_MS;

/** 一段输出在整套剧本所有轮次里的耗时分布（毫秒），按最近秩取分位数；一轮都没有时各项为 null。 */
export interface Distribution {
  targetMs: number;
  count: number;
  p50: number | null;
  p90: number | null;
  max: number | null;
  /** 不超过目标值的轮数。 */
  withinTarget: number;
}

export interface Tally {
  hit: number;
  of: number;
}

export interface RunSummary {
  latency: Record<Stage, Distribution>;
  citations: { total: number; verified: number; notInForce: number; unverified: number; interrupted: number };
  hits: {
    caseTypes: Tally;
    region: Tally;
    followUps: Tally;
    statutesRetrieved: Tally;
    statutesCited: Tally;
  };
}

const STAGE_FIELD: Record<Stage, keyof RoundTiming> = { summary: 'summaryMs', statutes: 'statutesMs', conclusionStart: 'conclusionStartMs' };

export function summarizeRun(results: readonly ScenarioResult[]): RunSummary {
  const sum = (pick: (r: ScenarioResult) => number) => results.reduce((total, r) => total + pick(r), 0);
  const tally = (pick: (r: ScenarioResult) => boolean[]): Tally => {
    const all = results.flatMap(pick);
    return { hit: all.filter(Boolean).length, of: all.length };
  };
  return {
    latency: {
      summary: distribution(results, 'summary'),
      statutes: distribution(results, 'statutes'),
      conclusionStart: distribution(results, 'conclusionStart'),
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

export interface ScoreSection {
  /** 「整套」或剧本名。 */
  title: string;
  rows: ScoreRow[];
}

/** 一次评测的结果文件。 */
export interface RunFile {
  /** 这次用的后端，如「deepseek deepseek-flash · farui · deepseek」，并排比较时当列名。 */
  label: string;
  startedAt: string;
  commit: string;
  summary: RunSummary;
  scorecard: ScoreSection[];
  scenarios: ScenarioResult[];
}

export function buildRunFile(meta: Pick<RunFile, 'label' | 'startedAt' | 'commit'>, results: readonly ScenarioResult[]): RunFile {
  const summary = summarizeRun(results);
  return { ...meta, summary, scorecard: scorecard(summary, results), scenarios: [...results] };
}

const STAGE_NAME: Record<Stage, string> = { summary: '问题总结', statutes: '法规原文', conclusionStart: '结论开始输出' };
export const STAGES: readonly Stage[] = ['summary', 'statutes', 'conclusionStart'];

function scorecard(summary: RunSummary, results: readonly ScenarioResult[]): ScoreSection[] {
  const seconds = (metric: string, ms: number | null): ScoreRow => ({ metric, value: ms === null ? null : ms / 1000, unit: 's' });
  const count = (metric: string, value: number): ScoreRow => ({ metric, value });
  const hits = (metric: string, { hit, of }: Tally): ScoreRow => ({ metric, value: hit, of });
  const suite: ScoreRow[] = [
    ...STAGES.flatMap((stage) => {
      const d = summary.latency[stage];
      const name = STAGE_NAME[stage];
      return [
        seconds(`${name}耗时中位（秒）`, d.p50),
        seconds(`${name}耗时九成分位（秒）`, d.p90),
        seconds(`${name}耗时最长（秒）`, d.max),
        hits(`${name} ${d.targetMs / 1000} 秒内的轮数`, { hit: d.withinTarget, of: d.count }),
      ];
    }),
    count('法条引用（条）', summary.citations.total),
    count('核对通过的引用（条）', summary.citations.verified),
    count('未核实的引用（条）', summary.citations.unverified),
    count('已失效的引用（条）', summary.citations.notInForce),
    count('写到一半中断的结论（版）', summary.citations.interrupted),
    hits('案由命中', summary.hits.caseTypes),
    hits('地域命中', summary.hits.region),
    hits('追问命中', summary.hits.followUps),
    hits('预期法规查到', summary.hits.statutesRetrieved),
    hits('预期法规被结论引用', summary.hits.statutesCited),
  ];
  const perScenario = results.map((result): ScoreSection => {
    const one = summarizeRun([result]);
    return {
      title: result.name,
      rows: [
        ...STAGES.flatMap((stage) => [
          seconds(`${STAGE_NAME[stage]}耗时中位（秒）`, one.latency[stage].p50),
          seconds(`${STAGE_NAME[stage]}耗时最长（秒）`, one.latency[stage].max),
        ]),
        count('法条引用（条）', one.citations.total),
        count('未核实的引用（条）', one.citations.unverified),
        count('已失效的引用（条）', one.citations.notInForce),
        hits('案由命中', one.hits.caseTypes),
        hits('地域命中', one.hits.region),
        hits('追问命中', one.hits.followUps),
        hits('预期法规查到', one.hits.statutesRetrieved),
        hits('预期法规被结论引用', one.hits.statutesCited),
      ],
    };
  });
  return [{ title: '整套', rows: suite }, ...perScenario];
}

/** 一段剧本里某一段输出各轮的耗时，没上屏的轮次不算。 */
export function latencies(result: ScenarioResult, stage: Stage): number[] {
  return result.rounds.flatMap((round) => {
    const ms = round[STAGE_FIELD[stage]];
    return ms === null ? [] : [ms];
  });
}

function distribution(results: readonly ScenarioResult[], stage: Stage): Distribution {
  const targetMs = TARGETS_MS[stage];
  const sorted = results.flatMap((r) => latencies(r, stage)).toSorted((a, b) => a - b);
  const rank = (p: number) => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)] ?? null;
  return {
    targetMs,
    count: sorted.length,
    p50: rank(0.5),
    p90: rank(0.9),
    max: sorted.at(-1) ?? null,
    withinTarget: sorted.filter((ms) => ms <= targetMs).length,
  };
}
