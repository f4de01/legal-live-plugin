import { describe, expect, it } from 'vitest';
import { createPipeline, type PipelineDeps } from '../src/pipeline/pipeline.ts';
import { MAX_STATUTE_CHARS } from '../src/pipeline/statutes.ts';
import type { LlmBackend, LlmRequest } from '../src/llm/backend.ts';
import type { LawSearch, LawSearchRequest, Statute } from '../src/law/search.ts';
import type { GovPage, GovSearch, GovSearchRequest } from '../src/gov/search.ts';
import type { CallRecord, RoundInfo, ScreenEvent, TranscriptSegment } from '../src/pipeline/types.ts';

const 默认结论 = '可以主张赔偿，具体看工作年限和工资。';

/**
 * 替身后端：按顺序吐出预先写好的回答，每个回答切成几块模拟流式输出。
 * 要 JSON 的请求（问题总结）用 answers，不要 JSON 的请求（结论）用 concluding() 给的回答，没给就答默认结论。
 */
function scriptedLlm(...answers: string[]) {
  const conclusions: string[] = [];
  const requests: LlmRequest[] = [];
  const llm = {
    requests,
    concluding(...more: string[]) {
      conclusions.push(...more);
      return llm;
    },
    async *stream(request: LlmRequest) {
      requests.push(request);
      const answer = request.json ? answers.shift() : (conclusions.shift() ?? 默认结论);
      if (answer === undefined) throw new Error('替身后端没有更多回答');
      for (let i = 0; i < answer.length; i += 7) yield answer.slice(i, i + 7);
    },
  } satisfies LlmBackend & Record<string, unknown>;
  return llm;
}

function fixedClock(at: number) {
  return { now: () => at };
}

function said(speaker: TranscriptSegment['speaker'], atMs: number, text: string): TranscriptSegment {
  return { id: `${speaker}@${atMs}`, speaker, atMs, text, final: true };
}

/** 替身检索：不管问什么，都按顺序给出预先写好的结果，并记下收到的请求。 */
function scriptedLaw(...results: Statute[][]): LawSearch & { calls: number; requests: LawSearchRequest[] } {
  return {
    calls: 0,
    requests: [],
    search(request) {
      this.calls += 1;
      this.requests.push(request);
      const result = results.shift();
      if (result === undefined) return Promise.reject(new Error('替身检索没有更多结果'));
      return Promise.resolve(result);
    },
  };
}

/** 替身政府网站搜索：按顺序给出预先写好的结果，给完了就一直给空结果；记下收到的请求。 */
function scriptedGov(...results: GovPage[][]): GovSearch & { requests: GovSearchRequest[] } {
  return {
    requests: [],
    search(request) {
      this.requests.push(request);
      return Promise.resolve(results.shift() ?? []);
    },
  };
}

function setup(
  llm: LlmBackend,
  at = 1_000,
  law: LawSearch = scriptedLaw(...Array.from({ length: 10 }, () => [])),
  gov: GovSearch = scriptedGov(),
  timeoutsMs?: PipelineDeps['timeoutsMs'],
) {
  const events: ScreenEvent[] = [];
  const errors: unknown[] = [];
  const archived: CallRecord[] = [];
  const pipeline = createPipeline({
    llm,
    law,
    gov,
    timeoutsMs,
    clock: fixedClock(at),
    emit: (e) => events.push(e),
    onError: (error) => errors.push(error),
    archive: (record) => archived.push(record),
  });
  const summaries = () => events.filter((e) => e.type === 'summary');
  const statutes = () => events.filter((e) => e.type === 'statutes');
  const conclusions = () => events.filter((e) => e.type === 'conclusion');
  const govPages = () => events.filter((e) => e.type === 'gov');
  return { pipeline, events, summaries, statutes, conclusions, govPages, errors, archived };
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

const 上海市劳动合同条例: Statute = {
  lawName: '上海市劳动合同条例',
  article: '第四十二条',
  text: '用人单位解除劳动合同，应当依照国家和本市有关规定给予劳动者经济补偿。',
  validity: '现行有效',
  inForce: true,
  level: '地方性法规',
};

const 苏州市工伤规定: Statute = {
  lawName: '苏州市职工工伤保险实施办法',
  article: '第十条',
  text: '职工因工作遭受事故伤害，按照本办法享受工伤保险待遇。',
  validity: '现行有效',
  inForce: true,
  level: '地方政府规章',
};

const 江苏省工伤条例: Statute = {
  lawName: '江苏省实施《工伤保险条例》办法',
  article: '第五条',
  text: '本省行政区域内的用人单位应当依法参加工伤保险。',
  validity: '现行有效',
  inForce: true,
  level: '地方政府规章',
};

const 苏州 = { province: '江苏省', city: '苏州市' };
const 无锡 = { province: '江苏省', city: '无锡市' };

const 辞退 = {
  gist: '连麦者被公司口头辞退，想知道能否要赔偿',
  facts: ['在公司工作三年', '月薪八千元', '公司未出书面通知'],
  caseType: '劳动争议',
  region: 苏州,
  followUps: [
    { question: '有没有签书面劳动合同？', priority: 1 },
    { question: '公司给出的辞退理由是什么？', priority: 2 },
  ],
};
const 辞退回答 = JSON.stringify(辞退);
/** 同一案情换了检索词：同一位连麦者检索词和地域都没变时沿用上次的法规，要下一轮真检索就用它。 */
const 辞退换了检索词 = JSON.stringify({ ...辞退, searchTerms: ['经济补偿'] });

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
          region: 苏州,
        },
        regionLabel: '江苏省苏州市',
        followUps: ['有没有签书面劳动合同？', '公司给出的辞退理由是什么？'],
      },
    ]);
  });

  it('追问不超过三条，按重要性排序', async () => {
    const answer = JSON.stringify({
      gist: '朋友借钱不还',
      facts: ['借出五万元'],
      caseType: '民间借贷',
      region: 苏州,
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
      region: 苏州,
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
    const partial: TranscriptSegment = { id: '连麦者@0', speaker: '连麦者', atMs: 0, text: '我在公', final: false };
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
    pipeline.ingest(said('连麦者', 3_000, '老板没给理由。'));
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 6_000, '干了三年。'));
    await pipeline.idle();

    expect(summaries()).toHaveLength(2);
  });
});

describe('核心管线：触发规则与案情状态', () => {
  it('寒暄和口头语不刷新副屏，也不调用大模型和检索', async () => {
    const llm = scriptedLlm(辞退回答);
    const law = scriptedLaw([]);
    const { pipeline, summaries, statutes } = setup(llm, 1_000, law);

    pipeline.ingest(said('律师', 0, '好，下一位连麦的朋友，你好，能听到吗？'));
    pipeline.ingest(said('连麦者', 2_000, '喂？喂，律师，听得到吧？'));
    pipeline.ingest(said('连麦者', 4_000, '能听到能听到，律师您好。'));
    pipeline.ingest(said('连麦者', 6_000, '嗯……那个，呃。'));
    await pipeline.idle();

    expect(llm.requests).toHaveLength(0);
    expect(law.calls).toBe(0);
    expect(summaries()).toHaveLength(0);
    expect(statutes()).toHaveLength(0);
  });

  it('连麦者重复已经说过的内容时，副屏不刷新，也不调用大模型和检索', async () => {
    const llm = scriptedLlm(辞退回答);
    const law = scriptedLaw([]);
    const { pipeline, summaries } = setup(llm, 1_000, law);

    pipeline.ingest(said('连麦者', 0, '我在公司干了三年，昨天老板口头让我别来了。'));
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 5_000, '就是老板口头让我别来了嘛。'));
    pipeline.ingest(said('连麦者', 8_000, '干了三年。'));
    await pipeline.idle();

    expect(llm.requests.filter((r) => r.json)).toHaveLength(1);
    expect(law.calls).toBe(1);
    expect(summaries()).toHaveLength(1);
  });

  it('律师提问后，连麦者哪怕只答一个「对」，也算实质更新', async () => {
    const llm = scriptedLlm(辞退回答, 辞退回答);
    const { pipeline } = setup(llm);

    pipeline.ingest(said('连麦者', 0, '我在公司干了三年，昨天老板口头让我别来了。'));
    await pipeline.idle();
    pipeline.ingest(said('律师', 5_000, '签了书面劳动合同吗？'));
    pipeline.ingest(said('连麦者', 7_000, '对。'));
    await pipeline.idle();

    expect(llm.requests.filter((r) => r.json)).toHaveLength(2);
    expect(llm.requests.at(-1)?.user).toContain('对。');
  });

  it('律师问了副屏上的一条追问，这条马上从追问里消失，不等大模型', async () => {
    const llm = scriptedLlm(辞退回答);
    const { pipeline, summaries } = setup(llm);

    pipeline.ingest(said('连麦者', 0, '我在公司干了三年，昨天老板口头让我别来了。'));
    await pipeline.idle();
    pipeline.ingest(said('律师', 5_000, '你们签了书面劳动合同吗？'));
    await pipeline.idle();

    expect(llm.requests.filter((r) => r.json)).toHaveLength(1);
    expect(summaries().map((e) => e.followUps)).toEqual([
      ['有没有签书面劳动合同？', '公司给出的辞退理由是什么？'],
      ['公司给出的辞退理由是什么？'],
    ]);
  });

  it('模型又给出律师已经问过的问题时，这条不出现在追问里', async () => {
    const 再问一遍 = JSON.stringify({
      gist: '连麦者被公司口头辞退，想知道能否要赔偿',
      facts: ['在公司工作三年', '没有签书面劳动合同'],
      caseType: '劳动争议',
      region: 苏州,
      followUps: [
        { question: '月薪是多少？', priority: 1 },
        { question: '公司给出的辞退理由是什么？', priority: 2 },
      ],
    });
    const { pipeline, summaries } = setup(scriptedLlm(辞退回答, 再问一遍));

    pipeline.ingest(said('连麦者', 0, '我在公司干了三年，昨天老板口头让我别来了。'));
    await pipeline.idle();
    pipeline.ingest(said('律师', 5_000, '你一个月工资多少？月薪多少？'));
    pipeline.ingest(said('连麦者', 7_000, '合同一直没签过。'));
    await pipeline.idle();

    expect(summaries().at(-1)?.followUps).toEqual(['公司给出的辞退理由是什么？']);
  });

  it('大模型做问题总结时拿到律师问过的问题', async () => {
    const llm = scriptedLlm(辞退回答, 辞退回答);
    const { pipeline } = setup(llm);

    pipeline.ingest(said('律师', 0, '你在哪个城市？'));
    pipeline.ingest(said('连麦者', 2_000, '在苏州，我被公司辞退了。'));
    await pipeline.idle();

    expect(llm.requests[0]?.user).toContain('你在哪个城市？');
  });

  it('连麦者回答了一条追问后，这条从追问消失，答案进入已知事实', async () => {
    // 模型第二次仍把这条列为追问，副屏也不该再显示
    const 答了合同 = JSON.stringify({
      gist: '连麦者被公司口头辞退，想知道能否要赔偿',
      facts: ['在公司工作三年', '月薪八千元', '没有签书面劳动合同'],
      caseType: '劳动争议',
      region: 苏州,
      followUps: [
        { question: '有没有签书面劳动合同？', priority: 1 },
        { question: '公司给出的辞退理由是什么？', priority: 2 },
      ],
    });
    const { pipeline, summaries } = setup(scriptedLlm(辞退回答, 答了合同));

    pipeline.ingest(said('连麦者', 0, '我在公司干了三年，月薪八千，昨天老板口头让我别来了。'));
    await pipeline.idle();
    pipeline.ingest(said('律师', 5_000, '有没有签书面劳动合同？'));
    pipeline.ingest(said('连麦者', 7_000, '没签，一直没签。'));
    await pipeline.idle();

    const last = summaries().at(-1);
    expect(last?.summary.facts).toContain('没有签书面劳动合同');
    expect(last?.followUps).toEqual(['公司给出的辞退理由是什么？']);
  });

  it('连麦者改口后，总结和结论以更正后的事实为准', async () => {
    const 改口后 = JSON.stringify({
      gist: '连麦者被公司口头辞退，想知道能否要赔偿',
      facts: ['在公司工作两年', '月薪八千元'],
      caseType: '劳动争议',
      followUps: [],
    });
    const llm = scriptedLlm(辞退回答, 改口后).concluding('旧结论', '按两年算，经济补偿约一万六千元。');
    const { pipeline, summaries, conclusions } = setup(llm);

    pipeline.ingest(said('连麦者', 0, '我在公司干了三年，月薪八千，昨天老板口头让我别来了。'));
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 6_000, '不对不对，我记错了，是两年，前年进的公司。'));
    await pipeline.idle();

    expect(summaries().at(-1)?.summary.facts).toEqual(['在公司工作两年', '月薪八千元']);
    expect(conclusions().at(-1)).toMatchObject({ text: '按两年算，经济补偿约一万六千元。', done: true });
  });

  it('连麦者换了一个问题时，总结、法规和结论都切换到新问题', async () => {
    const 借钱 = JSON.stringify({
      gist: '连麦者借给朋友五万元未还，问能否起诉',
      facts: ['借出五万元', '没有借条'],
      caseType: '民间借贷',
      followUps: [{ question: '有没有转账记录？', priority: 1 }],
    });
    const 民法典第六百七十五条: Statute = {
      lawName: '中华人民共和国民法典',
      article: '第六百七十五条',
      text: '借款人应当按照约定的期限返还借款。',
      validity: '现行有效',
      inForce: true,
      level: '法律',
    };
    const llm = scriptedLlm(辞退回答, 借钱).concluding('能要赔偿。', '可以起诉要求还款。');
    const law = scriptedLaw([劳动合同法第四十七条], [民法典第六百七十五条]);
    const { pipeline, summaries, statutes, conclusions } = setup(llm, 1_000, law);

    pipeline.ingest(said('连麦者', 0, '我在公司干了三年，昨天老板口头让我别来了。'));
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 20_000, '对了律师，还有个事，我借给朋友五万块，没打借条，他一直不还。'));
    await pipeline.idle();

    expect(summaries().at(-1)?.summary.caseType).toBe('民间借贷');
    expect(statutes().at(-1)?.statutes).toEqual([民法典第六百七十五条]);
    expect(conclusions().at(-1)).toMatchObject({ text: '可以起诉要求还款。', done: true });
  });

  it('连麦者一段话还没说完、案情已有实质更新时，检索就已发起', async () => {
    const law = scriptedLaw([劳动合同法第四十七条], []);
    const { pipeline } = setup(scriptedLlm(辞退回答, 辞退回答), 1_000, law);

    pipeline.ingest(said('连麦者', 0, '我在公司干了三年，昨天老板口头让我别来了。'));
    pipeline.ingest({ id: '连麦者@4000', speaker: '连麦者', atMs: 4_000, text: '我就想问', final: false });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(law.calls).toBe(1);

    pipeline.ingest(said('连麦者', 6_000, '我就想问能不能要赔偿。'));
    await pipeline.idle();
  });
});

