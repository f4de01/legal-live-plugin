import type { LawSearch, Statute } from '../law/search.ts';
import type { LlmBackend } from '../llm/backend.ts';
import { checkCitations, conclude } from './conclude.ts';
import { searchStatutes } from './statutes.ts';
import { summarize } from './summarize.ts';
import type { CaseSummary, Clock, ScreenEvent, TranscriptSegment } from './types.ts';

export interface PipelineDeps {
  llm: LlmBackend;
  law: LawSearch;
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

/** 一轮三段式输出所依据的案情：总结时的对话和问题总结，编号越大越新。 */
interface Round {
  id: number;
  transcript: readonly TranscriptSegment[];
  summary: CaseSummary;
}

export function createPipeline({ llm, law, clock, emit, onError = console.error }: PipelineDeps): Pipeline {
  const transcript: TranscriptSegment[] = [];
  let running: Promise<void> | null = null;
  let stale = false;
  /** 在途的检索和结论生成。 */
  const inFlight = new Set<Promise<void>>();
  /** 每次总结编一个号；法规只在比副屏上那版新时才上屏，晚到的旧结果丢掉。 */
  let summaryCount = 0;
  let shownStatutesFor = 0;

  /** 一次只跑一个总结；在途期间来的新话合并成一次重做，用的是重做时的最新对话。 */
  function requestSummary() {
    stale = true;
    if (running) return;
    running = (async () => {
      while (stale) {
        stale = false;
        try {
          const heard = [...transcript];
          const { summary, followUps } = await summarize(llm, heard);
          emit({ type: 'summary', at: clock.now(), summary, followUps });
          trackInFlight(searchThenConclude({ id: (summaryCount += 1), transcript: heard, summary }));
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
      statutes = await searchStatutes(law, round.summary);
    } catch (error) {
      onError(error);
      return;
    }
    if (round.id <= shownStatutesFor) return;
    shownStatutesFor = round.id;
    emit({ type: 'statutes', at: clock.now(), statutes });
    await writeConclusion(round, statutes);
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
      if (segment.speaker === '连麦者') requestSummary();
    },
    idle: async () => {
      while (running || inFlight.size > 0) {
        await running;
        await Promise.all(inFlight);
      }
    },
  };
}
