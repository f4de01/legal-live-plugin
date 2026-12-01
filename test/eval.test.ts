import { describe, expect, it } from 'vitest';
import { measureScenario, type Observed, type ScenarioResult } from '../src/eval/measure.ts';
import { compareRuns } from '../src/eval/compare.ts';
import { admitRun, buildRunFile, mergeScenarios, planResume, resumeMeta, summarizeRun } from '../src/eval/run.ts';
import { evaluateScenario } from '../src/eval/replay.ts';
import { renderReport } from '../src/eval/report.ts';
import type { Statute } from '../src/law/search.ts';
import type { CaseSummary, Citation, RoundInfo, Speaker } from '../src/pipeline/types.ts';
import type { ScriptExpectations } from '../src/script/expectations.ts';

const 劳动合同法第四十七条: Statute = {
  lawName: '中华人民共和国劳动合同法',
  article: '第四十七条',
  text: '经济补偿按劳动者在本单位工作的年限……',
  validity: '现行有效',
  inForce: true,
  level: '法律',
};

const 辞退: CaseSummary = { gist: '被公司口头辞退', facts: ['干了三年'], caseType: '劳动争议', region: null };

const 预期: ScriptExpectations = {
  situations: ['口语化'],
  caseTypes: ['劳动争议'],
  region: '全国',
  followUps: ['有没有签书面劳动合同'],
  statutes: [{ lawName: '中华人民共和国劳动合同法', article: '第四十七条' }],
};

function said(at: number, speaker: Speaker, text: string): Observed {
  return { event: { type: 'transcript', at, segment: { id: `${speaker}@${at}`, speaker, atMs: at, text, final: true } } };
}
function summary(at: number, round: RoundInfo, followUps: string[] = [], s: CaseSummary = 辞退, regionLabel = '全国'): Observed {
  return { event: { type: 'summary', at, summary: s, regionLabel, followUps }, round };
}
function statutes(at: number, round: RoundInfo, list: Statute[] = [劳动合同法第四十七条]): Observed {
  return { event: { type: 'statutes', at, statutes: list }, round };
}
function writing(at: number, round: RoundInfo, text = '可以'): Observed {
  return { event: { type: 'conclusion', at, text, done: false }, round };
}
function done(at: number, round: RoundInfo, citations: Citation[] = [], text = '可以要赔偿。'): Observed {
  return { event: { type: 'conclusion', at, text, done: true, citations }, round };
}

