import { describe, expect, it } from 'vitest';
import { createLiveLatency } from '../src/eval/live-latency.ts';
import type { CaseSummary } from '../src/pipeline/types.ts';

const 辞退: CaseSummary = { gist: '被公司口头辞退', facts: [], caseType: '劳动争议', region: null };

describe('实时直播退出时报的耗时', () => {
  it('三段各按轮算从触发到第一次上屏，和评测同一套：同一轮再上屏不重算，没上屏又没人补上的算没上屏', () => {
    const latency = createLiveLatency();
    const first = { id: 1, triggeredAt: 10_000 };
    const second = { id: 2, triggeredAt: 30_000 };
    latency.observe({ type: 'transcript', at: 9_000, segment: { id: '连麦者-1', speaker: '连麦者', atMs: 0, text: '我被辞退了', final: true } });
    latency.observe({ type: 'summary', at: 12_000, summary: 辞退, regionLabel: '全国', followUps: ['您在哪个城市？'] }, first);
    // 律师问了追问，同一轮的问题总结再上屏一次
    latency.observe({ type: 'summary', at: 20_000, summary: 辞退, regionLabel: '全国', followUps: [] }, first);
    latency.observe({ type: 'statutes', at: 14_000, statutes: [] }, first);
    latency.observe({ type: 'conclusion', at: 16_000, text: '可以', done: false }, first);
    latency.observe({ type: 'conclusion', at: 19_000, text: '可以要赔偿。', done: true, citations: [] }, first);
    // 第二轮：问题总结出来了，法规检索超时，之后再没有新一轮
    latency.observe({ type: 'summary', at: 34_000, summary: 辞退, regionLabel: '全国', followUps: [] }, second);

    const report = latency.report();

    expect(report).toContain('| 问题总结和追问 | 3 秒 | 2 | 0 | 2.0 秒 | 4.0 秒 | 4.0 秒 | 1/2 |');
    expect(report).toContain('| 法规原文 | 5 秒 | 1 | 1 | 4.0 秒 | 4.0 秒 | 4.0 秒 | 1/2 |');
    expect(report).toContain('| 结论开始输出 | 8 秒 | 1 | 1 | 6.0 秒 | 6.0 秒 | 6.0 秒 | 1/2 |');
  });

  it('语音识别的定稿延迟两路分开报', () => {
    const latency = createLiveLatency();
    for (const ms of [1_000, 1_200, 3_000]) latency.finalized('连麦者', ms);
    latency.finalized('律师', 900);

    const report = latency.report();

    expect(report).toContain('| 连麦者 | 3 | 1.2 秒 | 3.0 秒 | 3.0 秒 |');
    expect(report).toContain('| 律师 | 1 | 0.9 秒 | 0.9 秒 | 0.9 秒 |');
  });

  it('一轮都没有、一句都没定稿时照样出表，数字写「—」', () => {
    const report = createLiveLatency().report();

    expect(report).toContain('| 问题总结和追问 | 3 秒 | 0 | 0 | — | — | — | 0/0 |');
    expect(report).toContain('| 连麦者 | 0 | — | — | — |');
  });
});
