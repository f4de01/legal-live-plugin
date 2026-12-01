/**
 * 评测报告：一次评测的结果写成律师读的 Markdown。开头是汇总和一张打分表，后面每段剧本一节：
 * 副屏最后给出的问题总结、出现过的追问、法规原文和结论，与预期的对照，各轮耗时，和这一段的打分栏。
 */
import { countSearches, type ScenarioResult } from './measure.ts';
import { secondsText as seconds, STAGE_INFO, STAGES, type RunFile } from './run.ts';

const CHECK_LABEL = { verified: '核对通过', 'not-in-force': '已失效', unverified: '未核实' } as const;
const FOLLOW_UP_LABEL = { hit: '✓ 系统先提出', 'lawyer-first': '△ 律师先问了', missing: '✗ 没出现' } as const;

const yes = (hit: boolean) => (hit ? '✓' : '✗');

const searchesLine = ({ real, reused }: { real: number; reused: number }) =>
  `法规检索：真检索 ${real} 次，沿用 ${reused} 次（检索词和地域与这一位之前某次成功的检索相同时沿用，不再检索）。`;

export function renderReport(run: RunFile): string {
  const { summary } = run;
  const lines: string[] = [
    '# 评测报告',
    '',
    `- 后端：${run.label}`,
    `- 开始时间：${run.startedAt}`,
    `- 代码版本：${run.commit}`,
    `- 剧本：${run.scenarios.length} 段`,
    '',
    '## 汇总',
    '',
    '### 耗时：从连麦者那句话说完到上副屏',
    '',
    '| 段 | 目标 | 上屏轮数 | 没上屏 | 中位 | 九成分位 | 最长 | 达标 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...STAGES.map((stage) => {
      const d = summary.latency[stage];
      return `| ${STAGE_INFO[stage].name} | ${d.targetMs / 1000} 秒 | ${d.count} | ${d.missed} | ${seconds(d.p50)} | ${seconds(d.p90)} | ${seconds(d.max)} | ${d.withinTarget}/${d.count + d.missed} |`;
    }),
    '',
    '一轮从它所依据的对话里最后一句实质更新说完算起。上一轮还在做时连麦者接着说的几句并成一轮，只从最后一句算，前面几句多等的不计。',
    '「没上屏」是出错或超时、之后也没有更新的一轮补上的，算没达标；被更新的一轮抢先上屏而丢掉的不算。中位、九成分位和最长只在上了屏的轮次里算。',
    '',
    '### 结论里的法条引用',
    '',
    `共 ${summary.citations.total} 处：核对通过 ${summary.citations.verified}，**未核实（可能虚构）${summary.citations.unverified}**，已失效 ${summary.citations.notInForce}。` +
      (summary.citations.interrupted ? `另有 ${summary.citations.interrupted} 版结论写到一半中断。` : ''),
    '',
    '按版计：每一版写完的结论（含写到一半中断的）都算一遍，同一处引用在几版结论里出现就计几次；被新一轮取代、没写完就不再上屏的结论不算。下面按剧本列出未核实的引用，去掉重复。',
    '',
    ...run.scenarios
      .filter((s) => s.citations.unverified > 0)
      .map((s) => `- ${s.name}：${[...new Set(s.citations.unverifiedCited)].join('；')}（共 ${s.citations.unverified} 次）`),
    '',
    '### 与剧本预期的对照',
    '',
    `案由 ${summary.hits.caseTypes.hit}/${summary.hits.caseTypes.of}，地域 ${summary.hits.region.hit}/${summary.hits.region.of}，` +
      `关键追问系统先提出 ${summary.hits.followUps.hit}/${summary.hits.followUps.of}，` +
      `核心法规查到 ${summary.hits.statutesRetrieved.hit}/${summary.hits.statutesRetrieved.of}、被结论引用 ${summary.hits.statutesCited.hit}/${summary.hits.statutesCited.of}。`,
    '',
    '追问是否命中由程序按字面相近判断，可能误判；每段下面列着副屏出现过的全部追问，请以律师的判断为准。',
    '',
    '## 律师打分',
    '',
    '请抽查几段剧本，读每段下面副屏给出的内容，按 1～5 分打分（5 分是可以直接照着说，1 分是没法用），填在这张表里或每段末尾。',
    '',
    '| 剧本 | 问题总结和追问 | 结论和分析 | 备注 |',
    '| --- | --- | --- | --- |',
    ...run.scenarios.map((s) => `| ${s.name} |  |  |  |`),
    '',
    ...run.scenarios.flatMap((s, i) => renderScenario(s, i + 1)),
  ];
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

