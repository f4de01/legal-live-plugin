/**
 * 评测一段剧本：拿回放时副屏收到的事件流（带每一轮的触发时刻），算出三段各自的耗时、结论里法条引用的核对统计，
 * 并和剧本头部写的预期对照。不调接口，只看事件。
 */
import type { Statute } from '../law/search.ts';
import { questionsIn } from '../pipeline/trigger.ts';
import type { Citation, RoundInfo, ScreenEvent } from '../pipeline/types.ts';
import { checkExpectedStatute, type ExpectedStatute, type ScriptExpectations } from '../script/expectations.ts';

/** 回放时 emit 收到的一条：事件，和它所属的那一轮（转写片段没有）。 */
export interface Observed {
  event: ScreenEvent;
  round?: RoundInfo;
}

/**
 * 一轮三段式输出的耗时（毫秒），都从这一轮的触发时刻算起。没上屏的为 null：被新一轮取代、出错，
 * 或重新查的轮次（不重做问题总结）。
 */
export interface RoundTiming {
  id: number;
  summaryMs: number | null;
  statutesMs: number | null;
  /** 结论第一块上屏。 */
  conclusionStartMs: number | null;
  /** 结论写完（含写到一半出错的）。 */
  conclusionDoneMs: number | null;
  /** 连麦者还没说出法律问题的一轮：本来就不检索、不写结论，法规原文和结论不算没上屏。早先的结果没有这一项。 */
  noLegalQuestion?: true;
}

/** 这段剧本里所有写完的结论（含写到一半出错的）中法条引用的核对结果。 */
export interface CitationTally {
  total: number;
  verified: number;
  notInForce: number;
  /** 本次检索结果里没有的引用，即可能是虚构的。 */
  unverified: number;
  /** 未核实的引用原文，按出现先后，同一处在几版结论里出现就记几次。 */
  unverifiedCited: string[];
  /** 写到一半大模型后端出错的结论有几版。 */
  interrupted: number;
}

export interface ExpectationCheck {
  /** 问题总结里出现过的案由，按先后，相邻重复的只记一次。预期的几个按先后都出现过、且最后显示的是预期的最后一个，才算命中。 */
  caseTypes: { expected: string[]; shown: string[]; hit: boolean };
  /** 连麦结束时副屏地域标签上的字；一版问题总结都没出时为 null。 */
  region: { expected: string; shown: string | null; hit: boolean };
  followUps: FollowUpCheck[];
  /**
   * 预期法规：retrieved 是某一版法规原文里有这一条，cited 是某一版结论核对通过地引用了它。
   * 对上与否用引用核对的同一套规则（不计「中华人民共和国」前缀、版本后缀、条号写法）；只写了名称的，名称对上任意一条就算。
   */
  statutes: { expected: string; retrieved: boolean; cited: boolean }[];
}

/**
 * 一条预期追问：hit 是副屏在律师问出口之前就提出来了；lawyer-first 是律师先问了（之后副屏才出、或因已问过不再出）；
 * missing 是副屏没出过、律师也没问。shown 是副屏上第一条意思相近的追问原文。
 * 意思相近按字面判（见 similar），会有误判，报告里另列副屏出现过的全部追问供律师复核。
 */
export interface FollowUpCheck {
  expected: string;
  verdict: 'hit' | 'lawyer-first' | 'missing';
  shown: string | null;
}

/** 副屏在这次连麦里给出的内容，供律师抽查打分。 */
export interface ScreenShown {
  /** 最后一版问题总结。 */
  summary: { gist: string; caseType: string; regionLabel: string; facts: string[] } | null;
  /** 副屏出现过的全部追问，按第一次出现的先后，重复的只记一次。 */
  followUps: string[];
  /** 最后一版法规原文，每条写成「名称 条号（时效）」。 */
  statutes: string[];
  /** 最后一版写完的结论。 */
  conclusion: { text: string; interrupted: boolean; citations: { cited: string; check: Citation['check'] }[] } | null;
}

