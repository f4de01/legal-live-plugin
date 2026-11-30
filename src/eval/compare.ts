/**
 * 两次评测结果并排比较：读两份结果文件的记分表，整套和每段剧本各一张表，指标一行一项，后一次比前一次的变化另起一列。
 * 两次的剧本相同时只读记分表（见 ScoreRow）和列名用的几项，结果文件的其余字段改了格式也比得了。
 * 剧本不同时（如只重跑了几段）只比两边都有的剧本，整套一节读逐段结果（scenarios）按这几段在两边各自重算。
 */
import { isRecord } from '../json.ts';
import type { ScenarioResult } from './measure.ts';
import { buildRunFile, isScenarioResult, SUITE_TITLE, type RunFile, type ScoreRow, type ScoreSection } from './run.ts';

/** 结果文件里并排比较要用的部分。 */
type ComparedRun = Pick<RunFile, 'label' | 'commit' | 'startedAt' | 'scorecard'> & { scenarios: ScenarioResult[] };

export function compareRuns(before: unknown, after: unknown): string {
  let older = readRun(before, '前一份');
  let newer = readRun(after, '后一份');
  const lines = [`# 评测对比：${columnName(older)} → ${columnName(newer)}`, ''];
  const olderNames = scenarioNames(older);
  const newerNames = scenarioNames(newer);
  const common = olderNames.filter((name) => newerNames.includes(name));
  const onlyOlder = olderNames.filter((name) => !newerNames.includes(name));
  const onlyNewer = newerNames.filter((name) => !olderNames.includes(name));
  if (onlyOlder.length > 0 || onlyNewer.length > 0) {
    if (common.length === 0) throw new Error('两次没有共同的剧本，无从比较');
    lines.push(`只比两次都有的 ${common.length} 段剧本：${common.join('、')}；${SUITE_TITLE}按这几段在两边各自重算。`, '');
    if (onlyOlder.length > 0) lines.push(`- 只有前一次有：${onlyOlder.join('、')}`);
    if (onlyNewer.length > 0) lines.push(`- 只有后一次有：${onlyNewer.join('、')}`);
    lines.push('');
    older = restrictTo(older, common, '前一份');
    newer = restrictTo(newer, common, '后一份');
  }
  const titles = [...new Set([...older.scorecard, ...newer.scorecard].map((s) => s.title))];
  for (const title of titles) {
    const olderRows = older.scorecard.find((s) => s.title === title)?.rows ?? [];
    const newerRows = newer.scorecard.find((s) => s.title === title)?.rows ?? [];
    const metrics = [...new Set([...olderRows, ...newerRows].map((r) => r.metric))];
    lines.push(`## ${title}`, '', `| 指标 | ${columnName(older)} | ${columnName(newer)} | 变化 |`, '| --- | --- | --- | --- |');
    for (const metric of metrics) {
      const was = olderRows.find((r) => r.metric === metric);
      const now = newerRows.find((r) => r.metric === metric);
      lines.push(`| ${metric} | ${cell(was)} | ${cell(now)} | ${change(was, now)} |`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

function scenarioNames(run: ComparedRun): string[] {
  return run.scorecard.map((s) => s.title).filter((title) => title !== SUITE_TITLE);
}

/** 只留下给定的剧本，整套一节用这几段的逐段结果重算：拿几段的合计去比全部的合计，变化说明不了什么。 */
function restrictTo(run: ComparedRun, names: readonly string[], what: string): ComparedRun {
  const scenarios = names.map((name) => {
    const found = run.scenarios.find((s) => s.name === name);
    if (!found) throw new Error(`${what}文件缺剧本「${name}」的逐段结果（scenarios），按共同剧本重算不了${SUITE_TITLE}`);
    return found;
  });
  const suite = buildRunFile(run, scenarios).scorecard.filter((s) => s.title === SUITE_TITLE);
  return { ...run, scenarios, scorecard: [...suite, ...run.scorecard.filter((s) => names.includes(s.title))] };
}

/** 后端加代码版本和开始的日期时刻：只改了提示词时后端一样，靠后两项分清。 */
function columnName(run: ComparedRun): string {
  const at = run.startedAt.slice(0, 16).replace('T', ' ');
  return `${run.label}（${[run.commit, at].filter(Boolean).join('，')}）`;
}

function formatValue(row: ScoreRow, value: number): string {
  return row.unit === 's' ? value.toFixed(1) : String(value);
}

function cell(row: ScoreRow | undefined): string {
  if (!row || row.value === null) return '—';
  const shown = formatValue(row, row.value);
  return row.of === undefined ? shown : `${shown}/${row.of}`;
}

/** 命中数只在分母相同时比：分母变了（剧本改了预期、轮数不同）时，差值说明不了变好还是变坏。 */
function change(was: ScoreRow | undefined, now: ScoreRow | undefined): string {
  if (!was || !now || was.value === null || now.value === null || was.of !== now.of) return '—';
  const delta = now.value - was.value;
  const shown = formatValue(now, delta);
  return delta > 0 ? `+${shown}` : shown;
}

/** 结果文件是自己写的，但可能是旧版本或别的文件，照外部 JSON 校验：认不出的行丢掉，没有标签或记分表的整份报错。 */
function readRun(value: unknown, what: string): ComparedRun {
  if (!isRecord(value) || typeof value.label !== 'string' || !Array.isArray(value.scorecard)) {
    throw new Error(`${what}文件不是评测结果（缺 label 或 scorecard）`);
  }
  const scorecard = value.scorecard.flatMap((section): ScoreSection[] => {
    if (!isRecord(section) || typeof section.title !== 'string' || !Array.isArray(section.rows)) return [];
    return [{ title: section.title, rows: section.rows.flatMap(readRow) }];
  });
  const text = (field: unknown) => (typeof field === 'string' ? field : '');
  const scenarios = Array.isArray(value.scenarios) ? value.scenarios.filter(isScenarioResult) : [];
  return { label: value.label, commit: text(value.commit), startedAt: text(value.startedAt), scorecard, scenarios };
}

function readRow(row: unknown): ScoreRow[] {
  if (!isRecord(row) || typeof row.metric !== 'string') return [];
  const value = typeof row.value === 'number' ? row.value : null;
  return [
    {
      metric: row.metric,
      value,
      ...(row.unit === 's' ? { unit: 's' as const } : {}),
      ...(typeof row.of === 'number' ? { of: row.of } : {}),
    },
  ];
}