function renderScenario(s: ScenarioResult, index: number): string[] {
  const { screen, expected } = s;
  const quote = (text: string) => text.split(/\r?\n/).map((line) => `> ${line}`);
  return [
    `## ${index}. ${s.name}`,
    '',
    `情况：${s.situations.join('、')}`,
    '',
    '### 副屏给出的内容',
    '',
    screen.summary
      ? `**问题总结**（${screen.summary.caseType || '案由未定'}，地域：${screen.summary.regionLabel}）：${screen.summary.gist}`
      : '**问题总结**：一版都没出',
    '',
    ...(screen.summary?.facts.length ? ['已知事实：', ...screen.summary.facts.map((f) => `- ${f}`), ''] : []),
    ...(screen.followUps.length ? ['出现过的追问：', ...screen.followUps.map((q, i) => `${i + 1}. ${q}`)] : ['出现过的追问：无']),
    '',
    ...(screen.statutes.length ? ['最后一版法规原文：', ...screen.statutes.map((t) => `- ${t}`)] : ['最后一版法规原文：未查到权威依据']),
    '',
    ...(screen.conclusion
      ? [
          `最后一版结论${screen.conclusion.interrupted ? '（没写完：大模型后端中途出错）' : ''}：`,
          '',
          ...quote(screen.conclusion.text),
          '',
          screen.conclusion.citations.length
            ? `引用核对：${screen.conclusion.citations.map((c) => `${c.cited}（${CHECK_LABEL[c.check]}）`).join('；')}`
            : '引用核对：结论里没有法条引用',
        ]
      : ['最后一版结论：没写出来']),
    '',
    '### 与预期对照',
    '',
    `- 案由 ${yes(expected.caseTypes.hit)}：预期 ${expected.caseTypes.expected.join(' → ')}，副屏 ${expected.caseTypes.shown.join(' → ') || '无'}`,
    `- 地域 ${yes(expected.region.hit)}：预期 ${expected.region.expected}，副屏 ${expected.region.shown ?? '无'}`,
    '- 关键追问：',
    ...expected.followUps.map((f) => `  - ${FOLLOW_UP_LABEL[f.verdict]}：${f.expected}${f.shown ? `（副屏：${f.shown}）` : ''}`),
    '- 核心法规：',
    ...expected.statutes.map((st) => `  - ${st.expected}：查到 ${yes(st.retrieved)}，结论引用 ${yes(st.cited)}`),
    '',
    `### 耗时（共 ${s.rounds.length} 轮）`,
    '',
    '| 轮 | 问题总结和追问 | 法规原文 | 结论开始输出 | 结论写完 |',
    '| --- | --- | --- | --- | --- |',
    ...s.rounds.map((r) =>
      r.noLegalQuestion
        ? `| ${r.id} | ${seconds(r.summaryMs)} | 还没有法律问题 | 不写 | 不写 |`
        : `| ${r.id} | ${seconds(r.summaryMs)} | ${seconds(r.statutesMs)} | ${seconds(r.conclusionStartMs)} | ${seconds(r.conclusionDoneMs)} |`,
    ),
    '',
    '「—」是这一段没上屏：被新一轮取代，或出了错；重新查的轮次不重做问题总结。「还没有法律问题」的一轮只出问题总结，不检索、不写结论。',
    '',
    ...(s.searches ? [searchesLine(countSearches(s.searches)), ''] : []),
    ...(s.errors.length ? [`### 出错（${s.errors.length} 次）`, '', ...s.errors.map((e) => `- ${e}`), ''] : []),
    '### 律师打分',
    '',
    '- 问题总结和追问：　/5',
    '- 结论和分析：　/5',
    '- 备注：',
    '',
  ];
}