/** 和辞退回答一样，只是地域换成给定的；null 表示模型没识别出地域。 */
function 辞退回答在(region: { province: string; city: string } | null) {
  return JSON.stringify({ ...辞退, region });
}

describe('核心管线：地域', () => {
  it('没识别出地域时，地域显示为全国，追问第一条是问所在地', async () => {
    const { pipeline, summaries } = setup(scriptedLlm(辞退回答在(null)));

    pipeline.ingest(said('连麦者', 0, '我在公司干了三年，昨天老板口头让我别来了。'));
    await pipeline.idle();

    expect(summaries().at(-1)).toMatchObject({
      summary: { region: null },
      regionLabel: '全国',
      followUps: ['您在哪个城市？', '有没有签书面劳动合同？', '公司给出的辞退理由是什么？'],
    });
  });

  it('没识别出地域时，只检索全国性规定，检索到的地方规定不上屏', async () => {
    const law = scriptedLaw([上海市劳动合同条例, 劳动合同法第四十七条, 苏州市工伤规定]);
    const { pipeline, statutes } = setup(scriptedLlm(辞退回答在(null)), 1_000, law);

    pipeline.ingest(said('连麦者', 0, '我在公司干了三年，昨天老板口头让我别来了。'));
    await pipeline.idle();

    expect(law.requests.at(-1)?.region).toBeNull();
    expect(statutes().at(-1)?.statutes).toEqual([劳动合同法第四十七条]);
  });

  it('连麦者说出所在地后，地域更新，检索按该地域进行，只留当地和全国的规定', async () => {
    const law = scriptedLaw([上海市劳动合同条例, 苏州市工伤规定, 劳动合同法第四十七条, 江苏省工伤条例]);
    const { pipeline, summaries, statutes } = setup(scriptedLlm(辞退回答在(苏州)), 1_000, law);

    pipeline.ingest(said('连麦者', 0, '我在苏州一家公司干了三年，昨天老板口头让我别来了。'));
    await pipeline.idle();

    expect(summaries().at(-1)).toMatchObject({ summary: { region: 苏州 }, regionLabel: '江苏省苏州市' });
    expect(summaries().at(-1)?.followUps).not.toContain('您在哪个城市？');
    expect(law.requests.at(-1)?.region).toEqual(苏州);
    expect(statutes().at(-1)?.statutes).toEqual([劳动合同法第四十七条, 苏州市工伤规定, 江苏省工伤条例]);
  });

  it('律师口头问所在地、连麦者回答后，地域自动更新，之后的检索按该地域进行', async () => {
    const llm = scriptedLlm(辞退回答在(null), 辞退回答在(苏州));
    const law = scriptedLaw([劳动合同法第四十七条, 苏州市工伤规定], [劳动合同法第四十七条, 苏州市工伤规定]);
    const { pipeline, summaries, statutes } = setup(llm, 1_000, law);

    pipeline.ingest(said('连麦者', 0, '我在公司干了三年，昨天老板口头让我别来了。'));
    await pipeline.idle();
    pipeline.ingest(said('律师', 5_000, '你在哪个城市？'));
    await pipeline.idle();
    // 律师一问，问所在地这条追问就撤下，不等连麦者回答
    expect(summaries().at(-1)?.followUps).toEqual(['有没有签书面劳动合同？', '公司给出的辞退理由是什么？']);

    pipeline.ingest(said('连麦者', 7_000, '苏州。'));
    await pipeline.idle();

    expect(llm.requests.filter((r) => r.json).at(-1)?.user).toContain('苏州。');
    expect(summaries().map((e) => e.regionLabel)).toEqual(['全国', '全国', '江苏省苏州市']);
    expect(summaries().at(-1)?.summary.region).toEqual(苏州);
    expect(law.requests.map((r) => r.region)).toEqual([null, 苏州]);
    expect(statutes().map((e) => e.statutes)).toEqual([[劳动合同法第四十七条], [劳动合同法第四十七条, 苏州市工伤规定]]);
  });

  it('连麦者中途更正所在地后，地域改过来，原先所在地的地方规定不再上屏', async () => {
    const llm = scriptedLlm(辞退回答在(苏州), 辞退回答在(无锡));
    const law = scriptedLaw([苏州市工伤规定, 江苏省工伤条例], [苏州市工伤规定, 江苏省工伤条例]);
    const gov = scriptedGov();
    const { pipeline, summaries, statutes } = setup(llm, 1_000, law, gov);

    pipeline.ingest(said('连麦者', 0, '我在苏州一家公司干了三年，昨天老板口头让我别来了。'));
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 6_000, '不对，我说错了，公司在无锡，我是在无锡上班。'));
    await pipeline.idle();

    expect(summaries().map((e) => e.summary.region)).toEqual([苏州, 无锡]);
    expect(summaries().map((e) => e.regionLabel)).toEqual(['江苏省苏州市', '江苏省无锡市']);
    expect(law.requests.map((r) => r.region)).toEqual([苏州, 无锡]);
    expect(gov.requests.map((r) => r.region)).toEqual([苏州, 无锡]);
    expect(statutes().at(-1)?.statutes).toEqual([江苏省工伤条例]);
  });

  it('律师问过所在地、连麦者没答出来时，下一次总结问所在地重新排回追问第一条', async () => {
    const llm = scriptedLlm(辞退回答在(null), 辞退回答在(null));
    const { pipeline, summaries } = setup(llm);

    pipeline.ingest(said('连麦者', 0, '我在公司干了三年，昨天老板口头让我别来了。'));
    await pipeline.idle();
    pipeline.ingest(said('律师', 5_000, '你在哪个城市？'));
    pipeline.ingest(said('连麦者', 7_000, '这个重要吗？我就想知道能不能要到钱。'));
    await pipeline.idle();

    expect(summaries().map((e) => e.followUps[0])).toEqual(['您在哪个城市？', '有没有签书面劳动合同？', '您在哪个城市？']);
  });

  it('识别出地域后，模型某次总结没写地域时，地域保持不变，不退回全国', async () => {
    const llm = scriptedLlm(辞退回答在(苏州), 辞退回答在(null));
    const law = scriptedLaw([苏州市工伤规定], [苏州市工伤规定]);
    const { pipeline, summaries, statutes } = setup(llm, 1_000, law);

    pipeline.ingest(said('连麦者', 0, '我在苏州一家公司干了三年，昨天老板口头让我别来了。'));
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 6_000, '老板也没给任何理由。'));
    await pipeline.idle();

    expect(summaries().map((e) => e.regionLabel)).toEqual(['江苏省苏州市', '江苏省苏州市']);
    expect(summaries().at(-1)?.followUps).not.toContain('您在哪个城市？');
    // 地域没退回全国，第二轮的检索词和地域都和第一轮一样，沿用第一轮查到的
    expect(law.requests.map((r) => r.region)).toEqual([苏州]);
    expect(statutes().map((e) => e.statutes)).toEqual([[苏州市工伤规定], [苏州市工伤规定]]);
  });
});