export interface ScenarioResult {
  name: string;
  /** 剧本头部写的情况，如口语化、改口。 */
  situations: string[];
  rounds: RoundTiming[];
  citations: CitationTally;
  expected: ExpectationCheck;
  screen: ScreenShown;
  /** 外部依赖每一次出错或超时的原因，按先后。检索指示只在变化时报，连着出错的几次只报一次，所以另外记。 */
  errors: string[];
  /** 这段跑下来真发出的法规检索次数（沿用的不算），下次开跑前按它估积分（见 admitRun）。早先的结果没有这一项。 */
  lawSearches?: number;
  /** 每一轮（含重新查）要法规时用的检索词和地域，和是真检索还是沿用这一位之前查过的。早先的结果没有这一项。 */
  searches?: RoundSearch[];
}

/** 一轮的法规检索：query 是规整后的检索词，region 是地域标签上的字（没识别出时为「全国」）。 */
export interface RoundSearch {
  round: number;
  query: string;
  region: string;
  reused: boolean;
}

/** 几轮里真检索了几次、沿用了几次。 */
export function countSearches(searches: readonly RoundSearch[]): { real: number; reused: number } {
  const reused = searches.filter((s) => s.reused).length;
  return { real: searches.length - reused, reused };
}

export function measureScenario(
  name: string,
  observed: readonly Observed[],
  expectations: ScriptExpectations,
  errors: readonly string[] = [],
): ScenarioResult {
  const events = observed.map((o) => o.event);
  const summaries = events.filter((e) => e.type === 'summary');
  return {
    name,
    situations: [...expectations.situations],
    rounds: roundTimings(observed),
    citations: tallyCitations(events),
    expected: {
      caseTypes: checkCaseTypes(expectations.caseTypes, summaries.map((s) => s.summary.caseType)),
      region: checkRegion(expectations.region, summaries.at(-1)?.regionLabel ?? null),
      followUps: expectations.followUps.map((expected) => checkFollowUp(expected, events)),
      statutes: expectations.statutes.map((expected) => checkStatute(expected, events)),
    },
    screen: screenShown(events),
    errors: [...errors],
  };
}

function screenShown(events: readonly ScreenEvent[]): ScreenShown {
  const last = events.findLast((e) => e.type === 'summary');
  const statutes = events.findLast((e) => e.type === 'statutes');
  const conclusion = events.findLast((e) => e.type === 'conclusion' && e.done);
  return {
    summary: last ? { gist: last.summary.gist, caseType: last.summary.caseType, regionLabel: last.regionLabel, facts: last.summary.facts } : null,
    followUps: [...new Set(events.flatMap((e) => (e.type === 'summary' ? e.followUps : [])))],
    statutes: statutes?.statutes.map((s) => `${s.lawName} ${s.article}（${s.validity}）`) ?? [],
    conclusion:
      conclusion?.type === 'conclusion' && conclusion.done
        ? {
            text: conclusion.text,
            interrupted: conclusion.interrupted === true,
            citations: conclusion.citations.map(({ cited, check }) => ({ cited, check })),
          }
        : null,
  };
}

function checkStatute(expected: ExpectedStatute, events: readonly ScreenEvent[]): ExpectationCheck['statutes'][number] {
  const found = (statutes: readonly Statute[]) => checkExpectedStatute(expected, statutes).verdict !== 'missing';
  const retrieved = events.some((e) => e.type === 'statutes' && found(e.statutes));
  const cited = events.some(
    (e) => e.type === 'conclusion' && e.done && found(e.citations.flatMap((c) => (c.check === 'verified' ? [c.statute] : []))),
  );
  const name = expected.lawName.replace(/《/g, '〈').replace(/》/g, '〉');
  return { expected: `《${name}》${expected.article}`, retrieved, cited };
}

function checkFollowUp(expected: string, events: readonly ScreenEvent[]): FollowUpCheck {
  let shown: { at: number; text: string } | null = null;
  let askedAt: number | null = null;
  for (const event of events) {
    if (event.type === 'summary' && !shown) {
      const text = event.followUps.find((followUp) => similar(expected, followUp));
      if (text !== undefined) shown = { at: event.at, text };
    }
    if (event.type === 'transcript' && event.segment.final && event.segment.speaker === '律师' && askedAt === null) {
      if (questionsIn(event.segment.text).some((question) => similar(expected, question))) askedAt = event.at;
    }
  }
  const verdict = askedAt !== null && (!shown || askedAt <= shown.at) ? 'lawyer-first' : shown ? 'hit' : 'missing';
  return { expected, verdict, shown: shown?.text ?? null };
}