describe('评测：一段剧本与预期的对照', () => {
  const 借贷: CaseSummary = { gist: '表哥借钱不还', facts: [], caseType: '民间借贷', region: null };
  const 两个问题: ScriptExpectations = { ...预期, caseTypes: ['劳动争议', '民间借贷'] };

  it('案由按先后都出现过、连麦结束时显示的是最后一个，才算命中', () => {
    const r = (id: number) => ({ id, triggeredAt: 0 });
    const 先后都有 = measureScenario('劳动-改口后换问题', [summary(1, r(1)), summary(2, r(2), [], 借贷)], 两个问题);
    const 只有前一个 = measureScenario('劳动-改口后换问题', [summary(1, r(1)), summary(2, r(2))], 两个问题);
    const 最后又回去了 = measureScenario('劳动-改口后换问题', [summary(1, r(1)), summary(2, r(2), [], 借贷), summary(3, r(3))], 两个问题);

    expect(先后都有.expected.caseTypes).toEqual({ expected: ['劳动争议', '民间借贷'], shown: ['劳动争议', '民间借贷'], hit: true });
    expect(只有前一个.expected.caseTypes).toEqual({ expected: ['劳动争议', '民间借贷'], shown: ['劳动争议'], hit: false });
    expect(最后又回去了.expected.caseTypes.hit).toBe(false);
  });

  it('地域按连麦结束时副屏地域标签上的字对照', () => {
    const r = (id: number) => ({ id, triggeredAt: 0 });
    const 苏州 = { province: '江苏省', city: '苏州市' };
    const result = measureScenario('劳动-工伤公司不认', [
      summary(1, r(1)),
      summary(2, r(2), [], { ...辞退, region: 苏州 }, '江苏省苏州市'),
    ], { ...预期, region: '江苏省苏州市' });
    const 没出总结 = measureScenario('劳动-工伤公司不认', [], 预期);

    expect(result.expected.region).toEqual({ expected: '江苏省苏州市', shown: '江苏省苏州市', hit: true });
    expect(没出总结.expected.region).toEqual({ expected: '全国', shown: null, hit: false });
  });

  it('预期追问按意思相近对照副屏出现过的追问；律师先问出口的不算系统命中', () => {
    const r1 = { id: 1, triggeredAt: 0 };
    const result = measureScenario('劳动-口头辞退', [
      said(1_000, '连麦者', '我被辞退了。'),
      said(4_000, '律师', '您在哪个城市？'),
      summary(5_000, r1, ['您在哪个城市？', '您和公司签过书面劳动合同吗？', '公司给出的辞退理由是什么？']),
    ], { ...预期, followUps: ['有没有签书面劳动合同', '您在哪个城市', '对方一个月收入多少'] });

    expect(result.expected.followUps).toEqual([
      { expected: '有没有签书面劳动合同', verdict: 'hit', shown: '您和公司签过书面劳动合同吗？' },
      { expected: '您在哪个城市', verdict: 'lawyer-first', shown: '您在哪个城市？' },
      { expected: '对方一个月收入多少', verdict: 'missing', shown: null },
    ]);
  });

  it('预期追问和模型原话换了说法、语序时也认得出（取自一次真跑）', () => {
    const r1 = { id: 1, triggeredAt: 0 };
    const result = measureScenario('消费-饭店吃坏肚子', [
      summary(5_000, r1, [
        '医院病历上有没有记载“食物中毒”或“疑似与饮食有关”？',
        '是否保留了饭店消费的付款记录、小票或点菜单？',
        '和餐厅沟通过吗？对方是什么态度？',
      ]),
    ], { ...预期, followUps: ['医院的诊断有没有写是食物中毒或者跟吃的有关', '有没有留着小票或付款记录', '吃剩的饭菜有没有留下、拍照'] });

    expect(result.expected.followUps.map((f) => f.verdict)).toEqual(['hit', 'hit', 'missing']);
  });

  it('预期法规分别看法规原文里查到没有、结论里核对通过地引用了没有', () => {
    const r1 = { id: 1, triggeredAt: 0 };
    const 第八十七条: Statute = { ...劳动合同法第四十七条, lawName: '中华人民共和国劳动合同法（2012年修正）', article: '第八十七条' };
    const 江苏工伤办法: Statute = { ...劳动合同法第四十七条, lawName: '江苏省实施《工伤保险条例》办法', article: '第五条' };
    const result = measureScenario('劳动-口头辞退', [
      statutes(1_000, r1, [劳动合同法第四十七条, 第八十七条, 江苏工伤办法]),
      done(2_000, r1, [{ cited: '《劳动合同法》第四十七条', start: 0, check: 'verified', statute: 劳动合同法第四十七条 }]),
    ], {
      ...预期,
      statutes: [
        { lawName: '中华人民共和国劳动合同法', article: '第四十七条' },
        { lawName: '中华人民共和国劳动合同法', article: '第八十七条' },
        { lawName: '中华人民共和国劳动合同法', article: '第四十八条' },
        { lawName: '江苏省实施《工伤保险条例》办法', article: '' },
      ],
    });

    expect(result.expected.statutes).toEqual([
      { expected: '《中华人民共和国劳动合同法》第四十七条', retrieved: true, cited: true },
      { expected: '《中华人民共和国劳动合同法》第八十七条', retrieved: true, cited: false },
      { expected: '《中华人民共和国劳动合同法》第四十八条', retrieved: false, cited: false },
      { expected: '《江苏省实施〈工伤保险条例〉办法》', retrieved: true, cited: false },
    ]);
  });
});

