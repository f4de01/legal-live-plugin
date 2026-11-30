/**
 * 两次评测结果并排比较：读两份结果文件的记分表，整套和每段剧本各一张表，指标一行一项，后一次比前一次的变化另起一列。
 * 只读记分表（见 ScoreRow）和列名用的几项，结果文件的其余字段改了格式也比得了。
 */
import { isRecord } from '../json.ts';
import type { RunFile, ScoreRow, ScoreSection } from './run.ts';

/** 结果文件里并排比较要用的部分。 */
type ComparedRun = Pick<RunFile, 'label' | 'commit' | 'startedAt' | 'scorecard'>;

export function compareRuns(before: unknown, after: unknown): string {
  const older = readRun(before, '前一份');
  const newer = readRun(after, '后一份');
  const titles = [...new Set([...older.scorecard, ...newer.scorecard].map((s) => s.title))];
  const lines = [`# 评测对比：${columnName(older)} → ${columnName(newer)}`, ''];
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
  return { label: value.label, commit: text(value.commit), startedAt: text(value.startedAt), scorecard };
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
