import { describe, expect, it } from 'vitest';
import { createPipeline } from '../src/pipeline/pipeline.ts';
import type { LlmBackend } from '../src/llm/backend.ts';
import type { LawSearch, Statute } from '../src/law/search.ts';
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

/** 替身检索：不管问什么，都按顺序给出预先写好的结果。 */
function scriptedLaw(...results: Statute[][]): LawSearch & { calls: number } {
  return {
    calls: 0,
    search() {
      this.calls += 1;
      const result = results.shift();
      if (result === undefined) return Promise.reject(new Error('替身检索没有更多结果'));
      return Promise.resolve(result);
    },
  };
}

function setup(llm: LlmBackend, at = 1_000, law: LawSearch = scriptedLaw(...Array.from({ length: 10 }, () => []))) {
  const events: ScreenEvent[] = [];
  const errors: unknown[] = [];
  const pipeline = createPipeline({
    llm,
    law,
    clock: fixedClock(at),
    emit: (e) => events.push(e),
    onError: (error) => errors.push(error),
  });
  const summaries = () => events.filter((e) => e.type === 'summary');
  const statutes = () => events.filter((e) => e.type === 'statutes');
  return { pipeline, events, summaries, statutes, errors };
}

const 劳动合同法第四十七条: Statute = {
  lawName: '中华人民共和国劳动合同法',
  article: '第四十七条',
  text: '经济补偿按劳动者在本单位工作的年限，每满一年支付一个月工资的标准向劳动者支付。',
  validity: '现行有效',
  inForce: true,
  level: '法律',
};

const 劳动合同法第八十七条: Statute = {
  lawName: '中华人民共和国劳动合同法',
  article: '第八十七条',
  text: '用人单位违反本法规定解除或者终止劳动合同的，应当依照本法第四十七条规定的经济补偿标准的二倍向劳动者支付赔偿金。',
  validity: '现行有效',
  inForce: true,
  level: '法律',
};

const 已失效的条例: Statute = {
  lawName: '国营企业辞退违纪职工暂行规定',
  article: '第二条',
  text: '企业对有下列行为之一，经过教育或行政处分仍然无效的职工，可以辞退。',
  validity: '已废止/失效',
  inForce: false,
  level: '行政法规',
};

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

describe('核心管线：法规原文', () => {
  it('问题总结之后，副屏收到检索返回的法规原文，条文一字不改', async () => {
    const law = scriptedLaw([劳动合同法第四十七条, 劳动合同法第八十七条]);
    const { pipeline, statutes } = setup(scriptedLlm(辞退回答), 42_000, law);

    pipeline.ingest(said('连麦者', 0, '我在公司干了三年，昨天老板口头说让我明天别来了。'));
    await pipeline.idle();

    expect(statutes()).toEqual([
      { type: 'statutes', at: 42_000, statutes: [劳动合同法第四十七条, 劳动合同法第八十七条] },
    ]);
  });

  it('检索没有结果时，副屏收到一段空的法规原文，用来显示未查到权威依据', async () => {
    const { pipeline, statutes } = setup(scriptedLlm(辞退回答), 1_000, scriptedLaw([]));

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();

    expect(statutes()).toEqual([{ type: 'statutes', at: 1_000, statutes: [] }]);
  });

  it('含已失效的法规时，原样标出效力状态，现行有效的排在前面', async () => {
    const law = scriptedLaw([已失效的条例, 劳动合同法第四十七条]);
    const { pipeline, statutes } = setup(scriptedLlm(辞退回答), 1_000, law);

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();

    expect(statutes().at(-1)?.statutes).toEqual([劳动合同法第四十七条, 已失效的条例]);
  });

  it('现行有效的法规里，法律、司法解释、地方性法规排在其他来源前面', async () => {
    const 行业规定: Statute = { ...劳动合同法第四十七条, lawName: '某行业协会劳动用工指引', level: '行业规定' };
    const 司法解释: Statute = { ...劳动合同法第四十七条, lawName: '最高人民法院关于审理劳动争议案件适用法律问题的解释（一）', level: '司法解释' };
    const 地方性法规: Statute = { ...劳动合同法第四十七条, lawName: '上海市劳动合同条例', level: '地方性法规' };
    const law = scriptedLaw([行业规定, 地方性法规, 司法解释, 劳动合同法第八十七条]);
    const { pipeline, statutes } = setup(scriptedLlm(辞退回答), 1_000, law);

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();

    expect(statutes().at(-1)?.statutes).toEqual([劳动合同法第八十七条, 司法解释, 地方性法规, 行业规定]);
  });

  it('检索出错时，副屏上已有的法规保持不动，管线继续工作', async () => {
    const law = scriptedLaw([劳动合同法第四十七条]); // 第二次检索没有结果可给，替身会报错
    const { pipeline, statutes, summaries, errors } = setup(scriptedLlm(辞退回答, 辞退回答), 1_000, law);

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 3_000, '干了三年。'));
    await pipeline.idle();

    expect(summaries()).toHaveLength(2);
    expect(statutes()).toHaveLength(1);
    expect(errors).toHaveLength(1);
  });

  it('前一次检索还没回来、案情已经更新时，晚到的旧法规不覆盖新的', async () => {
    let releaseFirst!: () => void;
    const firstHeld = new Promise<void>((resolve) => (releaseFirst = resolve));
    let calls = 0;
    const law: LawSearch = {
      async search() {
        calls += 1;
        if (calls === 1) {
          await firstHeld;
          return [已失效的条例];
        }
        return [劳动合同法第四十七条];
      },
    };
    const { pipeline, statutes } = setup(scriptedLlm(辞退回答, 辞退回答), 1_000, law);

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    pipeline.ingest(said('连麦者', 3_000, '干了三年。'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    releaseFirst();
    await pipeline.idle();

    expect(statutes().map((e) => e.statutes)).toEqual([[劳动合同法第四十七条]]);
  });

  it('法规原文不经大模型：检索前后大模型只被调用来做问题总结', async () => {
    let llmCalls = 0;
    const llm: LlmBackend = {
      async *stream() {
        llmCalls += 1;
        yield 辞退回答;
      },
    };
    const { pipeline, statutes } = setup(llm, 1_000, scriptedLaw([劳动合同法第八十七条]));

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();

    expect(llmCalls).toBe(1);
    expect(statutes().at(-1)?.statutes[0]?.text).toBe(劳动合同法第八十七条.text);
  });
});
