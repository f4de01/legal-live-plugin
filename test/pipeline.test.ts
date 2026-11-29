import { describe, expect, it } from 'vitest';
import { createPipeline } from '../src/pipeline/pipeline.ts';
import type { LlmBackend } from '../src/llm/backend.ts';
import type { ScreenEvent, TranscriptSegment } from '../src/pipeline/types.ts';

/** 替身后端：按顺序吐出预先写好的回答，每个回答切成几块模拟流式输出。 */
function scriptedLlm(...answers: string[]): LlmBackend {
  return {
    async *stream() {
      const answer = answers.shift();
      if (answer === undefined) throw new Error('替身后端没有更多回答');
      for (let i = 0; i < answer.length; i += 7) yield answer.slice(i, i + 7);
    },
  };
}

function fixedClock(at: number) {
  return { now: () => at };
}

function said(speaker: TranscriptSegment['speaker'], atMs: number, text: string): TranscriptSegment {
  return { speaker, atMs, text, final: true };
}

function setup(llm: LlmBackend, at = 1_000) {
  const events: ScreenEvent[] = [];
  const pipeline = createPipeline({
    llm,
    clock: fixedClock(at),
    emit: (e) => events.push(e),
    onError: () => {},
  });
  const summaries = () => events.filter((e) => e.type === 'summary');
  return { pipeline, events, summaries };
}

const 辞退回答 = JSON.stringify({
  gist: '连麦者被公司口头辞退，想知道能否要赔偿',
  facts: ['在公司工作三年', '月薪八千元', '公司未出书面通知'],
  caseType: '劳动争议',
  followUps: [
    { question: '有没有签书面劳动合同？', priority: 1 },
    { question: '公司给出的辞退理由是什么？', priority: 2 },
  ],
});

describe('核心管线：问题总结和追问', () => {
  it('连麦者说完一段话后，副屏收到问题总结和追问', async () => {
    const { pipeline, summaries } = setup(scriptedLlm(辞退回答), 42_000);

    pipeline.ingest(said('连麦者', 0, '律师你好，我在公司干了三年，月薪八千，昨天老板口头说让我明天别来了。'));
    await pipeline.idle();

    expect(summaries()).toEqual([
      {
        type: 'summary',
        at: 42_000,
        summary: {
          gist: '连麦者被公司口头辞退，想知道能否要赔偿',
          facts: ['在公司工作三年', '月薪八千元', '公司未出书面通知'],
          caseType: '劳动争议',
        },
        followUps: ['有没有签书面劳动合同？', '公司给出的辞退理由是什么？'],
      },
    ]);
  });

  it('追问不超过三条，按重要性排序', async () => {
    const answer = JSON.stringify({
      gist: '朋友借钱不还',
      facts: ['借出五万元'],
      caseType: '民间借贷',
      followUps: [
        { question: '对方现在还有联系吗？', priority: 4 },
        { question: '有没有借条？', priority: 1 },
        { question: '约定了还款日期吗？', priority: 3 },
        { question: '钱是怎么给的，转账还是现金？', priority: 2 },
      ],
    });
    const { pipeline, summaries } = setup(scriptedLlm(answer));

    pipeline.ingest(said('连麦者', 0, '我去年借给朋友五万块，到现在都不还。'));
    await pipeline.idle();

    expect(summaries().at(-1)).toMatchObject({
      followUps: ['有没有借条？', '钱是怎么给的，转账还是现金？', '约定了还款日期吗？'],
    });
  });

  it('模型返回的追问格式不规整时，能认的照常上屏', async () => {
    const answer = JSON.stringify({
      gist: '朋友借钱不还',
      facts: [],
      caseType: '民间借贷',
      followUps: [null, '对方现在还有联系吗？', { question: '有没有借条？', priority: '1' }],
    });
    const { pipeline, summaries } = setup(scriptedLlm(answer));

    pipeline.ingest(said('连麦者', 0, '我借给朋友五万块不还。'));
    await pipeline.idle();

    expect(summaries().at(-1)).toMatchObject({ followUps: ['有没有借条？', '对方现在还有联系吗？'] });
  });

  it('模型还没回完时连麦者又说了几句，副屏不积压过时的总结，最后一版看到全部对话', async () => {
    // 替身后端数一数请求里出现了几句连麦者的原话，写进 gist；第一次调用要等放行才回答
    const callerLines = ['我被辞退了。', '干了三年。', '八千。'];
    let release!: () => void;
    const firstCallHeld = new Promise<void>((resolve) => (release = resolve));
    let calls = 0;
    const llm: LlmBackend = {
      async *stream(request) {
        calls += 1;
        if (calls === 1) await firstCallHeld;
        const heard = callerLines.filter((line) => request.user.includes(line)).length;
        yield JSON.stringify({ gist: `听到${heard}句`, facts: [], caseType: '劳动争议', followUps: [] });
      },
    };
    const { pipeline, summaries } = setup(llm);

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    pipeline.ingest(said('连麦者', 3_000, '干了三年。'));
    pipeline.ingest(said('律师', 5_000, '月薪多少？'));
    pipeline.ingest(said('连麦者', 7_000, '八千。'));
    release();
    await pipeline.idle();

    expect(summaries().map((e) => e.summary.gist)).toEqual(['听到1句', '听到3句']);
  });

  it('转写片段原样上屏，临时片段不进总结', async () => {
    const { pipeline, events, summaries } = setup(scriptedLlm(辞退回答), 5_000);
    const partial: TranscriptSegment = { speaker: '连麦者', atMs: 0, text: '我在公', final: false };
    const final = said('连麦者', 0, '我在公司干了三年。');

    pipeline.ingest(partial);
    pipeline.ingest(final);
    await pipeline.idle();

    expect(events.filter((e) => e.type === 'transcript')).toEqual([
      { type: 'transcript', at: 5_000, segment: partial },
      { type: 'transcript', at: 5_000, segment: final },
    ]);
    expect(summaries()).toHaveLength(1);
  });

  it('模型回答不是合法的总结时，副屏上已有的总结保持不动，管线继续工作', async () => {
    const { pipeline, summaries } = setup(scriptedLlm(辞退回答, '抱歉，我无法回答', 辞退回答));

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 3_000, '嗯。'));
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 6_000, '干了三年。'));
    await pipeline.idle();

    expect(summaries()).toHaveLength(2);
  });
});
