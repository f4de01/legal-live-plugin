import type { LlmBackend } from '../llm/backend.ts';
import { summarize } from './summarize.ts';
import type { Clock, ScreenEvent, TranscriptSegment } from './types.ts';

export interface PipelineDeps {
  llm: LlmBackend;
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

export function createPipeline({ llm, clock, emit, onError = console.error }: PipelineDeps): Pipeline {
  const transcript: TranscriptSegment[] = [];
  let running: Promise<void> | null = null;
  let stale = false;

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
        } catch (error) {
          onError(error);
        }
      }
      running = null;
    })();
  }

  return {
    ingest(segment) {
      emit({ type: 'transcript', at: clock.now(), segment });
      if (!segment.final) return;
      transcript.push(segment);
      if (segment.speaker === '连麦者') requestSummary();
    },
    idle: async () => {
      while (running) await running;
    },
  };
}