describe('核心管线：法规原文', () => {
  it('模型在问题总结里给了检索词时，法规检索用检索词查，不用口语的一句话概括', async () => {
    const llm = scriptedLlm(JSON.stringify({ ...辞退, searchTerms: ['违法解除劳动合同', '赔偿金'] }));
    const law = scriptedLaw([劳动合同法第八十七条]);
    const { pipeline, summaries } = setup(llm, 1_000, law);

    pipeline.ingest(said('连麦者', 0, '我在公司干了三年，昨天老板口头让我别来了。'));
    await pipeline.idle();

    expect(law.requests.map((r) => r.query)).toEqual(['违法解除劳动合同 赔偿金']);
    // 检索词不上副屏
    expect(summaries().at(-1)?.summary).not.toHaveProperty('searchTerms');
  });

  it('案由不拼进检索请求：只带检索词和地域', async () => {
    // #19 实测：劳动案拼上「劳动争议」只查到仲裁程序规定，不拼才查到劳动合同法第八十七条
    const llm = scriptedLlm(JSON.stringify({ ...辞退, searchTerms: ['用人单位违法解除劳动合同', '赔偿金'] }));
    const law = scriptedLaw([劳动合同法第八十七条]);
    const { pipeline } = setup(llm, 1_000, law);

    pipeline.ingest(said('连麦者', 0, '我在苏州一家公司干了三年，昨天老板口头让我别来了。'));
    await pipeline.idle();

    expect(law.requests).toEqual([{ query: '用人单位违法解除劳动合同 赔偿金', region: 苏州 }]);
  });

  it.each([
    ['没给检索词', undefined],
    ['检索词全是空格', '  '],
    ['检索词是空数组', []],
    ['检索词既不是字符串也不是字符串数组', { terms: '违法解除' }],
  ])('%s时，法规检索退回用一句话概括去查', async (_case, searchTerms) => {
    const llm = scriptedLlm(JSON.stringify({ ...辞退, searchTerms }));
    const law = scriptedLaw([劳动合同法第八十七条]);
    const { pipeline } = setup(llm, 1_000, law);

    pipeline.ingest(said('连麦者', 0, '我在公司干了三年，昨天老板口头让我别来了。'));
    await pipeline.idle();

    expect(law.requests.map((r) => r.query)).toEqual(['连麦者被公司口头辞退，想知道能否要赔偿']);
  });

  it('检索词是一句字符串、或数组里混着认不出的项时，认得出的照常用', async () => {
    const llm = scriptedLlm(
      JSON.stringify({ ...辞退, searchTerms: ' 违法解除劳动合同 赔偿金 ' }),
      JSON.stringify({ ...辞退, searchTerms: [null, '违法解除劳动合同', 3, ' ', '经济补偿'] }),
    );
    const law = scriptedLaw([劳动合同法第八十七条], [劳动合同法第八十七条]);
    const { pipeline } = setup(llm, 1_000, law);

    pipeline.ingest(said('连麦者', 0, '我在公司干了三年，昨天老板口头让我别来了。'));
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 5_000, '老板也没给任何理由。'));
    await pipeline.idle();

    expect(law.requests.map((r) => r.query)).toEqual(['违法解除劳动合同 赔偿金', '违法解除劳动合同 经济补偿']);
  });

  it('问题总结之后，副屏收到检索返回的法规原文，条文一字不改', async () => {
    const law = scriptedLaw([劳动合同法第四十七条, 劳动合同法第八十七条]);
    const { pipeline, statutes } = setup(scriptedLlm(辞退回答), 42_000, law);

    pipeline.ingest(said('连麦者', 0, '我在公司干了三年，昨天老板口头说让我明天别来了。'));
    await pipeline.idle();

    expect(statutes()).toEqual([
      { type: 'statutes', at: 42_000, statutes: [劳动合同法第四十七条, 劳动合同法第八十七条] },
    ]);
  });

  it('条文带着大段附件时只留开头，停在句末并写明截断和原来的字数；写结论的请求也只拿到这一份，条号照样核对得上', async () => {
    const 附件 = '附件里的一句话。'.repeat(20_000);
    const 带附件: Statute = { ...劳动合同法第四十七条, text: `${劳动合同法第四十七条.text}\n${附件}尾巴` };
    const llm = scriptedLlm(辞退回答).concluding('依据《中华人民共和国劳动合同法》第四十七条，可以主张经济补偿。');
    const { pipeline, statutes, conclusions } = setup(llm, 1_000, scriptedLaw([带附件, 劳动合同法第八十七条]));

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();

    const [cut, whole] = statutes().at(-1)?.statutes ?? [];
    expect(whole).toEqual(劳动合同法第八十七条);
    const [kept = '', note = ''] = cut?.text.split('\n（检索返回') ?? [];
    expect(带附件.text.startsWith(kept)).toBe(true);
    expect(kept.startsWith(劳动合同法第四十七条.text)).toBe(true);
    expect(kept.endsWith('。')).toBe(true);
    expect(kept.length).toBeLessThanOrEqual(MAX_STATUTE_CHARS);
    expect(note).toContain(`共 ${带附件.text.length} 字`);
    expect(note).toContain('省略');
    const request = llm.requests.find((r) => !r.json)?.user ?? '';
    expect(request).toContain(cut?.text);
    expect(request.length).toBeLessThan(MAX_STATUTE_CHARS * 2);
    expect(conclusions().at(-1)).toMatchObject({ done: true, citations: [{ check: 'verified' }] });
  });

  it('条文刚好到上限时一字不改；整篇没有句号也没有换行时在上限处截', async () => {
    const 到上限: Statute = { ...劳动合同法第四十七条, text: '条'.repeat(MAX_STATUTE_CHARS) };
    const 超一字: Statute = { ...劳动合同法第八十七条, text: '条'.repeat(MAX_STATUTE_CHARS + 1) };
    const { pipeline, statutes } = setup(scriptedLlm(辞退回答), 1_000, scriptedLaw([到上限, 超一字]));

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();

    const [same, cut] = statutes().at(-1)?.statutes ?? [];
    expect(same).toEqual(到上限);
    expect(cut?.text.split('\n')[0]).toBe('条'.repeat(MAX_STATUTE_CHARS));
    expect(cut?.text).toContain(`共 ${MAX_STATUTE_CHARS + 1} 字`);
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
    const 地方性法规: Statute = { ...劳动合同法第四十七条, lawName: '江苏省劳动合同条例', level: '地方性法规' };
    const law = scriptedLaw([行业规定, 地方性法规, 司法解释, 劳动合同法第八十七条]);
    const { pipeline, statutes } = setup(scriptedLlm(辞退回答), 1_000, law);

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();

    expect(statutes().at(-1)?.statutes).toEqual([劳动合同法第八十七条, 司法解释, 地方性法规, 行业规定]);
  });

  it('检索出错时，副屏上已有的法规保持不动，管线继续工作', async () => {
    const law = scriptedLaw([劳动合同法第四十七条]); // 第二次检索没有结果可给，替身会报错
    const { pipeline, statutes, summaries, errors } = setup(scriptedLlm(辞退回答, 辞退换了检索词), 1_000, law);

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

  it('法规原文不经大模型：法规上屏之前，大模型只被调用来做问题总结', async () => {
    const llm = scriptedLlm(辞退回答);
    let llmCallsWhenShown = 0;
    const events: ScreenEvent[] = [];
    const pipeline = createPipeline({
      llm,
      law: scriptedLaw([劳动合同法第八十七条]),
      gov: scriptedGov(),
      clock: fixedClock(1_000),
      emit: (e) => {
        if (e.type === 'statutes') llmCallsWhenShown = llm.requests.length;
        events.push(e);
      },
    });

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();

    expect(llmCallsWhenShown).toBe(1);
    const shown = events.find((e) => e.type === 'statutes');
    expect(shown?.statutes[0]?.text).toBe(劳动合同法第八十七条.text);
  });
});

describe('核心管线：同一位连麦者检索词和地域没变时沿用上次的法规', () => {
  const 检索词 = (searchTerms: string | string[], region: typeof 苏州 | null = 苏州) => JSON.stringify({ ...辞退, region, searchTerms });

  it('两轮检索词和地域相同：只检索一次，两轮副屏都有法规、都写结论', async () => {
    const llm = scriptedLlm(检索词(['违法解除劳动合同', '赔偿金']), 检索词(' 违法解除劳动合同   赔偿金 ')).concluding('第一版', '第二版');
    const law = scriptedLaw([劳动合同法第八十七条], [劳动合同法第四十七条]);
    const { pipeline, statutes, conclusions } = setup(llm, 1_000, law);

    pipeline.ingest(said('连麦者', 0, '我在苏州的公司干了三年，老板口头让我别来了。'));
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 5_000, '月薪八千。'));
    await pipeline.idle();

    expect(law.calls).toBe(1);
    expect(statutes().map((e) => e.statutes)).toEqual([[劳动合同法第八十七条], [劳动合同法第八十七条]]);
    expect(conclusions().filter((e) => e.done).map((e) => e.text)).toEqual(['第一版', '第二版']);
  });

  // 下面三条是沿用的边界：改动前每轮都真检索，本来就成立；写下来防沿用的范围放得过宽
  it('检索词或地域有一样变了：各检索一次（回归保护）', async () => {
    const llm = scriptedLlm(检索词('违法解除劳动合同'), 检索词('经济补偿'), 检索词('经济补偿', 无锡));
    const law = scriptedLaw([劳动合同法第八十七条], [劳动合同法第四十七条], [劳动合同法第四十七条]);
    const { pipeline } = setup(llm, 1_000, law);

    pipeline.ingest(said('连麦者', 0, '我在苏州的公司干了三年，老板口头让我别来了。'));
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 5_000, '月薪八千。'));
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 9_000, '说错了，公司在无锡。'));
    await pipeline.idle();

    expect(law.requests).toEqual([
      { query: '违法解除劳动合同', region: 苏州 },
      { query: '经济补偿', region: 苏州 },
      { query: '经济补偿', region: 无锡 },
    ]);
  });

  it('上次同样的检索出错了：下一轮照样真检索（回归保护）', async () => {
    let calls = 0;
    const law: LawSearch = {
      search() {
        calls += 1;
        return calls === 1 ? Promise.reject(new Error('法睿出错')) : Promise.resolve([劳动合同法第八十七条]);
      },
    };
    const { pipeline, statutes } = setup(scriptedLlm(检索词('违法解除劳动合同'), 检索词('违法解除劳动合同')), 1_000, law);

    pipeline.ingest(said('连麦者', 0, '我在苏州的公司干了三年，老板口头让我别来了。'));
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 5_000, '月薪八千。'));
    await pipeline.idle();

    expect(calls).toBe(2);
    expect(statutes().map((e) => e.statutes)).toEqual([[劳动合同法第八十七条]]);
  });

  it('切到下一位后，同样的检索词和地域照样真检索（回归保护）', async () => {
    const law = scriptedLaw([劳动合同法第八十七条], [劳动合同法第四十七条]);
    const { pipeline, statutes } = setup(scriptedLlm(检索词('违法解除劳动合同'), 检索词('违法解除劳动合同')), 1_000, law);

    pipeline.ingest(said('连麦者', 0, '我在苏州的公司干了三年，老板口头让我别来了。'));
    await pipeline.idle();
    pipeline.nextCaller();
    pipeline.ingest(said('连麦者', 0, '我在苏州的公司干了三年，老板口头让我别来了。'));
    await pipeline.idle();

    expect(law.calls).toBe(2);
    expect(statutes().at(-1)?.statutes).toEqual([劳动合同法第四十七条]);
  });

  it('重新查不沿用，照旧真检索；之后同样的检索词沿用重新查到的', async () => {
    const llm = scriptedLlm(检索词('违法解除劳动合同'), 检索词('违法解除劳动合同'));
    const law = scriptedLaw([劳动合同法第八十七条], [劳动合同法第四十七条]);
    const { pipeline, statutes } = setup(llm, 1_000, law);

    pipeline.ingest(said('连麦者', 0, '我在苏州的公司干了三年，老板口头让我别来了。'));
    await pipeline.idle();
    pipeline.recheck();
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 5_000, '月薪八千。'));
    await pipeline.idle();

    expect(law.calls).toBe(2);
    expect(statutes().map((e) => e.statutes)).toEqual([[劳动合同法第八十七条], [劳动合同法第四十七条], [劳动合同法第四十七条]]);
  });

  it('沿用的一轮法规上屏，检索指示和真检索成功一样恢复正常', async () => {
    let calls = 0;
    const law: LawSearch = {
      search() {
        calls += 1;
        return calls === 2 ? Promise.reject(new Error('HTTP 500')) : Promise.resolve([劳动合同法第八十七条]);
      },
    };
    const llm = scriptedLlm(检索词('违法解除劳动合同'), 检索词('经济补偿'), 检索词('违法解除劳动合同'));
    const { pipeline, events, statutes } = setup(llm, 1_000, law);

    pipeline.ingest(said('连麦者', 0, '我在苏州的公司干了三年，老板口头让我别来了。'));
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 5_000, '月薪八千。'));
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 9_000, '公司没给书面通知。'));
    await pipeline.idle();

    expect(calls).toBe(2);
    expect(statutes()).toHaveLength(2);
    expect(searchStatus(events)).toEqual(['法律检索出错：HTTP 500', '正常']);
  });

  it('每一轮（含重新查）报一次用的检索词、地域，和是真检索还是沿用', async () => {
    const llm = scriptedLlm(检索词('违法解除劳动合同'), 检索词('  违法解除劳动合同 '));
    const law = scriptedLaw([劳动合同法第八十七条], [劳动合同法第四十七条]);
    const used: unknown[] = [];
    const pipeline = createPipeline({
      llm,
      law,
      gov: scriptedGov(),
      clock: fixedClock(1_000),
      emit: () => {},
      lawSearched: (search, round) => used.push({ round: round.id, ...search }),
    });

    pipeline.ingest(said('连麦者', 0, '我在苏州的公司干了三年，老板口头让我别来了。'));
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 5_000, '月薪八千。'));
    await pipeline.idle();
    pipeline.recheck();
    await pipeline.idle();

    expect(used).toEqual([
      { round: 1, query: '违法解除劳动合同', region: 苏州, reused: false },
      { round: 2, query: '违法解除劳动合同', region: 苏州, reused: true },
      { round: 3, query: '违法解除劳动合同', region: 苏州, reused: false },
    ]);
  });
});

const 苏州工伤认定指南: GovPage = {
  title: '苏州市工伤认定办事指南',
  url: 'https://hrss.suzhou.gov.cn/jsszhrss/bszn/202401/gsrd.shtml',
  snippet: '申请工伤认定应当提交工伤认定申请表、劳动关系证明……',
};

