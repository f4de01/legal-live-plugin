import { anySignal } from '../abort.ts';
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

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/** 一次外部请求的取消范围：调用方给的 signal 触发、或包装层自己（超时、不再要了）触发 controller，都取消这次请求。 */
interface Scope {
  controller: AbortController;
  signal: AbortSignal;
}

function scope(given: AbortSignal | undefined): Scope {
  const controller = new AbortController();
  return { controller, signal: given ? anySignal([given, controller.signal]) : controller.signal };
}

/**
 * 等 work 最多 ms 毫秒：超时就取消这次请求，按 TimeoutError 出错；请求被取消时不再等它，按取消的原因出错。
 * 不再等之后它再出错也不会变成没人接的 rejection。
 */
function within<T>(work: Promise<T>, ms: number, { controller, signal }: Scope): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => controller.abort(new TimeoutError(ms)), ms);
    const settle = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      settle();
      reject(asError(signal.reason));
    };
    work.then(
      (value) => {
        settle();
        resolve(value);
      },
      (error: unknown) => {
        settle();
        reject(asError(error));
      },
    );
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function timedLlm(llm: LlmBackend, ms: number): LlmBackend {
  return {
    async *stream(request, given) {
      const cancel = scope(given);
      const chunks = llm.stream(request, cancel.signal)[Symbol.asyncIterator]();
      let finished = false;
      try {
        for (;;) {
          const next = await within(chunks.next(), ms, cancel);
          if (next.done) {
            finished = true;
            return;
          }
          yield next.value;
        }
      } finally {
        // 超时、出错或消费方不再读时，取消这次请求并告诉后端可以收尾；不等它，它可能正卡着
        if (!finished) {
          cancel.controller.abort();
          chunks.return?.().catch(() => {});
        }
      }
    },
  };
}

export function timedLaw(law: LawSearch, ms: number): LawSearch {
  return {
    async search(request, given) {
      const cancel = scope(given);
      return within(law.search(request, cancel.signal), ms, cancel);
    },
  };
}

export function timedGov(gov: GovSearch, ms: number): GovSearch {
  return {
    async search(request, given) {
      const cancel = scope(given);
      return within(gov.search(request, cancel.signal), ms, cancel);
    },
  };
}
