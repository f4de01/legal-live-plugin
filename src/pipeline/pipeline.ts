import { anySignal } from '../abort.ts';
import type { GovPage, GovSearch } from '../gov/search.ts';
import type { LawSearch, Statute } from '../law/search.ts';
import type { LlmBackend } from '../llm/backend.ts';
import { checkCitations, conclude } from './conclude.ts';
import { searchStatutes } from './statutes.ts';
import { regionName, type Region } from '../region.ts';
import { withRegionQuestion } from './region.ts';
import { MAX_FOLLOW_UPS, summarize, type SummaryResult } from './summarize.ts';
import { createSearchStatus, type SearchStatus, type SelfCheckWarn } from './status.ts';
import { DEFAULT_TIMEOUTS_MS, timedGov, timedLaw, timedLlm, type Dependency } from './timeout.ts';
import { isSubstantive, questionsIn, withoutAsked } from './trigger.ts';
import type { CallRecord, CaseSummary, Clock, RecordEntry, RoundInfo, ScreenEvent, TranscriptSegment } from './types.ts';

export interface PipelineDeps {
  llm: LlmBackend;
  law: LawSearch;
  gov: GovSearch;
  clock: Clock;
  /** 发给副屏。属于某一轮三段式输出的事件（问题总结、法规原文、政府网站搜索结果、结论）另带这一轮的编号和触发时刻，评测用。 */
  emit: (event: ScreenEvent, round?: RoundInfo) => void;
  /** 外部依赖出错或超时时调用；副屏上已有的内容保持不动，只有检索指示变色。 */
  onError?: (error: unknown) => void;
  /** 各外部依赖的超时（毫秒），没给的用 DEFAULT_TIMEOUTS_MS。 */
  timeoutsMs?: Partial<Record<Dependency, number>>;
  /** 一次连麦结束时（切到下一位或直播结束）收到它的文字记录；连麦者一句话没说的不给。 */
  archive?: (record: CallRecord) => void;
  /** 每一轮（含重新查）要法规时调用一次：用的检索词、地域，和这一轮是真检索还是沿用这一位之前查过的。评测按它记每轮检索词。 */
  lawSearched?: (search: LawSearchUse, round: RoundInfo) => void;
}

/** 一轮的法规从哪来：query 是规整后的检索词；reused 为 true 时没发出检索，沿用这一位之前同样检索词和地域的结果。 */
export interface LawSearchUse {
  query: string;
  region: Region | null;
  reused: boolean;
}

export interface Pipeline {
  /** 喂进一段转写片段。 */
  ingest(segment: TranscriptSegment): void;
  /** 律师切到下一位：副屏清空，之后的转写片段从全新的案情状态开始处理。一次连麦只在这里结束，系统不自行判断。 */
  nextCaller(): void;
  /** 律师要求重新查副屏上的分析：按同一份案情重新检索法规、重新写结论，替换掉原来的。副屏上还没有分析、或新的问题总结正在做时什么也不做。 */
  recheck(): void;
  /** 直播结束：归档当前这一次连麦，之后的转写片段和动作都不再处理。 */
  close(): void;
  /** 等手上所有的处理做完。 */
  idle(): Promise<void>;
  /**
   * 开始一次开播前自检，返回报提醒用的函数（自检开始前调）：某个依赖失败或太慢时检索指示报提醒（不变红），
   * 这个依赖之后第一次真实调用成功时消失；自检开始后它已有真实调用成功的，提醒晚到也不挂。
   */
  beginSelfCheck(): SelfCheckWarn;
}

interface Call extends Pick<Pipeline, 'ingest' | 'recheck'> {
  /** 结束这一次连麦，交出它的记录；连麦者没说过话时为 null。 */
  end(): CallRecord | null;
}

/** 一轮三段式输出所依据的案情：总结时的对话、问题总结和检索词，编号越大越新。 */
interface Round extends RoundInfo {
  transcript: readonly TranscriptSegment[];
  summary: CaseSummary;
  searchTerms: string;
}