describe('核心管线：政府网站搜索', () => {
  it('问题总结之后，副屏收到政府网站搜索的结果，带标题和来源链接，搜索按地域进行', async () => {
    const gov = scriptedGov([苏州工伤认定指南]);
    const { pipeline, govPages } = setup(scriptedLlm(辞退回答在(苏州)), 42_000, undefined, gov);

    pipeline.ingest(said('连麦者', 0, '我在苏州一家公司上班，干活时把手弄伤了。'));
    await pipeline.idle();

    expect(gov.requests.map((r) => r.region)).toEqual([苏州]);
    expect(govPages()).toEqual([{ type: 'gov', at: 42_000, pages: [苏州工伤认定指南] }]);
  });

  it('政府网站搜索出错时，法规原文和结论照常上屏，副屏上已有的搜索结果保持不动', async () => {
    let calls = 0;
    const gov: GovSearch = {
      search() {
        calls += 1;
        return calls === 1 ? Promise.resolve([苏州工伤认定指南]) : Promise.reject(new Error('搜索接口超时'));
      },
    };
    const law = scriptedLaw([劳动合同法第四十七条], [劳动合同法第四十七条]);
    const { pipeline, govPages, statutes, conclusions, errors } = setup(scriptedLlm(辞退回答, 辞退回答), 1_000, law, gov);

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 3_000, '干了三年。'));
    await pipeline.idle();

    expect(govPages().map((e) => e.pages)).toEqual([[苏州工伤认定指南]]);
    expect(statutes()).toHaveLength(2);
    expect(conclusions().filter((e) => e.done)).toHaveLength(2);
    expect(errors).toHaveLength(1);
  });

  it('前一次搜索还没回来、案情已经更新时，晚到的旧搜索结果不覆盖新的', async () => {
    let releaseFirst!: () => void;
    const firstHeld = new Promise<void>((resolve) => (releaseFirst = resolve));
    const 旧结果: GovPage = { title: '旧的', url: 'https://www.gov.cn/old', snippet: '' };
    let calls = 0;
    const gov: GovSearch = {
      async search() {
        calls += 1;
        if (calls === 1) {
          await firstHeld;
          return [旧结果];
        }
        return [苏州工伤认定指南];
      },
    };
    const { pipeline, govPages } = setup(scriptedLlm(辞退回答, 辞退回答), 1_000, undefined, gov);

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    pipeline.ingest(said('连麦者', 3_000, '干了三年。'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    releaseFirst();
    await pipeline.idle();

    expect(govPages().map((e) => e.pages)).toEqual([[苏州工伤认定指南]]);
  });
});

describe('核心管线：结论与引用核对', () => {
  it('法规原文之后，结论边生成边上屏，引用全部命中时都标为核对通过并附原文', async () => {
    const 结论 =
      '能要赔偿。你在公司干了三年、月薪八千，老板口头辞退又没给理由，属于违法解除。' +
      '依照《中华人民共和国劳动合同法》第八十七条，可以按《中华人民共和国劳动合同法》第四十七条的标准加倍，约四万八千元。';
    const llm = scriptedLlm(辞退回答).concluding(结论);
    const law = scriptedLaw([劳动合同法第四十七条, 劳动合同法第八十七条]);
    const { pipeline, events, conclusions } = setup(llm, 1_000, law);

    pipeline.ingest(said('连麦者', 0, '我在公司干了三年，月薪八千，昨天老板口头说让我明天别来了。'));
    await pipeline.idle();

    const shown = conclusions();
    expect(shown.length).toBeGreaterThan(1);
    expect(shown.slice(0, -1).every((e) => !e.done && 结论.startsWith(e.text))).toBe(true);
    expect(shown.at(-1)).toEqual({
      type: 'conclusion',
      at: 1_000,
      text: 结论,
      done: true,
      citations: [
        {
          cited: '《中华人民共和国劳动合同法》第八十七条',
          start: 结论.indexOf('《中华人民共和国劳动合同法》第八十七条'),
          check: 'verified',
          statute: 劳动合同法第八十七条,
        },
        {
          cited: '《中华人民共和国劳动合同法》第四十七条',
          start: 结论.indexOf('《中华人民共和国劳动合同法》第四十七条'),
          check: 'verified',
          statute: 劳动合同法第四十七条,
        },
      ],
    });
    // 政府网站搜索和法规检索同时发起，先后不定，不算在三段里
    expect(events.map((e) => e.type).filter((t) => t !== 'transcript' && t !== 'gov').filter((t, i, all) => t !== all[i - 1])).toEqual([
      'summary',
      'statutes',
      'conclusion',
    ]);
  });

  it('引用了检索结果之外的法条时，结论里保留这条引用，标为未核实', async () => {
    const 结论 =
      '能要赔偿。依照《中华人民共和国劳动合同法》第八十七条可以要求赔偿金；' +
      '另据《中华人民共和国劳动法》第二十八条，还可以主张经济补偿。';
    const llm = scriptedLlm(辞退回答).concluding(结论);
    const { pipeline, conclusions } = setup(llm, 1_000, scriptedLaw([劳动合同法第八十七条]));

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();

    const final = conclusions().at(-1);
    expect(final?.text).toBe(结论);
    expect(final?.done && final.citations).toEqual([
      { cited: '《中华人民共和国劳动合同法》第八十七条', start: 结论.indexOf('《中华人民共和国劳动合同法》'), check: 'verified', statute: 劳动合同法第八十七条 },
      { cited: '《中华人民共和国劳动法》第二十八条', start: 结论.indexOf('《中华人民共和国劳动法》'), check: 'unverified' },
    ]);
  });

  it('同一部法规引用了检索结果里没有的条号，也算未核实', async () => {
    const 结论 = '能要赔偿，依照《中华人民共和国劳动合同法》第四十八条。';
    const llm = scriptedLlm(辞退回答).concluding(结论);
    const { pipeline, conclusions } = setup(llm, 1_000, scriptedLaw([劳动合同法第八十七条]));

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();

    const final = conclusions().at(-1);
    expect(final?.done && final.citations.map((c) => c.check)).toEqual(['unverified']);
  });

  it('引用了检索结果标明已失效的法规时，标为已失效并附原文', async () => {
    const 结论 = '公司不能随意辞退。《国营企业辞退违纪职工暂行规定》第二条只允许辞退违纪职工。';
    const llm = scriptedLlm(辞退回答).concluding(结论);
    const { pipeline, conclusions } = setup(llm, 1_000, scriptedLaw([劳动合同法第四十七条, 已失效的条例]));

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();

    const final = conclusions().at(-1);
    expect(final?.done && final.citations).toEqual([
      { cited: '《国营企业辞退违纪职工暂行规定》第二条', start: 结论.indexOf('《'), check: 'not-in-force', statute: 已失效的条例 },
    ]);
  });

  it('检索结果的法规名称带版本后缀（如「（2012年修正）」）时，结论里不带后缀的引用仍能核对通过', async () => {
    const 带版本的第四十八条: Statute = {
      lawName: '中华人民共和国劳动合同法（2012年修正）',
      article: '第四十八条',
      text: '用人单位违反本法规定解除或者终止劳动合同，劳动者要求继续履行劳动合同的，用人单位应当继续履行。',
      validity: '现行有效',
      inForce: true,
      level: '法律',
    };
    const 结论 = '可以要求继续履行，依照《中华人民共和国劳动合同法》第四十八条；也可以依照劳动合同法第四十八条要赔偿金。';
    const llm = scriptedLlm(辞退回答).concluding(结论);
    const { pipeline, conclusions } = setup(llm, 1_000, scriptedLaw([带版本的第四十八条]));

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();

    const final = conclusions().at(-1);
    expect(final?.done && final.citations.map(({ cited, check }) => ({ cited, check }))).toEqual([
      { cited: '《中华人民共和国劳动合同法》第四十八条', check: 'verified' },
      { cited: '劳动合同法第四十八条', check: 'verified' },
    ]);
  });

  it('引用的法规名称省掉「中华人民共和国」、条号写成阿拉伯数字，仍能核对通过', async () => {
    const 结论 = '能要赔偿，依照《劳动合同法》第 87 条。';
    const llm = scriptedLlm(辞退回答).concluding(结论);
    const { pipeline, conclusions } = setup(llm, 1_000, scriptedLaw([劳动合同法第四十七条, 劳动合同法第八十七条]));

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();

    const final = conclusions().at(-1);
    expect(final?.done && final.citations).toEqual([
      { cited: '《劳动合同法》第 87 条', start: 结论.indexOf('《'), check: 'verified', statute: 劳动合同法第八十七条 },
    ]);
  });

  it('写结论时，模型拿到连麦者的原话和本次检索返回的法规原文', async () => {
    const llm = scriptedLlm(辞退回答);
    const { pipeline } = setup(llm, 1_000, scriptedLaw([劳动合同法第八十七条]));

    pipeline.ingest(said('连麦者', 0, '我在装修公司干了三年，老板口头让我别来了。'));
    await pipeline.idle();

    const request = llm.requests.at(-1);
    expect(request?.json).toBe(false);
    expect(request?.user).toContain('我在装修公司干了三年，老板口头让我别来了。');
    expect(request?.user).toContain(劳动合同法第八十七条.text);
  });

  it('结论还没写完、案情更新后新的法规已上屏时，旧结论不再上屏', async () => {
    let releaseFirst!: () => void;
    const firstHeld = new Promise<void>((resolve) => (releaseFirst = resolve));
    let conclusionCalls = 0;
    const llm: LlmBackend = {
      async *stream(request) {
        if (request.json) {
          yield 辞退回答;
          return;
        }
        conclusionCalls += 1;
        if (conclusionCalls === 1) {
          yield '旧结论开头';
          await firstHeld;
          yield '旧结论结尾';
          return;
        }
        yield '新结论';
      },
    };
    const { pipeline, conclusions } = setup(llm, 1_000, scriptedLaw([劳动合同法第四十七条], [劳动合同法第八十七条]));

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    pipeline.ingest(said('连麦者', 3_000, '干了三年。'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    releaseFirst();
    await pipeline.idle();

    const texts = conclusions().map((e) => e.text);
    expect(texts.at(-1)).toBe('新结论');
    expect(texts).not.toContain('旧结论开头旧结论结尾');
  });

  it('结论生成出错时，副屏上已有的法规原文保持不动，管线继续工作', async () => {
    let conclusionCalls = 0;
    const llm: LlmBackend = {
      async *stream(request) {
        if (request.json) {
          yield 辞退回答;
          return;
        }
        conclusionCalls += 1;
        if (conclusionCalls === 1) throw new Error('模型断线');
        yield 默认结论;
      },
    };
    const { pipeline, statutes, conclusions, errors } = setup(
      llm,
      1_000,
      scriptedLaw([劳动合同法第四十七条], [劳动合同法第四十七条]),
    );

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 3_000, '干了三年。'));
    await pipeline.idle();

    expect(errors).toHaveLength(1);
    expect(statutes()).toHaveLength(2);
    expect(conclusions().at(-1)).toMatchObject({ text: 默认结论, done: true });
  });

  it('连写的条号、「该法第X条」、不带书名号的检索结果法规名，也逐条核对', async () => {
    const 结论 =
      '能要赔偿。依照《劳动合同法》第八十七条、第四十七条，可以要求双倍；该法第四十八条另有规定。' +
      '中华人民共和国劳动合同法第四十七条按工作年限计算。';
    const llm = scriptedLlm(辞退回答).concluding(结论);
    const { pipeline, conclusions } = setup(llm, 1_000, scriptedLaw([劳动合同法第四十七条, 劳动合同法第八十七条]));

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();

    const final = conclusions().at(-1);
    expect(final?.done && final.citations.map(({ cited, start, check }) => ({ cited, start, check }))).toEqual([
      { cited: '《劳动合同法》第八十七条', start: 结论.indexOf('《'), check: 'verified' },
      { cited: '第四十七条', start: 结论.indexOf('第四十七条'), check: 'verified' },
      { cited: '该法第四十八条', start: 结论.indexOf('该法'), check: 'unverified' },
      { cited: '中华人民共和国劳动合同法第四十七条', start: 结论.indexOf('中华人民共和国'), check: 'verified' },
    ]);
  });
});