describe('评测：只写了名称的预期法规', () => {
  const 只写名称 = (lawName: string): ScriptExpectations => ({ ...预期, statutes: [{ lawName, article: '' }] });
  const 查到 = (lawName: string) => [statutes(1_000, { id: 1, triggeredAt: 0 }, [{ ...劳动合同法第四十七条, lawName }])];

  it('名称整个对上才算查到，不计「中华人民共和国」前缀和版本后缀', () => {
    expect(measureScenario('甲', 查到('劳动合同法（2012年修正）'), 只写名称('中华人民共和国劳动合同法')).expected.statutes[0]?.retrieved).toBe(true);
  });

  it('名称里套着的书名号写成〈〉还是《》，算同一部法规', () => {
    expect(
      measureScenario('甲', 查到('江苏省实施《工伤保险条例》办法'), 只写名称('江苏省实施〈工伤保险条例〉办法')).expected.statutes[0]?.retrieved,
    ).toBe(true);
  });

  it('只是名称里含着、或被含着的另一部法规，不算查到', () => {
    expect(measureScenario('甲', 查到('工伤保险条例'), 只写名称('江苏省实施《工伤保险条例》办法')).expected.statutes[0]?.retrieved).toBe(false);
    expect(measureScenario('甲', 查到('中华人民共和国劳动合同法实施条例'), 只写名称('中华人民共和国劳动合同法')).expected.statutes[0]?.retrieved).toBe(false);
  });
});

describe('评测：一段剧本的引用核对统计', () => {
  it('写完的结论里每一处引用都计数，未核实的另外列出原文；写到一半的不重复计', () => {
    const r1 = { id: 1, triggeredAt: 0 };
    const r2 = { id: 2, triggeredAt: 20_000 };
    const result = measureScenario('劳动-口头辞退', [
      writing(5_000, r1, '依照《中华人民共和国劳动合同法》第四十七条'),
      done(6_000, r1, [
        { cited: '《中华人民共和国劳动合同法》第四十七条', start: 2, check: 'verified', statute: 劳动合同法第四十七条 },
        { cited: '《劳动法》第二十八条', start: 30, check: 'unverified' },
      ]),
      { event: { type: 'conclusion', at: 26_000, text: '依照', done: true, interrupted: true, citations: [
        { cited: '《国营企业辞退违纪职工暂行规定》第二条', start: 2, check: 'not-in-force', statute: { ...劳动合同法第四十七条, inForce: false } },
        { cited: '《劳动法》第二十八条', start: 30, check: 'unverified' },
      ] }, round: r2 },
    ], 预期);

    expect(result.citations).toEqual({
      total: 4,
      verified: 1,
      notInForce: 1,
      unverified: 2,
      unverifiedCited: ['《劳动法》第二十八条', '《劳动法》第二十八条'],
      interrupted: 1,
    });
  });
});

describe('评测：一段剧本的三段耗时', () => {
  it('每一轮的问题总结、法规原文、结论开始输出，各自从触发时刻算到上屏', () => {
    const r1 = { id: 1, triggeredAt: 10_000 };
    const r2 = { id: 2, triggeredAt: 30_000 };
    const result = measureScenario('劳动-口头辞退', [
      said(10_000, '连麦者', '我被辞退了。'),
      summary(12_500, r1),
      statutes(14_000, r1),
      writing(16_000, r1),
      writing(17_000, r1),
      done(19_000, r1),
      said(30_000, '连麦者', '干了三年。'),
      summary(32_000, r2),
      // 律师问了一条追问，副屏就地撤下：同一轮再发一次问题总结，不算新的耗时
      summary(33_000, r2),
      statutes(36_000, r2),
      writing(39_500, r2),
      done(41_000, r2),
    ], 预期);

    expect(result.rounds).toEqual([
      { id: 1, summaryMs: 2_500, statutesMs: 4_000, conclusionStartMs: 6_000, conclusionDoneMs: 9_000 },
      { id: 2, summaryMs: 2_000, statutesMs: 6_000, conclusionStartMs: 9_500, conclusionDoneMs: 11_000 },
    ]);
  });

  it('被新一轮取代、没上屏的那一段记为空，重新查的轮次没有问题总结', () => {
    const r1 = { id: 1, triggeredAt: 0 };
    const r2 = { id: 2, triggeredAt: 1_000 };
    const r3 = { id: 3, triggeredAt: 50_000 };
    const result = measureScenario('劳动-口头辞退', [
      summary(2_000, r1),
      summary(3_500, r2),
      statutes(6_000, r2),
      writing(8_000, r2),
      done(9_000, r2),
      statutes(53_000, r3),
      writing(55_000, r3),
      done(56_000, r3),
    ], 预期);

    expect(result.rounds).toEqual([
      { id: 1, summaryMs: 2_000, statutesMs: null, conclusionStartMs: null, conclusionDoneMs: null },
      { id: 2, summaryMs: 2_500, statutesMs: 5_000, conclusionStartMs: 7_000, conclusionDoneMs: 8_000 },
      { id: 3, summaryMs: null, statutesMs: 3_000, conclusionStartMs: 5_000, conclusionDoneMs: 6_000 },
    ]);
  });
});

