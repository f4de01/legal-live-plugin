import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { scoreTranscript } from '../src/asr/score.ts';
import type { Speaker, TranscriptSegment } from '../src/pipeline/types.ts';
import { parseScript } from '../src/script/parse.ts';

const line = (speaker: Speaker, text: string, atMs = 0): TranscriptSegment => ({ id: `${speaker}@${atMs}`, speaker, atMs, text, final: true });

describe('语音识别打分', () => {
  it('错字率按说话人分开算：替换、漏字、多字各算一个错，除以参考文本的字数', () => {
    const score = scoreTranscript(
      [line('连麦者', '公司把我辞退了'), line('律师', '签合同了吗')],
      // 连麦者：「把」→「吧」替换一个，漏了「了」；律师：多了一个「没」
      [line('连麦者', '公司吧我辞退'), line('律师', '签合同了没吗')],
      [],
    );

    expect(score.bySpeaker.连麦者).toMatchObject({ refChars: 7, errors: 2 });
    expect(score.bySpeaker.律师).toMatchObject({ refChars: 5, errors: 1 });
    expect(score.overall).toMatchObject({ refChars: 12, errors: 3 });
    expect(score.overall.cer).toBeCloseTo(3 / 12);
  });

  it('标点和空白不算字，识别结果多出来的标点不算错', () => {
    const score = scoreTranscript([line('连麦者', '没签合同，怎么办？')], [line('连麦者', '没签 合同。怎么办')], []);

    expect(score.bySpeaker.连麦者).toMatchObject({ refChars: 7, errors: 0 });
  });

  it('法律术语单独统计：参考文本里出现几次、识别结果里认对几次，参考文本里没出现的术语不列', () => {
    const score = scoreTranscript(
      [line('连麦者', '这算不算无因管理？'), line('律师', '无因管理要看目的；另外还有诉讼时效。')],
      [line('连麦者', '这算不算无因管理'), line('律师', '五音管理要看目的另外还有诉讼时效')],
      ['无因管理', '诉讼时效', '善意取得'],
    );

    expect(score.terms).toEqual([
      { term: '无因管理', expected: 2, recognized: 1 },
      { term: '诉讼时效', expected: 1, recognized: 1 },
    ]);
  });
});

describe('iPad 录音识别报告（#85）', () => {
  it('整份报告能直接交给打分：数字在 # 开头的行里，定稿片段按剧本格式（回归保护）', () => {
    // 报告由 Swift 写（ios/Listen/ListenReport.swift），ios/Tests 里的测试要求它逐字写成这份样例
    const report = parseScript(readFileSync(new URL('fixtures/ipad-listen-report.txt', import.meta.url), 'utf8'), '报告');
    const script = parseScript(readFileSync(new URL('../scenarios/劳动-口头辞退.txt', import.meta.url), 'utf8'), '剧本');

    expect(report.map((s) => [s.speaker, s.text])).toEqual([
      ['律师', '好，下一位连麦的朋友，你好，能听到吗？'],
      ['连麦者', '喂？喂，律师，能听到吗？'],
    ]);
    expect(scoreTranscript(script.slice(0, 2), report, []).overall.errors).toBe(0);
  });
});