describe('核心管线：名称里套着法规名的引用核对', () => {
  /** 法睿返回的名称里，套着的法规名用《》。 */
  const 婚姻家庭编解释第七十八条: Statute = {
    lawName: '最高人民法院关于适用《中华人民共和国民法典》婚姻家庭编的解释（一）',
    article: '第七十八条',
    text: '夫妻一方未经另一方同意出售夫妻共同所有的房屋，第三人善意购买、支付合理对价并已办理不动产登记，另一方主张追回该房屋的，人民法院不予支持。',
    validity: '现行有效',
    inForce: true,
    level: '司法解释',
  };
  const 民法典第一千零八十七条: Statute = {
    lawName: '中华人民共和国民法典',
    article: '第一千零八十七条',
    text: '离婚时，夫妻的共同财产由双方协议处理；协议不成的，由人民法院根据财产的具体情况，按照照顾子女、女方和无过错方权益的原则判决。',
    validity: '现行有效',
    inForce: true,
    level: '法律',
  };
  const 写法 = [
    ['外层《》内层《》', '《最高人民法院关于适用《中华人民共和国民法典》婚姻家庭编的解释（一）》'],
    ['外层《》内层〈〉', '《最高人民法院关于适用〈中华人民共和国民法典〉婚姻家庭编的解释（一）》'],
    // 回归保护：和检索结果一字不差的这种写法，#24 之前就核对得出，不拿来证明 #24
    ['不加外层书名号、内层《》（回归保护）', '最高人民法院关于适用《中华人民共和国民法典》婚姻家庭编的解释（一）'],
    ['不加外层书名号、内层〈〉', '最高人民法院关于适用〈中华人民共和国民法典〉婚姻家庭编的解释（一）'],
  ] as const;

  async function citationsOf(结论: string, found: Statute[]) {
    const llm = scriptedLlm(辞退回答).concluding(结论);
    const { pipeline, conclusions } = setup(llm, 1_000, scriptedLaw(found));
    pipeline.ingest(said('连麦者', 0, '我们要离婚，房子怎么分。'));
    await pipeline.idle();
    const final = conclusions().at(-1);
    return final?.done && final.citations.map(({ cited, start, check }) => ({ cited, start, check }));
  }

  it.each(写法)('%s：检索结果里有这条，核对通过，引用从名称开头到条号结尾', async (_, 名称) => {
    const 结论 = `对方擅自卖房，买方善意的追不回来，依照${名称}第七十八条。`;
    expect(await citationsOf(结论, [婚姻家庭编解释第七十八条])).toEqual([
      { cited: `${名称}第七十八条`, start: 结论.indexOf(名称), check: 'verified' },
    ]);
  });

  // 同一部法规里有一条核对通过，才说明名称认对了、未核实的那条是条号不在检索结果里
  it.each(写法)('%s：同一部法规里检索结果没有的那一条标为未核实，有的那一条核对通过', async (_, 名称) => {
    const 结论 = `擅自卖房追不回，夫妻债务另说，依照${名称}第七十八条、第三十三条。`;
    expect(await citationsOf(结论, [婚姻家庭编解释第七十八条])).toEqual([
      { cited: `${名称}第七十八条`, start: 结论.indexOf(名称), check: 'verified' },
      { cited: '第三十三条', start: 结论.indexOf('第三十三条'), check: 'unverified' },
    ]);
  });

  it('名称里套着《》、整部不在检索结果里的法规，带条号引用时标为未核实，不被跳过', async () => {
    const 名称 = '《最高人民法院办公厅关于印发《人民法院审理涉未成年人民事案件工作指引》的通知》';
    const 结论 = `孩子跟谁要看孩子意愿，依照${名称}第十八条。`;
    expect(await citationsOf(结论, [婚姻家庭编解释第七十八条])).toEqual([
      { cited: `${名称}第十八条`, start: 结论.indexOf(名称), check: 'unverified' },
    ]);
  });

  it('内层的法规名单独引用时，按那部法规核对，不被外层名称吞掉', async () => {
    const 结论 =
      '房子按照顾女方的原则分，依照《中华人民共和国民法典》第一千零八十七条；' +
      '擅自卖掉的追不回，依照《最高人民法院关于适用〈中华人民共和国民法典〉婚姻家庭编的解释（一）》第七十八条。';
    expect(await citationsOf(结论, [民法典第一千零八十七条, 婚姻家庭编解释第七十八条])).toEqual([
      { cited: '《中华人民共和国民法典》第一千零八十七条', start: 结论.indexOf('《中华'), check: 'verified' },
      {
        cited: '《最高人民法院关于适用〈中华人民共和国民法典〉婚姻家庭编的解释（一）》第七十八条',
        start: 结论.indexOf('《最高'),
        check: 'verified',
      },
    ]);
  });

  // 回归保护：#24 之前只认不套书名号的名称，本来就不会吞；防套一层书名号的匹配回溯过头
  it('外层书名号没写完，后面另一处《》引用不被当成它的内层名称吞掉（回归保护）', async () => {
    const 劳动法第三条: Statute = { ...民法典第一千零八十七条, lawName: '中华人民共和国劳动法', article: '第三条', text: '劳动者享有平等就业和选择职业的权利。' };
    const 结论 = '依照《关于适用《民法典》的解释第七条，以及《劳动法》第三条。';
    expect(await citationsOf(结论, [劳动法第三条])).toEqual([
      { cited: '《劳动法》第三条', start: 结论.indexOf('《劳动法》'), check: 'verified' },
    ]);
  });

  it('套书名号的法规后接「、第X条」「该法第X条」，按该法规核对', async () => {
    const 结论 =
      '依照《最高人民法院关于适用《中华人民共和国民法典》婚姻家庭编的解释（一）》第三十三条、第七十八条；' +
      '该法第七十八条也写明了。';
    expect(await citationsOf(结论, [婚姻家庭编解释第七十八条])).toEqual([
      {
        cited: '《最高人民法院关于适用《中华人民共和国民法典》婚姻家庭编的解释（一）》第三十三条',
        start: 结论.indexOf('《最高'),
        check: 'unverified',
      },
      { cited: '第七十八条', start: 结论.indexOf('第七十八条'), check: 'verified' },
      { cited: '该法第七十八条', start: 结论.indexOf('该法'), check: 'verified' },
    ]);
  });
});

/** 连麦者还没说出法律问题时模型给的总结：明确写着没有法律问题，检索词空着，追问照样给了。 */
function 调试设备回答(gist: string, region: { province: string; city: string } | null = null) {
  return JSON.stringify({
    gist,
    facts: [],
    caseType: '其他',
    region,
    hasLegalQuestion: false,
    searchTerms: [],
    followUps: [{ question: '您想咨询什么法律问题？', priority: 1 }],
  });
}

describe('核心管线：连麦者还没说出法律问题', () => {
  it('开头几句都没有法律问题：副屏只有问题总结、没有追问，不检索法规、不搜政府网站、不写结论', async () => {
    const llm = scriptedLlm(调试设备回答('连麦者在调试连麦声音'), 调试设备回答('连麦者反映直播间听不到律师的声音'));
    const law = scriptedLaw([劳动合同法第四十七条], [劳动合同法第八十七条]);
    const gov = scriptedGov();
    const { pipeline, summaries, statutes, conclusions, govPages, events } = setup(llm, 1_000, law, gov);

    pipeline.ingest(said('连麦者', 0, '没声音啊，你个渣皮。'));
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 8_000, '不是你直播间没有你说话的声音。'));
    await pipeline.idle();

    expect(summaries().map((s) => [s.summary.gist, s.followUps])).toEqual([
      ['连麦者在调试连麦声音', []],
      ['连麦者反映直播间听不到律师的声音', []],
    ]);
    expect(law.calls).toBe(0);
    expect(gov.requests).toEqual([]);
    expect(statutes()).toEqual([]);
    expect(govPages()).toEqual([]);
    expect(conclusions()).toEqual([]);
    // 不写结论，也就不调大模型写结论
    expect(llm.requests.filter((r) => !r.json)).toEqual([]);
    expect(events.some((e) => e.type === 'status' && e.level !== 'ok')).toBe(false);
  });

  it('调试完连麦者说出法律问题：照常总结、出追问、检索法规、搜政府网站、写结论', async () => {
    const llm = scriptedLlm(调试设备回答('连麦者在调试连麦声音'), 辞退回答);
    const law = scriptedLaw([劳动合同法第四十七条]);
    const gov = scriptedGov();
    const { pipeline, summaries, statutes, conclusions } = setup(llm, 1_000, law, gov);

    pipeline.ingest(said('连麦者', 0, '没声音啊，你个渣皮。'));
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 8_000, '我在苏州的公司干了三年，老板口头让我别来了。'));
    await pipeline.idle();

    expect(summaries().at(-1)?.followUps).toEqual(['有没有签书面劳动合同？', '公司给出的辞退理由是什么？']);
    expect(law.calls).toBe(1);
    expect(gov.requests).toHaveLength(1);
    expect(statutes().map((s) => s.statutes)).toEqual([[劳动合同法第四十七条]]);
    expect(conclusions().at(-1)).toMatchObject({ text: 默认结论, done: true });
  });

  it('已经有过法律问题之后来一轮没有法律问题的：副屏上的问题总结、追问、法规和结论都不变，也不检索', async () => {
    const llm = scriptedLlm(辞退回答, 调试设备回答('连麦者在问直播什么时候结束'));
    const law = scriptedLaw([劳动合同法第四十七条], [劳动合同法第八十七条]);
    const gov = scriptedGov();
    const { pipeline, events } = setup(llm, 1_000, law, gov);
    pipeline.ingest(said('连麦者', 0, '我在苏州的公司干了三年，老板口头让我别来了。'));
    await pipeline.idle();
    const before = events.length;

    pipeline.ingest(said('连麦者', 20_000, '你们直播一般几点结束啊？'));
    await pipeline.idle();

    expect(events.slice(before).map((e) => e.type)).toEqual(['transcript']);
    expect(law.calls).toBe(1);
    expect(gov.requests).toHaveLength(1);
  });

  it('模型没写是否有法律问题、或写得认不出时，按有法律问题处理，照旧检索（回归保护）', async () => {
    // 辞退回答里没有这个字段；第二轮换个检索词，免得沿用第一轮的法规
    const 认不出 = JSON.stringify({ ...辞退, searchTerms: ['经济补偿'], hasLegalQuestion: '不知道' });
    const llm = scriptedLlm(辞退回答, 认不出);
    const law = scriptedLaw([劳动合同法第四十七条], [劳动合同法第八十七条]);
    const { pipeline, statutes, conclusions } = setup(llm, 1_000, law);

    pipeline.ingest(said('连麦者', 0, '我在苏州的公司干了三年，老板口头让我别来了。'));
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 8_000, '月薪八千，没签合同。'));
    await pipeline.idle();

    expect(law.calls).toBe(2);
    expect(statutes()).toHaveLength(2);
    expect(conclusions().filter((c) => c.done)).toHaveLength(2);
  });

  it('副屏上只有没有法律问题的总结时，按重新查什么也不发生', async () => {
    const law = scriptedLaw([劳动合同法第四十七条]);
    const { pipeline, events } = setup(scriptedLlm(调试设备回答('连麦者在调试连麦声音')), 1_000, law);
    pipeline.ingest(said('连麦者', 0, '没声音啊，你个渣皮。'));
    await pipeline.idle();
    const before = events.length;

    pipeline.recheck();
    await pipeline.idle();
    pipeline.nextCaller();

    expect(law.calls).toBe(0);
    expect(events.slice(before).map((e) => e.type)).toEqual(['next-caller']);
  });

  it('没有法律问题的一轮说出了所在地，地域照样记下，之后有法律问题的一轮按它检索（回归保护）', async () => {
    const llm = scriptedLlm(调试设备回答('连麦者在调试声音，说自己在苏州', 苏州), 辞退回答在(null));
    const law = scriptedLaw([劳动合同法第四十七条]);
    const { pipeline, summaries } = setup(llm, 1_000, law);

    pipeline.ingest(said('连麦者', 0, '我在苏州，你那边听得到我声音没？'));
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 8_000, '我在公司干了三年，老板口头让我别来了。'));
    await pipeline.idle();

    expect(summaries().map((s) => s.regionLabel)).toEqual(['江苏省苏州市', '江苏省苏州市']);
    expect(law.requests[0]?.region).toEqual(苏州);
  });

  it('文字记录如实记下没有法律问题的问题总结，含有过法律问题之后副屏没更新的那一轮', async () => {
    const llm = scriptedLlm(
      调试设备回答('连麦者在调试连麦声音'),
      辞退回答,
      调试设备回答('连麦者在问直播什么时候结束'),
    );
    const { pipeline, archived } = setup(llm, 1_000, scriptedLaw([劳动合同法第四十七条]), scriptedGov());
    pipeline.ingest(said('连麦者', 0, '没声音啊，你个渣皮。'));
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 8_000, '我在苏州的公司干了三年，老板口头让我别来了。'));
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 20_000, '你们直播一般几点结束啊？'));
    await pipeline.idle();
    pipeline.nextCaller();

    const entries = archived[0]?.entries ?? [];
    expect(entries.map((e) => e.type)).toEqual([
      'transcript',
      'summary',
      'transcript',
      'summary',
      'gov',
      'statutes',
      'conclusion',
      'transcript',
      'no-legal-question',
    ]);
    expect(entries[1]).toMatchObject({ summary: { gist: '连麦者在调试连麦声音' }, followUps: [], noLegalQuestion: true });
    expect(entries[8]).toMatchObject({ summary: { gist: '连麦者在问直播什么时候结束' } });
  });
});