/** 一段只带耗时和引用统计的结果，其余按全中填（乙的地域没中）。 */
function scenario(name: string, summaryMs: (number | null)[], unverified: number): ScenarioResult {
  return {
    name,
    situations: ['口语化'],
    rounds: summaryMs.map((ms, i) => ({ id: i + 1, summaryMs: ms, statutesMs: null, conclusionStartMs: null, conclusionDoneMs: null })),
    citations: { total: unverified + 1, verified: 1, notInForce: 0, unverified, unverifiedCited: [], interrupted: 0 },
    expected: {
      caseTypes: { expected: ['劳动争议'], shown: ['劳动争议'], hit: true },
      region: { expected: '全国', shown: '全国', hit: name !== '乙' },
      followUps: [{ expected: '有没有签合同', verdict: 'hit', shown: '有没有签合同？' }, { expected: '工资多少', verdict: 'missing', shown: null }],
      statutes: [{ expected: '《民法典》第六百七十五条', retrieved: true, cited: false }],
    },
    screen: { summary: null, followUps: [], statutes: [], conclusion: null },
    errors: [],
  };
}

describe('评测：整套汇总', () => {
  it('三段耗时各给中位数、九成分位、最长和达标的轮数；虚构引用和预期命中按整套加总', () => {
    const run = summarizeRun([
      scenario('甲', [1_000, 2_000, 3_000, 4_000, null], 0),
      scenario('乙', [5_000, 6_000, 7_000, 8_000, 9_000, 10_000], 2),
    ]);

    expect(run.latency.summary).toEqual({ targetMs: 3_000, count: 10, missed: 0, p50: 5_000, p90: 9_000, max: 10_000, withinTarget: 3 });
    expect(run.citations).toEqual({ total: 4, verified: 2, notInForce: 0, unverified: 2, interrupted: 0 });
    expect(run.hits).toEqual({
      caseTypes: { hit: 2, of: 2 },
      region: { hit: 1, of: 2 },
      followUps: { hit: 2, of: 4 },
      statutesRetrieved: { hit: 2, of: 2 },
      statutesCited: { hit: 0, of: 2 },
    });
  });
});

describe('评测：整套汇总里没上屏的轮次', () => {
  it('出错没上屏、之后也没有更新的一轮补上的，算没达标；被更新一轮取代的不算', () => {
    const timing = (id: number, statutesMs: number | null) => ({ id, summaryMs: 2_000, statutesMs, conclusionStartMs: null, conclusionDoneMs: null });
    const result: ScenarioResult = {
      ...scenario('甲', [], 0),
      // 第 1 轮被第 2 轮取代；第 4 轮之后再没有法规原文上屏（如法律检索超时）
      rounds: [timing(1, null), timing(2, 4_000), timing(3, 6_000), timing(4, null)],
    };

    expect(summarizeRun([result]).latency.statutes).toEqual({
      targetMs: 5_000, count: 2, missed: 1, p50: 4_000, p90: 6_000, max: 6_000, withinTarget: 1,
    });
  });

  it('连麦者还没说出法律问题的轮次本来就不检索、不写结论，不算法规原文和结论没上屏', () => {
    const r1 = { id: 1, triggeredAt: 0 };
    const r2 = { id: 2, triggeredAt: 10_000 };
    const r3 = { id: 3, triggeredAt: 20_000 };
    const 调试: CaseSummary = { gist: '连麦者在调试连麦声音', facts: [], caseType: '其他', region: null };
    const noLegal = (at: number, round: RoundInfo): Observed => ({
      event: { type: 'summary', at, summary: 调试, regionLabel: '全国', followUps: [], noLegalQuestion: true },
      round,
    });
    const result = measureScenario('其他-开场调试设备', [
      noLegal(2_000, r1),
      summary(12_000, r2),
      statutes(14_000, r2),
      writing(16_000, r2),
      done(17_000, r2),
      // 说完法律问题之后的闲聊不上屏（管线不发事件），这里模拟只有调试声音、一直没说出法律问题的一位
      noLegal(22_000, r3),
    ], 预期);

    const run = summarizeRun([result]);
    expect(run.latency.statutes).toMatchObject({ count: 1, missed: 0 });
    expect(run.latency.conclusionStart).toMatchObject({ count: 1, missed: 0 });
    expect(run.latency.summary).toMatchObject({ count: 3, missed: 0 });
  });
});

