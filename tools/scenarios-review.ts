/**
 * 从 scenarios/*.txt 生成给律师审阅的剧本集（docs/剧本律师审阅.md）：一览表，再按案由列出每段的对话和预期。
 * 剧本是唯一来源；审阅稿只由这里生成，不手改、不手抄。
 *
 *   npm run scenarios:review            重新生成
 *   npm run scenarios:review -- --check  只比较，审阅稿和剧本对不上时失败（npm run check 里跑）
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { CASE_TYPES, parseExpectations, type ScriptExpectations } from '../src/script/expectations.ts';
import { parseScript } from '../src/script/parse.ts';
import type { TranscriptSegment } from '../src/pipeline/types.ts';

const DIR = 'scenarios';
const OUT = 'docs/剧本律师审阅.md';

const { values } = parseArgs({ options: { check: { type: 'boolean', default: false } } });

interface Scenario {
  name: string;
  /** 剧本第一行注释：这段讲什么。 */
  title: string;
  segments: TranscriptSegment[];
  expectations: ScriptExpectations;
}

const scenarios: Scenario[] = readdirSync(DIR)
  .filter((file) => file.endsWith('.txt'))
  .map((file) => {
    const text = readFileSync(join(DIR, file), 'utf8');
    const firstLine = text.trim().split(/\r?\n/)[0] ?? '';
    return {
      name: file.replace(/\.txt$/, ''),
      title: firstLine.startsWith('#') ? firstLine.replace(/^#\s*/, '') : '',
      segments: parseScript(text, file),
      expectations: parseExpectations(text, file),
    };
  })
  // 一览表和正文同一个顺序：先按第一个案由（问题总结里列案由的顺序），再按文件名
  .toSorted(
    (a, b) =>
      CASE_TYPES.indexOf(a.expectations.caseTypes[0] ?? '劳动争议') - CASE_TYPES.indexOf(b.expectations.caseTypes[0] ?? '劳动争议') ||
      a.name.localeCompare(b.name, 'zh'),
  );

const clock = (atMs: number): string => {
  const seconds = Math.round(atMs / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
};
const duration = (s: Scenario): string => clock(s.segments.at(-1)?.atMs ?? 0).replace(/^0/, '');
const statute = ({ lawName, article }: { lawName: string; article: string }): string =>
  `《${lawName}》${article || '（条号待定）'}`;

const lines = [
  '# 模拟连麦剧本集',
  '',
  `<!-- 由 npm run scenarios:review 从 ${DIR}/ 生成，不要手改：改剧本后重跑。 -->`,
  '',
  `${scenarios.length} 段人造的连麦对话，用来反复评测系统听完一段话后给的案由、地域、追问和法规准不准。格式和预期的含义见 ${DIR}/README.md。`,
  '',
  '## 一览',
  '',
  '| 剧本 | 时长 | 案由 | 地域 | 情况 |',
  '| --- | --- | --- | --- | --- |',
  ...scenarios.map(
    (s) =>
      `| ${s.name} | ${duration(s)} | ${s.expectations.caseTypes.join(' → ')} | ${s.expectations.region} | ${s.expectations.situations.join('、')} |`,
  ),
];

// 按第一个案由分组，组的先后按问题总结里列案由的顺序
for (const caseType of CASE_TYPES) {
  const group = scenarios.filter((s) => s.expectations.caseTypes[0] === caseType);
  if (group.length === 0) continue;
  lines.push('', `## ${caseType}`);
  for (const s of group) {
    const e = s.expectations;
    lines.push(
      '',
      `### ${s.name}（${duration(s)}）`,
      '',
      s.title,
      '',
      ...s.segments.map((segment) => `- ${clock(segment.atMs)} ${segment.speaker}：${segment.text}`),
      '',
      '**预期**',
      '',
      `- 案由：${e.caseTypes.join(' → ')}。地域：${e.region}。`,
      `- 关键追问：${e.followUps.join('；')}。`,
      `- 核心法规：${e.statutes.map(statute).join('；')}。`,
    );
  }
}
const markdown = `${lines.join('\n')}\n`;

if (values.check) {
  let current = '';
  try {
    current = readFileSync(OUT, 'utf8').replace(/\r\n/g, '\n');
  } catch {
    // 没有文件，按过时处理
  }
  if (current !== markdown) {
    console.error(`${OUT} 和 ${DIR}/ 里的剧本对不上，跑 npm run scenarios:review 重新生成`);
    process.exit(1);
  }
  console.log(`${OUT} 和剧本一致`);
} else {
  writeFileSync(OUT, markdown);
  console.log(`已生成 ${OUT}：${scenarios.length} 段`);
}