describe('核心管线：一次连麦', () => {
  const 借钱 = {
    gist: '朋友借钱不还',
    facts: ['借出五万元'],
    caseType: '民间借贷',
    region: null,
    followUps: [{ question: '有没有签书面劳动合同？', priority: 1 }],
  };

  it('切到下一位后，副屏清空，新的转写片段从全新的案情状态开始处理', async () => {
    const { pipeline, events } = setup(scriptedLlm(辞退回答, JSON.stringify(借钱)));
    pipeline.ingest(said('连麦者', 0, '我在苏州的公司干了三年，老板口头让我别来了。'));
    await pipeline.idle();
    pipeline.ingest(said('律师', 5_000, '有没有签书面劳动合同？'));

    pipeline.nextCaller();
    const switchedAt = events.length;
    // 和上一位说的一模一样：对新的一位不是重复，照样总结
    pipeline.ingest(said('连麦者', 0, '我在苏州的公司干了三年，老板口头让我别来了。'));
    await pipeline.idle();

    expect(events[switchedAt - 1]).toEqual({ type: 'next-caller', at: 1_000 });
    const after = events.slice(switchedAt).filter((e) => e.type === 'summary');
    expect(after).toHaveLength(1);
    // 上一位的地域和律师问过的问题都不带过来
    expect(after[0]?.regionLabel).toBe('全国');
    expect(after[0]?.followUps).toContain('有没有签书面劳动合同？');
  });
});