export function createPipeline(given: PipelineDeps): Pipeline {
  const timeouts = { ...DEFAULT_TIMEOUTS_MS, ...given.timeoutsMs };
  // 一直不返回的依赖按超时算出错，后面的处理照常进行
  const deps: PipelineDeps = {
    ...given,
    llm: timedLlm(given.llm, timeouts.大模型后端),
    law: timedLaw(given.law, timeouts.法律检索),
    gov: timedGov(given.gov, timeouts.政府网站搜索),
  };
  const { clock, emit, archive = () => {} } = deps;
  /** 所有一次连麦在途的处理，切到下一位之后上一位的也算，idle 都要等。 */
  const inFlight = new Set<Promise<void>>();
  /** 检索指示反映的是外部依赖本身好不好，不随切到下一位重置。 */
  const status = createSearchStatus(clock, emit);
  let call = startCall(deps, inFlight, status);
  let closed = false;
  const endCall = () => {
    const record = call.end();
    if (record) archive(record);
  };

  return {
    ingest: (segment) => call.ingest(segment),
    recheck: () => call.recheck(),
    nextCaller() {
      if (closed) return;
      endCall();
      call = startCall(deps, inFlight, status);
      emit({ type: 'next-caller', at: clock.now() });
    },
    close() {
      closed = true;
      endCall();
    },
    idle: async () => {
      while (inFlight.size > 0) await Promise.all(inFlight);
    },
    beginSelfCheck: () => status.beginSelfCheck(),
  };
}

function recordEntryOf(event: ScreenEvent): RecordEntry | null {
  switch (event.type) {
    case 'transcript':
      return event.segment.final ? event : null;
    case 'conclusion':
      return event.done ? event : null;
    case 'next-caller':
    case 'status':
      return null;
    default:
      return event;
  }
}

/** 检索词的最基本规整：去首尾空白、连着的空白并成一个空格。 */
function normalizeQuery(searchTerms: string): string {
  return searchTerms.trim().replace(/\s+/g, ' ');
}

