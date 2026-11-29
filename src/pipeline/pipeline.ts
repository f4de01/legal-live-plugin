import type { LawSearch } from '../law/search.ts';
import type { LlmBackend } from '../llm/backend.ts';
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

export function createPipeline({ llm, law, clock, emit, onError = console.error }: PipelineDeps): Pipeline {
  const transcript: TranscriptSegment[] = [];
  let running: Promise<void> | null = null;
  let stale = false;
  const searches = new Set<Promise<void>>();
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
          const { summary, followUps } = await summarize(llm, [...transcript]);
          emit({ type: 'summary', at: clock.now(), summary, followUps });
          requestStatutes(summary, (summaryCount += 1));
        } catch (error) {
          onError(error);
        }
      }
      running = null;
    })();
  }

  /** 法规检索不挡下一次总结；结果原样上屏，不经大模型。 */
  function requestStatutes(summary: CaseSummary, forSummary: number) {
    const search = (async () => {
      try {
        const statutes = await searchStatutes(law, summary);
        if (forSummary <= shownStatutesFor) return;
        shownStatutesFor = forSummary;
        emit({ type: 'statutes', at: clock.now(), statutes });
      } catch (error) {
        onError(error);
      }
    })();
    searches.add(search);
    void search.finally(() => searches.delete(search));
  }

  return {
    ingest(segment) {
      emit({ type: 'transcript', at: clock.now(), segment });
      if (!segment.final) return;
      transcript.push(segment);
      if (segment.speaker === '连麦者') requestSummary();
    },
    idle: async () => {
      while (running || searches.size > 0) {
        await running;
        await Promise.all(searches);
      }
    },
  };
}