describe('核心管线：一次连麦，切换时还有在途的处理', () => {
  it('切到下一位后，上一位晚到的问题总结、法规和结论都不上屏，也不再为上一位发起检索', async () => {
    let releaseSummary!: () => void;
    const summaryHeld = new Promise<void>((resolve) => (releaseSummary = resolve));
    const llm: LlmBackend = {
      async *stream(request) {
        if (!request.json) {
          yield 默认结论;
          return;
        }
        await summaryHeld;
        yield 辞退回答;
      },
    };
    const law = scriptedLaw([劳动合同法第四十七条]);
    const { pipeline, events } = setup(llm, 1_000, law);

    pipeline.ingest(said('连麦者', 0, '我被公司口头辞退了。'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    pipeline.nextCaller();
    releaseSummary();
    await pipeline.idle();

    expect(events.at(-1)).toEqual({ type: 'next-caller', at: 1_000 });
    expect(law.calls).toBe(0);
  });

  it('切到下一位时上一位的法规检索还没回来，回来后不上屏，也不写结论', async () => {
    let releaseLaw!: () => void;
    const lawHeld = new Promise<void>((resolve) => (releaseLaw = resolve));
    const law: LawSearch = {
      async search() {
        await lawHeld;
        return [劳动合同法第四十七条];
      },
    };
    const llm = scriptedLlm(辞退回答);
    const { pipeline, events } = setup(llm, 1_000, law);

    pipeline.ingest(said('连麦者', 0, '我被公司口头辞退了。'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    pipeline.nextCaller();
    releaseLaw();
    await pipeline.idle();

    expect(events.slice(events.findIndex((e) => e.type === 'next-caller') + 1)).toEqual([]);
    expect(llm.requests.filter((r) => !r.json)).toHaveLength(0);
  });
});

describe('核心管线：重新查', () => {
  it('对副屏上的分析重新查：按同一份案情重新检索法规、重新写结论，替换掉原来的', async () => {
    const llm = scriptedLlm(辞退回答).concluding('第一版结论', '重新查之后的结论');
    const law = scriptedLaw([劳动合同法第四十七条], [劳动合同法第八十七条]);
    const { pipeline, events, statutes, conclusions } = setup(llm, 1_000, law);
    pipeline.ingest(said('连麦者', 0, '我在公司干了三年，老板口头让我别来了。'));
    await pipeline.idle();

    pipeline.recheck();
    await pipeline.idle();

    expect(law.requests).toHaveLength(2);
    expect(law.requests[1]).toEqual(law.requests[0]);
    expect(statutes().at(-1)?.statutes).toEqual([劳动合同法第八十七条]);
    expect(conclusions().at(-1)).toMatchObject({ text: '重新查之后的结论', done: true });
    // 重新查不重做问题总结
    expect(events.filter((e) => e.type === 'summary')).toHaveLength(1);
    expect(llm.requests.filter((r) => r.json)).toHaveLength(1);
  });

  it('新的问题总结正在做时按重新查，不另查一遍旧案情：新一轮本来就会重新检索和写结论', async () => {
    let releaseSecond!: () => void;
    const secondHeld = new Promise<void>((resolve) => (releaseSecond = resolve));
    let summaryCalls = 0;
    const llm: LlmBackend = {
      async *stream(request) {
        if (!request.json) {
          yield 默认结论;
          return;
        }
        summaryCalls += 1;
        if (summaryCalls === 2) await secondHeld;
        yield summaryCalls === 2 ? 辞退换了检索词 : 辞退回答;
      },
    };
    const law = scriptedLaw([劳动合同法第四十七条], [劳动合同法第八十七条], [已失效的条例]);
    const { pipeline, statutes } = setup(llm, 1_000, law);
    pipeline.ingest(said('连麦者', 0, '我被公司口头辞退了。'));
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 3_000, '干了三年，月薪八千。'));
    await new Promise((resolve) => setTimeout(resolve, 0));

    pipeline.recheck();
    releaseSecond();
    await pipeline.idle();

    expect(law.calls).toBe(2);
    expect(statutes().at(-1)?.statutes).toEqual([劳动合同法第八十七条]);
  });

  it('副屏上还没有分析时，重新查什么也不做', async () => {
    const law = scriptedLaw([劳动合同法第四十七条]);
    const { pipeline, events } = setup(scriptedLlm(), 1_000, law);

    pipeline.recheck();
    await pipeline.idle();

    expect(law.calls).toBe(0);
    expect(events).toEqual([]);
  });

  it('重新查的检索出错时，副屏上原来的法规和结论保持不动，只有检索指示变色', async () => {
    const law = scriptedLaw([劳动合同法第四十七条]);
    const { pipeline, events, errors } = setup(scriptedLlm(辞退回答), 1_000, law);
    pipeline.ingest(said('连麦者', 0, '我在公司干了三年，老板口头让我别来了。'));
    await pipeline.idle();
    const before = events.length;

    pipeline.recheck();
    await pipeline.idle();

    expect(errors).toHaveLength(1);
    expect(events.slice(before).map((e) => e.type)).toEqual(['status']);
  });
});

describe('核心管线：文字记录', () => {
  const 苏州指南: GovPage = { title: '苏州市劳动仲裁办事指南', url: 'https://hrss.suzhou.gov.cn/a.html', snippet: '提交仲裁申请书。' };

  it('切到下一位时，上一位的转写、追问和分析按先后写成一份记录，律师要求过的重新查也记下', async () => {
    const llm = scriptedLlm(辞退回答).concluding('第一版结论', '重新查之后的结论');
    const { pipeline, archived } = setup(
      llm,
      1_000,
      scriptedLaw([劳动合同法第四十七条], [劳动合同法第八十七条]),
      scriptedGov([苏州指南]),
    );
    pipeline.ingest({ id: '连麦者@0', speaker: '连麦者', atMs: 0, text: '我在公司', final: false });
    pipeline.ingest(said('连麦者', 0, '我在公司干了三年，老板口头让我别来了。'));
    await pipeline.idle();
    pipeline.recheck();
    await pipeline.idle();
    pipeline.ingest(said('律师', 9_000, '有没有签书面劳动合同？'));

    expect(archived).toEqual([]);
    pipeline.nextCaller();

    expect(archived).toHaveLength(1);
    const entries = archived[0]?.entries ?? [];
    // 临时片段和写到一半的结论不进记录
    expect(entries.map((e) => e.type)).toEqual([
      'transcript',
      'summary',
      'gov',
      'statutes',
      'conclusion',
      'recheck',
      'statutes',
      'conclusion',
      'transcript',
      'summary',
    ]);
    expect(entries[0]).toMatchObject({ segment: { speaker: '连麦者', text: '我在公司干了三年，老板口头让我别来了。' } });
    expect(entries[1]).toMatchObject({ followUps: ['有没有签书面劳动合同？', '公司给出的辞退理由是什么？'] });
    expect(entries[2]).toMatchObject({ pages: [苏州指南] });
    expect(entries[3]).toMatchObject({ statutes: [劳动合同法第四十七条] });
    expect(entries[4]).toMatchObject({ text: '第一版结论', done: true });
    expect(entries[7]).toMatchObject({ text: '重新查之后的结论', done: true });
    // 律师问过之后，副屏上的追问撤下了那一条，记录里也是这样
    expect(entries[9]).toMatchObject({ followUps: ['公司给出的辞退理由是什么？'] });
  });

  it('每一次连麦各写一份，切换之后的内容记在下一位名下', async () => {
    const { pipeline, archived } = setup(scriptedLlm(辞退回答, 辞退回答));
    pipeline.ingest(said('连麦者', 0, '我被公司口头辞退了。'));
    await pipeline.idle();
    pipeline.nextCaller();
    pipeline.ingest(said('连麦者', 0, '我朋友借了我五万块不还。'));
    await pipeline.idle();
    pipeline.nextCaller();

    const said_ = archived.map((r) => r.entries.flatMap((e) => (e.type === 'transcript' ? [e.segment.text] : [])));
    expect(said_).toEqual([['我被公司口头辞退了。'], ['我朋友借了我五万块不还。']]);
  });

  it('记录写明这一次连麦从何时开始、到何时结束', async () => {
    let now = 10_000;
    const archived: CallRecord[] = [];
    const pipeline = createPipeline({
      llm: scriptedLlm(辞退回答, 辞退回答),
      law: scriptedLaw([], []),
      gov: scriptedGov(),
      clock: { now: () => now },
      emit: () => {},
      archive: (record) => archived.push(record),
    });
    now = 20_000;
    pipeline.ingest(said('连麦者', 0, '我被公司口头辞退了。'));
    await pipeline.idle();
    now = 90_000;
    pipeline.nextCaller();
    now = 95_000;
    pipeline.ingest(said('连麦者', 0, '我朋友借了我五万块不还。'));
    await pipeline.idle();
    now = 120_000;
    pipeline.close();

    expect(archived.map(({ startedAt, endedAt }) => ({ startedAt, endedAt }))).toEqual([
      { startedAt: 10_000, endedAt: 90_000 },
      { startedAt: 90_000, endedAt: 120_000 },
    ]);
  });

  it('直播结束时，最后一位的内容也归档', async () => {
    const { pipeline, archived } = setup(scriptedLlm(辞退回答));
    pipeline.ingest(said('连麦者', 0, '我被公司口头辞退了。'));
    await pipeline.idle();

    pipeline.close();

    expect(archived).toHaveLength(1);
  });

  it('直播结束之后，切到下一位和新的转写片段都不再处理', async () => {
    const { pipeline, events, archived } = setup(scriptedLlm(辞退回答, 辞退回答));
    pipeline.ingest(said('连麦者', 0, '我被公司口头辞退了。'));
    await pipeline.idle();
    pipeline.close();
    const before = events.length;

    pipeline.nextCaller();
    pipeline.ingest(said('连麦者', 0, '我朋友借了我五万块不还。'));
    pipeline.close();
    await pipeline.idle();

    expect(events.slice(before)).toEqual([]);
    expect(archived).toHaveLength(1);
  });

  it('切到下一位后，上一位晚到的结果不补进上一位的记录，也不记到下一位名下', async () => {
    let releaseLaw!: () => void;
    const lawHeld = new Promise<void>((resolve) => (releaseLaw = resolve));
    const law: LawSearch = {
      async search() {
        await lawHeld;
        return [劳动合同法第四十七条];
      },
    };
    const { pipeline, archived } = setup(scriptedLlm(辞退回答), 1_000, law);
    pipeline.ingest(said('连麦者', 0, '我被公司口头辞退了。'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    pipeline.nextCaller();
    releaseLaw();
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 0, '我朋友借了我五万块不还。'));
    pipeline.close();

    // 政府网站搜索没被拦着，切换前已经上屏；被拦着的法规检索切换后才回来
    expect(archived.map((r) => r.entries.map((e) => e.type))).toEqual([['transcript', 'summary', 'gov'], ['transcript']]);
  });

  it('状态指示不写进文字记录', async () => {
    const law = scriptedLaw(); // 没有结果可给，替身会报错
    const { pipeline, archived, events } = setup(scriptedLlm(辞退回答), 1_000, law);
    pipeline.ingest(said('连麦者', 0, '我被公司口头辞退了。'));
    await pipeline.idle();
    pipeline.close();

    expect(events.some((e) => e.type === 'status')).toBe(true);
    expect(archived[0]?.entries.map((e) => e.type)).toEqual(['transcript', 'summary', 'gov']);
  });

  it('连麦者一句话都没说就切走的，不留空记录', async () => {
    const { pipeline, archived } = setup(scriptedLlm());
    pipeline.ingest(said('律师', 0, '下一位朋友，你好。'));
    pipeline.nextCaller();
    pipeline.nextCaller();
    pipeline.close();

    expect(archived).toEqual([]);
  });
});

/** 副屏上检索指示收到的每一次变化，只看状态和原因。 */
function searchStatus(events: ScreenEvent[]) {
  return events.flatMap((e) => (e.type === 'status' && e.stage === 'search' ? [e.level === 'ok' ? '正常' : e.reason] : []));
}

describe('核心管线：出错不打断与状态指示', () => {
  it('法律检索出错时，检索指示变色并写明原因，副屏上已有的问题总结和法规不动', async () => {
    const law = scriptedLaw([劳动合同法第四十七条]); // 第二次检索没有结果可给，替身会报错
    const { pipeline, events } = setup(scriptedLlm(辞退回答, 辞退换了检索词), 1_000, law);

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();
    const before = events.filter((e) => e.type !== 'status');
    pipeline.ingest(said('连麦者', 3_000, '干了三年。'));
    await pipeline.idle();

    const reasons = searchStatus(events);
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toContain('法律检索');
    expect(reasons[0]).toContain('替身检索没有更多结果');
    // 出错之后副屏只多了新一轮的转写、问题总结和政府网站搜索结果，没有清屏、没有撤下法规
    const after = events.filter((e) => e.type !== 'status').slice(before.length);
    expect(after.map((e) => e.type)).toEqual(['transcript', 'summary', 'gov']);
  });

  it('法律检索恢复后，下一句话照常出法规和结论，检索指示自己恢复正常', async () => {
    let calls = 0;
    const law: LawSearch = {
      search() {
        calls += 1;
        return calls === 1 ? Promise.reject(new Error('getaddrinfo ENOTFOUND')) : Promise.resolve([劳动合同法第四十七条]);
      },
    };
    const { pipeline, events, statutes, conclusions } = setup(scriptedLlm(辞退回答, 辞退回答), 1_000, law);

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 3_000, '干了三年。'));
    await pipeline.idle();

    expect(searchStatus(events)).toEqual(['法律检索出错：getaddrinfo ENOTFOUND', '正常']);
    expect(statutes().map((e) => e.statutes)).toEqual([[劳动合同法第四十七条]]);
    expect(conclusions().filter((e) => e.done)).toHaveLength(1);
  });

  it('两个依赖同时出错时，检索指示两个都写；一个恢复后只剩另一个', async () => {
    let lawCalls = 0;
    const law: LawSearch = {
      search() {
        lawCalls += 1;
        return lawCalls === 1 ? Promise.reject(new Error('HTTP 500')) : Promise.resolve([劳动合同法第四十七条]);
      },
    };
    const gov: GovSearch = { search: () => Promise.reject(new Error('HTTP 502')) };
    const { pipeline, events } = setup(scriptedLlm(辞退回答, 辞退回答), 1_000, law, gov);

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 3_000, '干了三年。'));
    await pipeline.idle();

    expect(searchStatus(events).at(-1)).toBe('政府网站搜索出错：HTTP 502');
    expect(searchStatus(events)).toContainEqual(expect.stringMatching(/法律检索出错：HTTP 500.*政府网站搜索出错：HTTP 502|政府网站搜索出错：HTTP 502.*法律检索出错：HTTP 500/));
  });

  it('大模型后端恢复后，下一句话照常出问题总结，检索指示自己恢复正常', async () => {
    let calls = 0;
    const llm: LlmBackend = {
      async *stream(request) {
        calls += 1;
        if (calls === 1) throw new Error('连接被重置');
        yield request.json ? 辞退回答 : 默认结论;
      },
    };
    const { pipeline, events, summaries } = setup(llm);

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 3_000, '干了三年。'));
    await pipeline.idle();

    expect(summaries()).toHaveLength(1);
    expect(searchStatus(events)).toEqual(['大模型后端出错：连接被重置', '正常']);
  });

  /** 会超时的替身：永远不返回。 */
  const never = <T,>() => new Promise<T>(() => {});
  const 很快超时 = { 大模型后端: 30, 法律检索: 30, 政府网站搜索: 30 };

  it('法律检索一直不返回时按超时处理：检索指示写明超时，政府网站搜索结果照常上屏，管线不卡住', async () => {
    const law: LawSearch = { search: () => never() };
    const gov = scriptedGov([苏州工伤认定指南]);
    const { pipeline, events, govPages, errors } = setup(scriptedLlm(辞退回答), 1_000, law, gov, 很快超时);

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();

    expect(searchStatus(events)).toEqual(['法律检索超时：0.03 秒没有返回']);
    expect(govPages()).toHaveLength(1);
    expect(errors).toHaveLength(1);
  });

  it('问题总结时大模型后端一直不返回，按超时处理；恢复后下一句话照常出问题总结', async () => {
    let calls = 0;
    const llm: LlmBackend = {
      async *stream(request) {
        calls += 1;
        if (calls === 1) await never();
        yield request.json ? 辞退回答 : 默认结论;
      },
    };
    const { pipeline, events, summaries } = setup(llm, 1_000, undefined, undefined, 很快超时);

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();
    expect(summaries()).toEqual([]);
    pipeline.ingest(said('连麦者', 3_000, '干了三年。'));
    await pipeline.idle();

    expect(summaries()).toHaveLength(1);
    expect(searchStatus(events)).toEqual(['大模型后端超时：0.03 秒没有返回', '正常']);
  });

  it('结论写到一半大模型后端不再吐字，按超时处理：已写出的部分留在副屏上，标明没写完，引用照样核对', async () => {
    const llm: LlmBackend = {
      async *stream(request) {
        if (request.json) {
          yield 辞退回答;
          return;
        }
        yield '依照《中华人民共和国劳动合同法》第四十七条，';
        await never();
      },
    };
    const { pipeline, events, conclusions, archived } = setup(llm, 1_000, scriptedLaw([劳动合同法第四十七条]), undefined, 很快超时);

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();
    pipeline.close();

    const text = '依照《中华人民共和国劳动合同法》第四十七条，';
    const finished = { type: 'conclusion', at: 1_000, text, done: true, interrupted: true, citations: [
      { cited: '《中华人民共和国劳动合同法》第四十七条', start: 2, check: 'verified', statute: 劳动合同法第四十七条 },
    ] };
    expect(conclusions()).toEqual([{ type: 'conclusion', at: 1_000, text, done: false }, finished]);
    expect(searchStatus(events)).toEqual(['大模型后端超时：0.03 秒没有返回']);
    expect(archived[0]?.entries.at(-1)).toEqual(finished);
  });

  it('结论一个字还没写出来大模型后端就出错时，不上一段空结论', async () => {
    const llm: LlmBackend = {
      async *stream(request) {
        if (request.json) yield 辞退回答;
        else throw new Error('HTTP 503');
      },
    };
    const { pipeline, conclusions } = setup(llm, 1_000, scriptedLaw([劳动合同法第四十七条]));

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();

    expect(conclusions()).toEqual([]);
  });

  it('外部依赖同步抛错也只记一次出错，不让核心程序退出', async () => {
    const law: LawSearch = {
      search() {
        throw new Error('配置里没有 API Key');
      },
    };
    const gov: GovSearch = {
      search() {
        throw new Error('配置里没有密钥');
      },
    };
    const { pipeline, events, summaries } = setup(scriptedLlm(辞退回答, 辞退回答), 1_000, law, gov);

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();
    pipeline.ingest(said('连麦者', 3_000, '干了三年。'));
    await pipeline.idle();

    expect(summaries()).toHaveLength(2);
    const last = searchStatus(events).at(-1);
    expect(last).toContain('法律检索出错：配置里没有 API Key');
    expect(last).toContain('政府网站搜索出错：配置里没有密钥');
  });

  it('政府网站搜索出错时，检索指示写明是政府网站搜索', async () => {
    const gov: GovSearch = { search: () => Promise.reject(new Error('HTTP 502')) };
    const { pipeline, events } = setup(scriptedLlm(辞退回答), 1_000, scriptedLaw([劳动合同法第四十七条]), gov);

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();

    expect(searchStatus(events)).toEqual(['政府网站搜索出错：HTTP 502']);
  });

  it('问题总结时大模型后端出错，检索指示写明是大模型后端，副屏上已有的内容不动', async () => {
    let calls = 0;
    const llm: LlmBackend = {
      async *stream() {
        calls += 1;
        if (calls === 1) yield 辞退回答;
        else if (calls === 2) yield 默认结论;
        else throw new Error('连接被重置');
      },
    };
    const { pipeline, events } = setup(llm, 1_000, scriptedLaw([劳动合同法第四十七条]));
    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();
    const before = events.length;

    pipeline.ingest(said('连麦者', 3_000, '干了三年。'));
    await pipeline.idle();

    expect(searchStatus(events)).toEqual(['大模型后端出错：连接被重置']);
    expect(events.slice(before).map((e) => e.type)).toEqual(['transcript', 'status']);
  });

  it('写结论时大模型后端出错，检索指示写明是大模型后端，已上屏的法规不动', async () => {
    const llm: LlmBackend = {
      async *stream(request) {
        if (request.json) yield 辞退回答;
        else throw new Error('请求超出限额');
      },
    };
    const { pipeline, events, statutes } = setup(llm, 1_000, scriptedLaw([劳动合同法第四十七条]));

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();

    expect(statutes()).toHaveLength(1);
    expect(searchStatus(events)).toEqual(['大模型后端出错：请求超出限额']);
  });
});

