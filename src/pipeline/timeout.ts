import type { GovSearch } from '../gov/search.ts';
import type { LawSearch } from '../law/search.ts';
import type { LlmBackend } from '../llm/backend.ts';

/** 检索指示管着的外部依赖。 */
export type Dependency = '大模型后端' | '法律检索' | '政府网站搜索';

/**
 * 每个外部依赖等多久算超时（毫秒）。大模型后端按流式输出的每一块算：一块到下一块之间等这么久。
 * 法睿实测偶尔要 20 秒左右（见 docs/接口/通义法睿.md），那时结果已经赶不上直播，按超时算。
 */
export const DEFAULT_TIMEOUTS_MS: Record<Dependency, number> = {
  大模型后端: 15_000,
  法律检索: 15_000,
  政府网站搜索: 15_000,
};

/** 外部依赖在限定时间内没有返回。 */
export class TimeoutError extends Error {
  constructor(ms: number) {
    super(`${ms / 1000} 秒没有返回`);
    this.name = 'TimeoutError';
  }
}

/** 等 work 最多 ms 毫秒；超时之后它再出错也不会变成没人接的 rejection。 */
function within<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new TimeoutError(ms)), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

export function timedLlm(llm: LlmBackend, ms: number): LlmBackend {
  return {
    async *stream(request) {
      const chunks = llm.stream(request)[Symbol.asyncIterator]();
      let finished = false;
      try {
        for (;;) {
          const next = await within(chunks.next(), ms);
          if (next.done) {
            finished = true;
            return;
          }
          yield next.value;
        }
      } finally {
        // 不再要时告诉后端可以收尾；不等它，它可能正卡着。卡着的那次请求停不下来，只是不再有人等它的结果
        if (!finished) chunks.return?.().catch(() => {});
      }
    },
  };
}

export function timedLaw(law: LawSearch, ms: number): LawSearch {
  return { search: async (request) => within(law.search(request), ms) };
}

export function timedGov(gov: GovSearch, ms: number): GovSearch {
  return { search: async (request) => within(gov.search(request), ms) };
}
