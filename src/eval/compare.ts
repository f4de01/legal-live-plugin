/**
 * 两次评测结果并排比较：读两份结果文件的记分表，整套和每段剧本各一张表，指标一行一项，后一次比前一次的变化另起一列。
 * 只读记分表（见 ScoreRow），结果文件的其余字段改了格式也比得了。
 */
import { isRecord } from '../json.ts';
import type { ScoreRow, ScoreSection } from './run.ts';

interface Readable {
  label: string;
  scorecard: ScoreSection[];
}

export function compareRuns(before: unknown, after: unknown): string {
  const a = readRun(before, '前一份');
  const b = readRun(after, '后一份');
  const titles = [...new Set([...a.scorecard, ...b.scorecard].map((s) => s.title))];
  const lines = [`# 评测对比：${a.label} → ${b.label}`, ''];
  for (const title of titles) {
    const rowsA = a.scorecard.find((s) => s.title === title)?.rows ?? [];
    const rowsB = b.scorecard.find((s) => s.title === title)?.rows ?? [];
    const metrics = [...new Set([...rowsA, ...rowsB].map((r) => r.metric))];
    lines.push(`## ${title}`, '', `| 指标 | ${a.label} | ${b.label} | 变化 |`, '| --- | --- | --- | --- |');
    for (const metric of metrics) {
      const x = rowsA.find((r) => r.metric === metric);
      const y = rowsB.find((r) => r.metric === metric);
      lines.push(`| ${metric} | ${cell(x)} | ${cell(y)} | ${change(x, y)} |`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

function number(row: ScoreRow, value: number): string {
  return row.unit === 's' ? value.toFixed(1) : String(value);
}

function cell(row: ScoreRow | undefined): string {
  if (!row || row.value === null) return '—';
  const shown = number(row, row.value);
  return row.of === undefined ? shown : `${shown}/${row.of}`;
}

function change(x: ScoreRow | undefined, y: ScoreRow | undefined): string {
  if (!x || !y || x.value === null || y.value === null) return '—';
  const delta = y.value - x.value;
  const shown = number(y, delta);
  return delta > 0 ? `+${shown}` : shown;
}

/** 结果文件是自己写的，但可能是旧版本或别的文件，照外部 JSON 校验：认不出的行丢掉，没有标签或记分表的整份报错。 */
function readRun(value: unknown, what: string): Readable {
  if (!isRecord(value) || typeof value.label !== 'string' || !Array.isArray(value.scorecard)) {
    throw new Error(`${what}文件不是评测结果（缺 label 或 scorecard）`);
  }
  const scorecard = value.scorecard.flatMap((section): ScoreSection[] => {
    if (!isRecord(section) || typeof section.title !== 'string' || !Array.isArray(section.rows)) return [];
    return [{ title: section.title, rows: section.rows.flatMap(readRow) }];
  });
  return { label: value.label, scorecard };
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