/** 问法里不带意思的字：称呼、虚词、语气词，和「有没有」「是否」这类问法本身。 */
const FUNCTION_CHARS = /[您你我的了吗呢吧啊呀么有没是否或者还跟和与在着过不请问那]/g;

/** 一句话里带意思的字，去掉标点和虚词，重复的只算一个。 */
function contentChars(text: string): Set<string> {
  return new Set(text.replace(/[\p{P}\p{S}\s]/gu, '').replace(FUNCTION_CHARS, ''));
}

/**
 * 预期追问写的是意思、往往比模型的原话短，模型还常换语序、换问法，所以只看预期这一句带意思的字有一半以上出现在副屏的追问里，
 * 不看词序、不用两边对称的相似度：「有没有留着小票或付款记录」和「是否保留了饭店消费的付款记录、小票或点菜单？」算同一问。
 * 同义换词（「吃剩」和「剩余食物」）认不出，报告里另列副屏出现过的全部追问供律师复核。
 */
const SIMILAR_THRESHOLD = 0.5;

function similar(expected: string, question: string): boolean {
  const wanted = [...contentChars(expected)];
  const target = contentChars(question);
  if (!wanted.length) return false;
  return wanted.filter((char) => target.has(char)).length / wanted.length >= SIMILAR_THRESHOLD;
}

function checkCaseTypes(expected: readonly string[], seen: readonly string[]): ExpectationCheck['caseTypes'] {
  const shown = seen.filter((caseType, i) => caseType !== seen[i - 1]);
  let next = 0;
  for (const caseType of shown) if (caseType === expected[next]) next += 1;
  const hit = next === expected.length && shown.at(-1) === expected.at(-1);
  return { expected: [...expected], shown, hit };
}

function checkRegion(expected: string, shown: string | null): ExpectationCheck['region'] {
  return { expected, shown, hit: shown === expected };
}

function tallyCitations(events: readonly ScreenEvent[]): CitationTally {
  const tally: CitationTally = { total: 0, verified: 0, notInForce: 0, unverified: 0, unverifiedCited: [], interrupted: 0 };
  for (const event of events) {
    if (event.type !== 'conclusion' || !event.done) continue;
    if (event.interrupted) tally.interrupted += 1;
    for (const citation of event.citations) {
      tally.total += 1;
      if (citation.check === 'verified') tally.verified += 1;
      else if (citation.check === 'not-in-force') tally.notInForce += 1;
      else {
        tally.unverified += 1;
        tally.unverifiedCited.push(citation.cited);
      }
    }
  }
  return tally;
}

/** 按轮算三段耗时，按轮次号排。评测一段剧本、实时直播（live 退出时报耗时）共用。 */
export function roundTimings(observed: readonly Observed[]): RoundTiming[] {
  const rounds = new Map<number, RoundTiming>();
  for (const { event, round } of observed) {
    if (!round) continue;
    const timing = rounds.get(round.id) ?? { id: round.id, summaryMs: null, statutesMs: null, conclusionStartMs: null, conclusionDoneMs: null };
    rounds.set(round.id, timing);
    const ms = event.at - round.triggeredAt;
    // 同一轮同一段只算第一次上屏：律师问了追问后就地撤下那条，会再发一次同一轮的问题总结
    if (event.type === 'summary') {
      timing.summaryMs ??= ms;
      if (event.noLegalQuestion) timing.noLegalQuestion = true;
    }
    if (event.type === 'statutes') timing.statutesMs ??= ms;
    if (event.type === 'conclusion') {
      timing.conclusionStartMs ??= ms;
      if (event.done) timing.conclusionDoneMs ??= ms;
    }
  }
  return [...rounds.values()].toSorted((a, b) => a.id - b.id);
}