describe('核心管线：不再有人等的外部请求被取消', () => {
  /** 永远不返回、也不理会取消信号的替身请求：只有包装层自己能让等它的那一方停下。 */
  const never = <T,>() => new Promise<T>(() => {});
  const 很快超时 = { 大模型后端: 30, 法律检索: 30, 政府网站搜索: 30 };

  it('法律检索超时后，那次请求收到的取消信号已触发', async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const law: LawSearch = {
      search(_request, signal) {
        signals.push(signal);
        return never();
      },
    };
    const { pipeline } = setup(scriptedLlm(辞退回答), 1_000, law, undefined, 很快超时);

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();

    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(true);
  });

  it('政府网站搜索超时后，那次请求收到的取消信号已触发', async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const gov: GovSearch = {
      search(_request, signal) {
        signals.push(signal);
        return never();
      },
    };
    const { pipeline } = setup(scriptedLlm(辞退回答), 1_000, undefined, gov, 很快超时);

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();

    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(true);
  });

  it('大模型流卡在等下一块时超时，那次请求收到的取消信号已触发，问题总结按超时处理', async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const llm: LlmBackend = {
      async *stream(_request, signal) {
        signals.push(signal);
        yield '{"gist":';
        await never();
      },
    };
    const { pipeline, events, summaries } = setup(llm, 1_000, undefined, undefined, 很快超时);

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await pipeline.idle();

    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(true);
    expect(summaries()).toEqual([]);
    expect(searchStatus(events)).toEqual(['大模型后端超时：0.03 秒没有返回']);
  });

  it('结论正卡着时更新一轮的法规上屏，旧结论那次请求被取消，不算出错；新一轮的结论照常写完', async () => {
    const conclusionSignals: (AbortSignal | undefined)[] = [];
    let firstConclusionStarted!: () => void;
    const started = new Promise<void>((resolve) => (firstConclusionStarted = resolve));
    const llm: LlmBackend = {
      async *stream(request, signal) {
        if (request.json) {
          yield 辞退回答;
          return;
        }
        conclusionSignals.push(signal);
        if (conclusionSignals.length === 1) {
          firstConclusionStarted();
          yield '依照';
          await never();
        }
        yield 默认结论;
      },
    };
    const law = scriptedLaw([劳动合同法第四十七条], [劳动合同法第八十七条]);
    const { pipeline, events, conclusions, errors } = setup(llm, 1_000, law);

    pipeline.ingest(said('连麦者', 0, '我被公司口头辞退了。'));
    await started;
    pipeline.ingest(said('连麦者', 3_000, '我在那干了三年，月薪八千。'));
    await pipeline.idle();

    expect(conclusionSignals.map((s) => s?.aborted)).toEqual([true, false]);
    expect(conclusions().at(-1)).toMatchObject({ text: 默认结论, done: true });
    expect(conclusions().some((c) => c.done && c.text === '依照')).toBe(false);
    expect(errors).toEqual([]);
    expect(searchStatus(events)).toEqual([]);
  });

  it('切到下一位后，上一位在途的问题总结、政府网站搜索、结论生成都被取消，不算出错；新一位的请求照常', async () => {
    /** 每次请求收到的取消信号，按「哪一位的什么请求」记下。 */
    const signals = new Map<string, AbortSignal | undefined>();
    let caller = '上一位';
    let summaries = 0;
    let conclusions = 0;
    let inFlight!: () => void;
    const allInFlight = new Promise<void>((resolve) => (inFlight = resolve));
    const llm: LlmBackend = {
      async *stream(request, signal) {
        if (request.json) {
          summaries += 1;
          signals.set(`${caller}问题总结${summaries}`, signal);
          if (summaries === 2) {
            inFlight();
            await never();
          }
          yield 辞退回答;
          return;
        }
        conclusions += 1;
        signals.set(`${caller}结论`, signal);
        if (conclusions === 1) {
          yield '依照';
          await never();
        }
        yield 默认结论;
      },
    };
    const gov: GovSearch = {
      search(_request, signal) {
        signals.set(`${caller}政府网站搜索`, signal);
        return caller === '上一位' ? never() : Promise.resolve([苏州工伤认定指南]);
      },
    };
    const law = scriptedLaw([劳动合同法第四十七条], [劳动合同法第四十七条]);
    const { pipeline, events, errors, summaries: shownSummaries, conclusions: shownConclusions, govPages } = setup(llm, 1_000, law, gov);

    pipeline.ingest(said('连麦者', 0, '我被公司口头辞退了。'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    pipeline.ingest(said('连麦者', 3_000, '我在那干了三年，月薪八千。'));
    await allInFlight;
    await new Promise((resolve) => setTimeout(resolve, 0));
    pipeline.nextCaller();
    caller = '新一位';
    pipeline.ingest(said('连麦者', 0, '我被公司口头辞退了。'));
    await pipeline.idle();

    // 上一位的第一次问题总结切换前已经做完，它的信号怎样都无妨
    expect(Object.fromEntries([...signals].map(([what, signal]) => [what, signal?.aborted]))).toMatchObject({
      上一位结论: true,
      上一位政府网站搜索: true,
      上一位问题总结2: true,
      新一位问题总结3: false,
      新一位结论: false,
      新一位政府网站搜索: false,
    });
    const afterSwitch = events.findIndex((e) => e.type === 'next-caller');
    expect(shownSummaries().filter((e) => events.indexOf(e) > afterSwitch)).toHaveLength(1);
    expect(govPages().filter((e) => events.indexOf(e) > afterSwitch)).toHaveLength(1);
    expect(shownConclusions().at(-1)).toMatchObject({ text: 默认结论, done: true });
    expect(errors).toEqual([]);
    expect(searchStatus(events)).toEqual([]);
  });

  it('直播结束时还在途的法律检索被取消，不算出错', async () => {
    const signals: (AbortSignal | undefined)[] = [];
    let searching!: () => void;
    const started = new Promise<void>((resolve) => (searching = resolve));
    const law: LawSearch = {
      search(_request, signal) {
        signals.push(signal);
        searching();
        return never();
      },
    };
    const { pipeline, events, errors } = setup(scriptedLlm(辞退回答), 1_000, law);

    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await started;
    pipeline.close();
    await pipeline.idle();

    expect(signals.map((s) => s?.aborted)).toEqual([true]);
    expect(errors).toEqual([]);
    expect(searchStatus(events)).toEqual([]);
  });
});

/** 一次拿在手里、由测试决定何时成功或失败的调用。 */
function held<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}

/** 替身检索：第 n 次调用返回 calls[n] 的结果，由测试放行。 */
function heldLaw(...calls: ReturnType<typeof held<Statute[]>>[]): LawSearch {
  let n = 0;
  return { search: () => calls[n++]!.promise };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('核心管线：检索指示以最近发起的调用为准', () => {
  it('重新查的检索失败后，较早一轮的检索晚到成功，不把失败清掉', async () => {
    const first = held<Statute[]>();
    const second = held<Statute[]>();
    const { pipeline, events } = setup(scriptedLlm(辞退回答), 1_000, heldLaw(first, second));
    pipeline.ingest(said('连麦者', 0, '我在公司干了三年，老板口头让我别来了。'));
    await tick();

    pipeline.recheck();
    second.reject(new Error('HTTP 500'));
    await tick();
    first.resolve([劳动合同法第四十七条]);
    await pipeline.idle();

    expect(searchStatus(events)).toEqual(['法律检索出错：HTTP 500']);
  });

  it('新一轮问题总结时大模型后端失败后，较早一轮的结论晚到写完，不把失败清掉', async () => {
    const conclusion = held<void>();
    let concluding!: () => void;
    const conclusionStarted = new Promise<void>((resolve) => (concluding = resolve));
    let summaryCalls = 0;
    const llm: LlmBackend = {
      async *stream(request) {
        if (!request.json) {
          concluding();
          await conclusion.promise;
          yield 默认结论;
          return;
        }
        summaryCalls += 1;
        if (summaryCalls === 2) throw new Error('连接被重置');
        yield 辞退回答;
      },
    };
    const { pipeline, events } = setup(llm, 1_000, scriptedLaw([劳动合同法第四十七条]));
    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await conclusionStarted;

    pipeline.ingest(said('连麦者', 3_000, '干了三年。'));
    await tick();
    conclusion.resolve();
    await pipeline.idle();

    expect(searchStatus(events)).toEqual(['大模型后端出错：连接被重置']);
  });

  it('切到下一位后这一位的检索失败，上一位的检索晚到成功，不把失败清掉', async () => {
    const first = held<Statute[]>();
    const second = held<Statute[]>();
    const { pipeline, events } = setup(scriptedLlm(辞退回答, 辞退回答), 1_000, heldLaw(first, second));
    pipeline.ingest(said('连麦者', 0, '我被辞退了。'));
    await tick();

    pipeline.nextCaller();
    pipeline.ingest(said('连麦者', 5_000, '我工伤了，公司不给认定。'));
    await tick();
    second.reject(new Error('HTTP 500'));
    await tick();
    first.resolve([劳动合同法第四十七条]);
    await pipeline.idle();

    expect(searchStatus(events)).toEqual(['法律检索出错：HTTP 500']);
  });

  it('反过来，较新的检索成功后，较早一轮的检索晚到失败，不把指示盖成失败', async () => {
    const first = held<Statute[]>();
    const second = held<Statute[]>();
    const { pipeline, events, errors } = setup(scriptedLlm(辞退回答), 1_000, heldLaw(first, second));
    pipeline.ingest(said('连麦者', 0, '我在公司干了三年，老板口头让我别来了。'));
    await tick();

    pipeline.recheck();
    second.resolve([劳动合同法第四十七条]);
    await tick();
    first.reject(new Error('HTTP 500'));
    await pipeline.idle();

    expect(searchStatus(events)).toEqual([]);
    // 出错本身照常报出去
    expect(errors).toHaveLength(1);
  });

  // 回归保护：#22 之前就成立，防「以最近发起的为准」改过头、把较早一轮的结果一概丢掉；不拿来证明 #22
  it('较新的检索还没返回时，较早一轮的结果照常改变指示（回归保护）', async () => {
    const first = held<Statute[]>();
    const second = held<Statute[]>();
    const { pipeline, events } = setup(scriptedLlm(辞退回答), 1_000, heldLaw(first, second));
    pipeline.ingest(said('连麦者', 0, '我在公司干了三年，老板口头让我别来了。'));
    await tick();

    pipeline.recheck();
    first.reject(new Error('HTTP 500'));
    await tick();
    expect(searchStatus(events)).toEqual(['法律检索出错：HTTP 500']);

    second.resolve([劳动合同法第四十七条]);
    await pipeline.idle();
    expect(searchStatus(events)).toEqual(['法律检索出错：HTTP 500', '正常']);
  });
});

describe('核心管线：每一轮的触发时刻（评测按它算耗时）', () => {
  /** 时钟可拨；第一次问题总结要等放行才回答。emit 收到的轮次标注一并记下。 */
  function heldSetup() {
    let now = 0;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let summaries = 0;
    const llm: LlmBackend = {
      async *stream(request) {
        if (!request.json) {
          yield 默认结论;
          return;
        }
        summaries += 1;
        if (summaries === 1) await held;
        yield 辞退回答;
      },
    };
    const tagged: { event: ScreenEvent; round: RoundInfo | undefined }[] = [];
    const pipeline = createPipeline({
      llm,
      law: scriptedLaw(...Array.from({ length: 5 }, () => [劳动合同法第四十七条])),
      gov: scriptedGov(),
      clock: { now: () => now },
      emit: (event, round) => tagged.push({ event, round }),
      onError: () => {},
    });
    const of = (type: ScreenEvent['type']) => tagged.filter((t) => t.event.type === type).map((t) => t.round);
    return { pipeline, release, of, setNow: (at: number) => (now = at) };
  }

  it('总结在途时连麦者又说了话，合并成的下一轮从最后一句实质更新说完时算起，寒暄不算', async () => {
    const { pipeline, release, of, setNow } = heldSetup();

    setNow(1_000);
    pipeline.ingest(said('连麦者', 0, '我被公司口头辞退了。'));
    setNow(3_000);
    pipeline.ingest(said('连麦者', 2_000, '我在那干了三年，月薪八千。'));
    setNow(3_500);
    pipeline.ingest(said('连麦者', 2_500, '谢谢律师。'));
    setNow(6_000);
    release();
    await pipeline.idle();

    expect(of('summary')).toEqual([
      { id: 1, triggeredAt: 1_000 },
      { id: 2, triggeredAt: 3_000 },
    ]);
    expect(of('statutes').at(-1)).toEqual({ id: 2, triggeredAt: 3_000 });
    expect(of('gov').at(-1)).toEqual({ id: 2, triggeredAt: 3_000 });
    expect(of('conclusion').at(-1)).toEqual({ id: 2, triggeredAt: 3_000 });
    expect(of('transcript')).toEqual([undefined, undefined, undefined]);
  });

  it('重新查的法规原文和结论，从律师按下重新查时算起', async () => {
    const { pipeline, release, of, setNow } = heldSetup();
    setNow(1_000);
    pipeline.ingest(said('连麦者', 0, '我被公司口头辞退了。'));
    release();
    await pipeline.idle();

    setNow(20_000);
    pipeline.recheck();
    await pipeline.idle();

    expect(of('statutes').at(-1)).toEqual({ id: 2, triggeredAt: 20_000 });
    expect(of('conclusion').at(-1)).toEqual({ id: 2, triggeredAt: 20_000 });
  });
});
