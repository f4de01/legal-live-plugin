import type { GovSearch } from '../gov/search.ts';
import type { LawSearch, Statute } from '../law/search.ts';
import type { LlmBackend } from '../llm/backend.ts';
import { checkCitations, conclude } from './conclude.ts';
import { searchStatutes } from './statutes.ts';
import { regionName, type Region } from '../region.ts';
import { withRegionQuestion } from './region.ts';
import { MAX_FOLLOW_UPS, summarize, type SummaryResult } from './summarize.ts';
import { isSubstantive, questionsIn, withoutAsked } from './trigger.ts';
import type { CaseSummary, Clock, ScreenEvent, TranscriptSegment } from './types.ts';

export interface PipelineDeps {
  llm: LlmBackend;
  law: LawSearch;
  gov: GovSearch;
  clock: Clock;
  emit: (event: ScreenEvent) => void;
  /** 外部依赖出错时调用；副屏上已有的内容保持不动。 */
  onError?: (error: unknown) => void;
}

export interface Pipeline {
  /** 喂进一段转写片段。 */
  ingest(segment: TranscriptSegment): void;
  /** 等手上所有的处理做完。 */
  idle(): Promise<void>;
}

/** 一轮三段式输出所依据的案情：总结时的对话、问题总结和检索词，编号越大越新。 */
interface Round {
  id: number;
  transcript: readonly TranscriptSegment[];
  summary: CaseSummary;
  searchTerms: string;
}

export function createPipeline({ llm, law, gov, clock, emit, onError = console.error }: PipelineDeps): Pipeline {
  const transcript: TranscriptSegment[] = [];
  let running: Promise<void> | null = null;
  let stale = false;
  /** 在途的检索和结论生成。 */
  const inFlight = new Set<Promise<void>>();
  /** 每次总结编一个号；法规只在比副屏上那版新时才上屏，晚到的旧结果丢掉。 */
  let summaryCount = 0;
  let shownStatutesFor = 0;
  let shownGovFor = 0;
  /** 案情状态：律师已经问过的问题、地域，和副屏上现在的问题总结与追问。已知事实和案由在问题总结里，检索词跟着每一轮走。 */
  const asked: string[] = [];
  let region: Region | null = null;
  let shown: Omit<SummaryResult, 'searchTerms'> | null = null;

  function show(summary: CaseSummary, followUps: string[]) {
    shown = { summary, followUps };
    emit({ type: 'summary', at: clock.now(), summary, regionLabel: regionName(summary.region), followUps });
  }

  /** 律师问了副屏上的追问，这条就地撤下，不必等下一次总结。 */
  function noteAsked(questions: string[]) {
    asked.push(...questions);
    if (!shown) return;
    const remaining = withoutAsked(shown.followUps, asked);
    if (remaining.length < shown.followUps.length) show(shown.summary, remaining);
  }

  /** 一次只跑一个总结；在途期间来的新话合并成一次重做，用的是重做时的最新对话。 */
  function requestSummary() {
    stale = true;
    if (running) return;
    running = (async () => {
      while (stale) {
        stale = false;
        try {
          const heard = [...transcript];
          const result = await summarize(llm, { transcript: heard, asked: [...asked] });
          // 所在地说过一次就算数：模型这次没写地域时沿用上次的，改口才换
          region = result.summary.region ?? region;
          const summary = { ...result.summary, region };
          const { followUps } = result;
          // 总结在途时律师可能又问了，按上屏这一刻问过的问题去掉；问所在地不受此限，见 withRegionQuestion。
          // 加了这一条可能超过上限，再截一次
          show(summary, withRegionQuestion(withoutAsked(followUps, asked), summary.region).slice(0, MAX_FOLLOW_UPS));
          const round = { id: (summaryCount += 1), transcript: heard, summary, searchTerms: result.searchTerms };
          trackInFlight(searchThenConclude(round));
          trackInFlight(searchGov(round));
        } catch (error) {
          onError(error);
        }
      }
      running = null;
    })();
  }

  function trackInFlight(work: Promise<void>) {
    inFlight.add(work);
    void work.finally(() => inFlight.delete(work));
  }

  /** 法规检索不挡下一次总结；结果原样上屏，不经大模型。上屏之后接着生成这一轮的结论。 */
  async function searchThenConclude(round: Round) {
    let statutes: Statute[];
    try {
      statutes = await searchStatutes(law, round.summary, round.searchTerms);
    } catch (error) {
      onError(error);
      return;
    }
    if (round.id <= shownStatutesFor) return;
    shownStatutesFor = round.id;
    emit({ type: 'statutes', at: clock.now(), statutes });
    await writeConclusion(round, statutes);
  }

  /** 政府网站搜索和法规检索同时发起，互不等待；结果原样上屏，晚到的旧结果丢掉。 */
  async function searchGov(round: Round) {
    try {
      const pages = await gov.search({ query: round.summary.gist, region: round.summary.region });
      if (round.id <= shownGovFor) return;
      shownGovFor = round.id;
      emit({ type: 'gov', at: clock.now(), pages });
    } catch (error) {
      onError(error);
    }
  }

  /** 结论边生成边上屏；更新一轮的法规上屏之后，这一轮的结论不再上屏。 */
  async function writeConclusion(round: Round, statutes: Statute[]) {
    const outdated = () => round.id < shownStatutesFor;
    try {
      let text = '';
      for await (text of conclude(llm, { ...round, statutes })) {
        if (outdated()) return;
        emit({ type: 'conclusion', at: clock.now(), text, done: false });
      }
      if (outdated()) return;
      emit({ type: 'conclusion', at: clock.now(), text, done: true, citations: checkCitations(text, statutes) });
    } catch (error) {
      onError(error);
    }
  }

  return {
    ingest(segment) {
      emit({ type: 'transcript', at: clock.now(), segment });
      if (!segment.final) return;
      transcript.push(segment);
      if (segment.speaker === '律师') noteAsked(questionsIn(segment.text));
      else if (isSubstantive(transcript)) requestSummary();
    },
    idle: async () => {
      while (running || inFlight.size > 0) {
        await running;
        await Promise.all(inFlight);
      }
    },
  };
}