describe('评测：两次结果并排比较', () => {
  /** 存成文件再读回来：比较读的是结果文件。 */
  const saved = (label: string, results: ScenarioResult[], commit = 'abc1234'): unknown =>
    JSON.parse(JSON.stringify(buildRunFile({ label, startedAt: '2026-11-29T08:00:00.000Z', commit }, results)));

  it('整套和每段剧本的指标一行一项，两次的值并排，后一次比前一次的变化另起一列', () => {
    const before = saved('deepseek-flash', [scenario('甲', [2_000, 3_000, 4_000], 0)]);
    const after = saved('deepseek-pro', [scenario('甲', [3_000, 4_000, 5_000], 2)]);

    const table = compareRuns(before, after);

    expect(table).toContain('| 问题总结和追问耗时中位（秒） | 3.0 | 4.0 | +1.0 |');
    expect(table).toContain('| 未核实的引用（处） | 0 | 2 | +2 |');
    expect(table).toContain('| 追问命中 | 1/2 | 1/2 | 0 |');
  });

  it('两次的剧本相同时，输出和逐表照搬记分表一样，不加开头说明（回归保护）', () => {
    const before = saved('a', [scenario('甲', [2_000], 0), scenario('乙', [4_000], 1)]);
    const after = saved('b', [scenario('甲', [3_000], 2), scenario('乙', [5_000], 0)]);

    const table = compareRuns(before, after);

    expect(table).not.toContain('只比');
    expect(table.match(/^## /gm)).toHaveLength(3);
    expect(table).toMatch(/## 整套[\s\S]*\| 未核实的引用（处） \| 1 \| 2 \| \+1 \|/);
  });

  it('两次的剧本不同时只比共同的剧本：整套按共同的剧本在两边重算，只有一边有的在开头列名字、不出表', () => {
    // 前一次跑了甲乙丁，后一次只重跑了甲乙，又新加了丙
    const before = saved('a', [scenario('甲', [2_000], 0), scenario('乙', [4_000], 1), scenario('丁', [9_000], 5)]);
    const after = saved('b', [scenario('甲', [3_000], 2), scenario('乙', [5_000], 0), scenario('丙', [1_000], 0)]);

    const table = compareRuns(before, after);

    expect(table).toContain('只比两次都有的 2 段剧本：甲、乙');
    expect(table).toContain('只有前一次有：丁');
    expect(table).toContain('只有后一次有：丙');
    expect(table.match(/^## /gm)).toHaveLength(3);
    expect(table).not.toMatch(/^## (丙|丁)/m);
    // 整套只算甲乙：前一次未核实 0+1，不是 0+1+5；耗时中位是 2.0 和 4.0 里的 2.0
    expect(table).toMatch(/## 整套[\s\S]*\| 未核实的引用（处） \| 1 \| 2 \| \+1 \|/);
    expect(table).toMatch(/## 整套[\s\S]*\| 法条引用（处，按版计） \| 3 \| 4 \| \+1 \|/);
    expect(table).toMatch(/## 整套[\s\S]*\| 问题总结和追问耗时最长（秒） \| 4\.0 \| 5\.0 \| \+1\.0 \|/);
    expect(table).toMatch(/## 整套[\s\S]*\| 地域命中 \| 1\/2 \| 1\/2 \| 0 \|/);
  });

  it('后端一样（如只改了提示词）时，列名靠代码版本分清前后', () => {
    const table = compareRuns(saved('deepseek-flash', [], 'abc1234'), saved('deepseek-flash', [], 'def5678'));

    expect(table).toMatch(/\| 指标 \| deepseek-flash（abc1234[^|]*） \| deepseek-flash（def5678[^|]*） \| 变化 \|/);
  });

  it('命中数的分母变了（如剧本改了预期）时不算变化', () => {
    const fewer = scenario('甲', [], 0);
    const more: ScenarioResult = {
      ...fewer,
      expected: { ...fewer.expected, followUps: [...fewer.expected.followUps, { expected: '有没有借条', verdict: 'hit', shown: '有借条吗？' }] },
    };

    expect(compareRuns(saved('a', [fewer]), saved('b', [more]))).toContain('| 追问命中 | 1/2 | 2/3 | — |');
  });

  it('剧本不同而结果文件里缺逐段结果时报错，不拿全部的合计去比', () => {
    const full = buildRunFile({ label: 'a', startedAt: '2026-11-29T08:00:00.000Z', commit: 'abc1234' }, [scenario('甲', [2_000], 0), scenario('丁', [9_000], 5)]);
    const before = { ...full, scenarios: undefined };

    expect(() => compareRuns(before, saved('b', [scenario('甲', [3_000], 2)]))).toThrow('前一份文件缺剧本「甲」的逐段结果');
  });

  it('两次没有一段共同的剧本时报错，不出一张空表', () => {
    const before = saved('a', [scenario('甲', [2_000], 0)]);
    const after = saved('b', [scenario('乙', [3_000], 0)]);

    expect(() => compareRuns(before, after)).toThrow('两次没有共同的剧本，无从比较');
  });

  it('不是评测结果的文件报错，不出一张空表', () => {
    expect(() => compareRuns({ hello: 1 }, saved('x', []))).toThrow('不是评测结果');
  });
});

describe('评测：中断后补跑写回同一份结果', () => {
  const saved = (label: string, results: ScenarioResult[], commit = 'abc1234'): unknown =>
    JSON.parse(JSON.stringify(buildRunFile({ label, startedAt: '2026-11-29T08:00:00.000Z', commit }, results)));
  const failed = (name: string): ScenarioResult => ({ ...scenario(name, [], 0), errors: ['法律检索出错：法睿检索失败：3226 您的积分额度已用尽'] });

  it('没跑到的和出过错的剧本要补跑，其余沿用上一次的', () => {
    const plan = planResume(saved('deepseek-flash', [scenario('甲', [2_000], 0), failed('乙')]), ['甲', '乙', '丙']);

    expect(plan.rerun).toEqual(['乙', '丙']);
    expect(plan.previous.map((s) => s.name)).toEqual(['甲', '乙']);
    // 开始时间沿用上一次；代码版本两次都记下
    expect(resumeMeta(plan.last, 'deepseek-flash', 'def5678')).toEqual({ label: 'deepseek-flash', startedAt: '2026-11-29T08:00:00.000Z', commit: 'abc1234，补跑 def5678' });
  });

  it('挑补跑的剧本不用知道这次的后端：读配置之前就能算出要跑几段、报预估', () => {
    const plan = planResume(saved('deepseek-flash', [scenario('甲', [2_000], 0)]), ['甲', '乙']);

    expect(plan.rerun).toEqual(['乙']);
  });

  it('补跑的结果按剧本顺序插回去，同名的取补跑的', () => {
    const merged = mergeScenarios([scenario('甲', [2_000], 0), failed('乙')], [scenario('丙', [1_000], 0), scenario('乙', [3_000], 0)], ['甲', '乙', '丙']);

    expect(merged.map((s) => [s.name, s.errors.length])).toEqual([['甲', 0], ['乙', 0], ['丙', 0]]);
  });

  it('后端换了不能合在一份结果里', () => {
    const plan = planResume(saved('deepseek-flash', []), []);

    expect(() => resumeMeta(plan.last, 'deepseek-pro', 'abc1234')).toThrow('后端');
  });

  it('不是评测结果的文件报错', () => {
    expect(() => planResume({ hello: 1 }, [])).toThrow('不是评测结果');
  });
});

describe('评测：开跑前报预估积分，整套要加 --all', () => {
  const 十八段 = Array.from({ length: 18 }, (_, i) => `剧本${i + 1}`);

  it('不给剧本名也没加 --all 时不跑，报段数和预估积分（每段按 30 次检索、每次 10 积分算）', () => {
    const gate = admitRun(十八段, { byName: false, all: false }, null);

    expect(gate.go).toBe(false);
    expect(gate.message).toContain('18 段剧本，约 540 次法规检索、约 5400 积分');
    expect(gate.message).toContain('--all');
  });

  it('加了 --all 跑整套，开跑前报预估', () => {
    const gate = admitRun(十八段, { byName: false, all: true }, null);

    expect(gate).toEqual({ go: true, message: '预估：18 段剧本，约 540 次法规检索、约 5400 积分' });
  });

  it('给了剧本名照旧直接跑，开跑前报预估', () => {
    const gate = admitRun(['借贷纠纷'], { byName: true, all: false }, null);

    expect(gate).toEqual({ go: true, message: '预估：1 段剧本，约 30 次法规检索、约 300 积分' });
  });

  it('上一次结果里记了每段的检索次数时按实测估，没记的段仍按 30 次', () => {
    const lastRun = JSON.parse(JSON.stringify({ scenarios: [{ ...scenario('甲', [], 0), lawSearches: 12 }, scenario('乙', [], 0)] }));

    const gate = admitRun(['甲', '乙'], { byName: true, all: false }, lastRun);

    expect(gate.message).toBe('预估：2 段剧本，约 42 次法规检索、约 420 积分');
  });

  it('--into 补跑时没有要补的剧本，不用 --all 也不拦', () => {
    expect(admitRun([], { byName: false, all: false }, null).go).toBe(true);
  });
});

describe('评测：替身跑一段剧本，记下每轮的检索词', () => {
  const 剧本 = [
    '# 劳动争议：口头辞退',
    '# 情况：口语化',
    '# 预期案由：劳动争议',
    '# 预期地域：江苏省苏州市',
    '# 预期追问：有没有签书面劳动合同',
    '# 预期法规：《中华人民共和国劳动合同法》第四十七条',
    '00:00 连麦者：我在苏州一家公司干了三年，老板口头让我明天别来了。',
    '00:01 连麦者：月薪八千，每个月银行卡发。',
    '00:02 连麦者：公司也没给书面通知。',
  ].join('\n');
  const 苏州 = { province: '江苏省', city: '苏州市' };
  /** 替身问题总结三轮依次给出的检索词，第二轮和第一轮只差空白。 */
  const 检索词 = [['违法解除劳动合同', '赔偿金'], [' 违法解除劳动合同  赔偿金'], ['经济补偿']];

  it('结果.json 里每段有每轮的检索词、地域和是否沿用，lawSearches 只数真检索；报告写明沿用了几次', async () => {
    let summaries = 0;
    let searches = 0;
    const result = await evaluateScenario('劳动-口头辞退', 剧本, {
      llm: {
        async *stream(request) {
          if (!request.json) {
            yield '可以要赔偿。';
            return;
          }
          const searchTerms = 检索词[summaries++] ?? ['经济补偿'];
          yield JSON.stringify({ ...辞退, region: 苏州, searchTerms, followUps: [] });
        },
      },
      law: {
        search() {
          searches += 1;
          return Promise.resolve([劳动合同法第四十七条]);
        },
      },
      gov: { search: () => Promise.resolve([]) },
    });
    const run: unknown = JSON.parse(JSON.stringify(buildRunFile({ label: '替身', startedAt: '2026-11-30T00:00:00Z', commit: 'abc' }, [result])));

    expect(run).toMatchObject({
      scenarios: [
        {
          lawSearches: 2,
          searches: [
            { round: 1, query: '违法解除劳动合同 赔偿金', region: '江苏省苏州市', reused: false },
            { round: 2, query: '违法解除劳动合同 赔偿金', region: '江苏省苏州市', reused: true },
            { round: 3, query: '经济补偿', region: '江苏省苏州市', reused: false },
          ],
        },
      ],
    });
    expect(searches).toBe(2);
    expect(renderReport(buildRunFile({ label: '替身', startedAt: '2026-11-30T00:00:00Z', commit: 'abc' }, [result]))).toContain(
      '法规检索：真检索 2 次，沿用 1 次',
    );
  });
});
