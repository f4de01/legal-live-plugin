/**
 * 评测跑一段剧本：按剧本里的时间把转写片段喂进核心管线，收下副屏收到的事件和每一轮的法规检索，交给 measureScenario。
 * 后端由调用方给：评测给真实的，测试给替身。
 */
import type { GovSearch } from '../gov/search.ts';
import type { LawSearch } from '../law/search.ts';
import type { LlmBackend } from '../llm/backend.ts';
import { createPipeline } from '../pipeline/pipeline.ts';
import { regionName } from '../region.ts';
import { parseExpectations } from '../script/expectations.ts';
import { parseScript } from '../script/parse.ts';
import { countSearches, measureScenario, type Observed, type RoundSearch, type ScenarioResult } from './measure.ts';

export interface ReplayDeps {
  llm: LlmBackend;
  law: LawSearch;
  gov: GovSearch;
  /** 按倍速压缩说话的间隔，只供试跑；默认 1。 */
  speed?: number;
  /** 返回 true 时不再喂转写片段（如法律检索的额度用完了）。 */
  stopped?: () => boolean;
  /** 外部依赖每次出错或超时时收到原因，如打印出来。 */
  onError?: (message: string) => void;
}

/** 跑一段剧本（text 是剧本文件全文）并算出结果；lawSearches 只数真发出的法规检索，沿用的不算。 */
export async function evaluateScenario(name: string, text: string, deps: ReplayDeps): Promise<ScenarioResult> {
  const file = `${name}.txt`;
  const { observed, errors, searches } = await replay(parseScript(text, file), deps);
  return {
    ...measureScenario(name, observed, parseExpectations(text, file), errors),
    lawSearches: countSearches(searches).real,
    searches,
  };
}

/** 回放一段剧本，收下 emit 的每一条（带轮次）和每一轮的法规检索。管线空闲时跳过剩下的空等。 */
async function replay(
  segments: ReturnType<typeof parseScript>,
  { llm, law, gov, speed = 1, stopped = () => false, onError = () => {} }: ReplayDeps,
): Promise<{ observed: Observed[]; errors: string[]; searches: RoundSearch[] }> {
  const observed: Observed[] = [];
  const errors: string[] = [];
  const searches: RoundSearch[] = [];
  /**
   * 检索指示现在写的字。onError 只给错误本身（如「15 秒没有返回」），不说是哪个依赖；
   * 管线在调 onError 之前先更新检索指示，所以出错那一刻的指示写明了是谁。指示没变时不另发事件，沿用上一条。
   */
  let failing: string | null = null;
  const pipeline = createPipeline({
    llm,
    law,
    gov,
    clock: { now: () => Date.now() },
    emit: (event, round) => {
      observed.push(round ? { event, round } : { event });
      if (event.type === 'status') failing = event.level === 'error' ? event.reason : null;
    },
    onError: (error) => {
      const message = failing ?? (error instanceof Error ? error.message : String(error));
      errors.push(message);
      onError(message);
    },
    lawSearched: ({ query, region, reused }, round) => searches.push({ round: round.id, query, region: regionName(region), reused }),
  });
  const start = Date.now();
  /** 跳过的空等累计多少毫秒，后面的转写片段跟着提前。 */
  let skipped = 0;
  for (const segment of segments) {
    if (stopped()) break;
    const due = start + segment.atMs / speed - skipped;
    const wait = due - Date.now();
    if (wait > 0) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([new Promise((resolve) => (timer = setTimeout(resolve, wait))), pipeline.idle()]);
      clearTimeout(timer);
      skipped += Math.max(0, due - Date.now());
    }
    pipeline.ingest(segment);
  }
  await pipeline.idle();
  pipeline.close();
  return { observed, errors, searches };
}