/** 一次连麦：自己的转写和案情状态，切到下一位时整个换掉。 */
function startCall(
  { llm, law, gov, clock, emit, onError = console.error, lawSearched = () => {} }: PipelineDeps,
  inFlight: Set<Promise<void>>,
  status: SearchStatus,
): Call {
  /** 切到下一位之后，这一位晚到的结果不上屏，也不再为它发起检索和结论生成。 */
  let ended = false;
  /** 这一位所有的外部请求都带着它；切到下一位或直播结束时触发，在途的请求随之取消，不算出错。 */
  const callScope = new AbortController();
  const cancelled = callScope.signal;
  const startedAt = clock.now();
  const entries: RecordEntry[] = [];
  /** 上屏，同时记进这一位的记录；临时片段和写到一半的结论只上屏。 */
  const put = (event: ScreenEvent, round?: RoundInfo) => {
    if (ended) return;
    emit(event, round && { id: round.id, triggeredAt: round.triggeredAt });
    const entry = recordEntryOf(event);
    if (entry) entries.push(entry);
  };
  const transcript: TranscriptSegment[] = [];
  let running: Promise<void> | null = null;
  let stale = false;
  /** 每次总结编一个号；法规只在比副屏上那版新时才上屏，晚到的旧结果丢掉。 */
  let summaryCount = 0;
  let shownStatutesFor = 0;
  let shownGovFor = 0;
  /** 副屏上那一轮正在写的结论，更新一轮的法规上屏时取消。 */
  let writing: AbortController | null = null;
  /** 副屏上现在这一轮，重新查时照它再来一次。 */
  let latest: Round | null = null;
  /** 这一位检索成功过的法规，按（规整后的检索词, 地域）存；切到下一位时随这一位一起丢掉。 */
  const searched = new Map<string, Statute[]>();
  /** 案情状态：律师已经问过的问题、地域，和副屏上现在的问题总结与追问。已知事实和案由在问题总结里，检索词跟着每一轮走。 */
  const asked: string[] = [];
  let region: Region | null = null;
  let shown: (Pick<SummaryResult, 'summary' | 'followUps'> & { round: RoundInfo }) | null = null;
  /** 副屏上有过有法律问题的问题总结；之后没有法律问题的一轮不顶替副屏上的内容。 */
  let hadLegalQuestion = false;
  /** 最近一句实质更新进管线的时刻，下一轮总结的触发时刻。 */
  let lastTriggerAt = 0;

  function show(summary: CaseSummary, followUps: string[], round: RoundInfo) {
    shown = { summary, followUps, round };
    put({ type: 'summary', at: clock.now(), summary, regionLabel: regionName(summary.region), followUps }, round);
  }

  /**
   * 连麦者还没说出法律问题的一轮：只上问题总结，不出追问（问所在地的也不出），不检索、不写结论。
   * 这一位已经有过法律问题时，副屏上的内容都不动，只在文字记录里记下这一版。
   */
  function showWithoutLegalQuestion(summary: CaseSummary, round: RoundInfo) {
    if (hadLegalQuestion) {
      if (!ended) entries.push({ type: 'no-legal-question', at: clock.now(), summary, regionLabel: regionName(summary.region) });
      return;
    }
    shown = { summary, followUps: [], round };
    put({ type: 'summary', at: clock.now(), summary, regionLabel: regionName(summary.region), followUps: [], noLegalQuestion: true }, round);
  }

  /** 律师问了副屏上的追问，这条就地撤下，不必等下一次总结。 */
  function noteAsked(questions: string[]) {
    asked.push(...questions);
    if (!shown) return;
    const remaining = withoutAsked(shown.followUps, asked);
    // 没有法律问题的那版本来就没有追问，走不到这里
    if (remaining.length < shown.followUps.length) show(shown.summary, remaining, shown.round);
  }

  /** 一次只跑一个总结；在途期间来的新话合并成一次重做，用的是重做时的最新对话。 */
  function requestSummary() {
    stale = true;
    lastTriggerAt = clock.now();
    if (running) return;
    running = (async () => {
      while (stale && !ended) {
        stale = false;
        try {
          const heard = [...transcript];
          const triggeredAt = lastTriggerAt;
          let result: SummaryResult;
          const llmCall = status.begin('大模型后端');
          try {
            result = await summarize(llm, { transcript: heard, asked: [...asked] }, cancelled);
            llmCall.ok();
          } catch (error) {
            if (cancelled.aborted) break;
            llmCall.failed(error);
            throw error;
          }
          if (ended) break;
          // 所在地说过一次就算数：模型这次没写地域时沿用上次的，改口才换
          region = result.summary.region ?? region;
          const summary = { ...result.summary, region };
          const { followUps } = result;
          const round = { id: (summaryCount += 1), triggeredAt, transcript: heard, summary, searchTerms: result.searchTerms };
          if (!result.hasLegalQuestion) {
            showWithoutLegalQuestion(summary, round);
            continue;
          }
          // 总结在途时律师可能又问了，按上屏这一刻问过的问题去掉；问所在地不受此限，见 withRegionQuestion。
          // 加了这一条可能超过上限，再截一次
          show(summary, withRegionQuestion(withoutAsked(followUps, asked), summary.region).slice(0, MAX_FOLLOW_UPS), round);
          hadLegalQuestion = true;
          latest = round;
          trackInFlight(searchThenConclude(round));
          trackInFlight(searchGov(round));
        } catch (error) {
          onError(error);
        }
      }
      running = null;
    })();
    trackInFlight(running);
  }

  function trackInFlight(work: Promise<void>) {
    inFlight.add(work);
    void work.finally(() => inFlight.delete(work));
  }

  /**
   * 法规检索不挡下一次总结；结果原样上屏，不经大模型。上屏之后接着生成这一轮的结论。
   * 这一位之前某轮用同样的检索词和地域检索成功过时，沿用那次的法规、不再检索（法睿每次检索扣积分）；
   * 重新查（fresh）照旧真检索，查到的替换掉沿用的那份。出错或超时的不留。
   */
  async function searchThenConclude(round: Round, fresh = false) {
    const query = normalizeQuery(round.searchTerms);
    const key = JSON.stringify([query, round.summary.region]);
    let statutes = fresh ? undefined : searched.get(key);
    lawSearched({ query, region: round.summary.region, reused: statutes !== undefined }, { id: round.id, triggeredAt: round.triggeredAt });
    const lawCall = status.begin('法律检索');
    // 沿用的法规照样能上屏，检索指示按这一轮成功算，不留着之前那次出错的红色
    if (statutes !== undefined) lawCall.ok();
    else {
      try {
        statutes = await searchStatutes(law, round.summary, query, cancelled);
        lawCall.ok();
      } catch (error) {
        if (cancelled.aborted) return;
        lawCall.failed(error);
        onError(error);
        return;
      }
      searched.set(key, statutes);
    }
    if (ended || round.id <= shownStatutesFor) return;
    shownStatutesFor = round.id;
    put({ type: 'statutes', at: clock.now(), statutes }, round);
    // 更新一轮的法规上屏了，旧一轮还在写的结论不再上屏，那次请求也不再要
    writing?.abort();
    writing = new AbortController();
    await writeConclusion(round, statutes, anySignal([cancelled, writing.signal]));
  }

  /** 政府网站搜索和法规检索同时发起，互不等待；结果原样上屏，晚到的旧结果丢掉。 */
  async function searchGov(round: Round) {
    let pages: GovPage[];
    const govCall = status.begin('政府网站搜索');
    try {
      pages = await gov.search({ query: round.summary.gist, region: round.summary.region }, cancelled);
      govCall.ok();
    } catch (error) {
      if (cancelled.aborted) return;
      govCall.failed(error);
      onError(error);
      return;
    }
    if (round.id <= shownGovFor) return;
    shownGovFor = round.id;
    put({ type: 'gov', at: clock.now(), pages }, round);
  }

  /** 结论边生成边上屏；更新一轮的法规上屏之后，这一轮的结论不再上屏。 */
  async function writeConclusion(round: Round, statutes: Statute[], signal: AbortSignal) {
    const outdated = () => ended || round.id < shownStatutesFor;
    let text = '';
    const llmCall = status.begin('大模型后端');
    try {
      for await (text of conclude(llm, { ...round, statutes }, signal)) {
        if (outdated()) return;
        put({ type: 'conclusion', at: clock.now(), text, done: false }, round);
      }
      llmCall.ok();
    } catch (error) {
      // 被取消的不算大模型后端出错
      if (signal.aborted) return;
      llmCall.failed(error);
      onError(error);
      // 已写出的部分留在副屏上，但标明没写完、引用照样核对，不让它看着像还在写、引用没人核过
      if (text && !outdated()) {
        put({ type: 'conclusion', at: clock.now(), text, done: true, citations: checkCitations(text, statutes), interrupted: true }, round);
      }
      return;
    }
    if (outdated()) return;
    put({ type: 'conclusion', at: clock.now(), text, done: true, citations: checkCitations(text, statutes) }, round);
  }

  return {
    ingest(segment) {
      if (ended) return;
      put({ type: 'transcript', at: clock.now(), segment });
      if (!segment.final) return;
      transcript.push(segment);
      if (segment.speaker === '律师') noteAsked(questionsIn(segment.text));
      else if (isSubstantive(transcript)) requestSummary();
    },
    recheck() {
      // 新的问题总结正在做时不另查旧案情：新一轮出来本来就会重新检索、重新写结论
      if (ended || !latest || running) return;
      entries.push({ type: 'recheck', at: clock.now() });
      // 编一个新号：重新查的结果比原来那版新，原来那版还在写的结论就此不再上屏
      trackInFlight(searchThenConclude({ ...latest, id: (summaryCount += 1), triggeredAt: clock.now() }, true));
    },
    end() {
      if (ended) return null;
      ended = true;
      callScope.abort();
      if (!transcript.some((segment) => segment.speaker === '连麦者')) return null;
      return { startedAt, endedAt: clock.now(), entries };
    },
  };
}
