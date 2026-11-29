import { TimeoutError } from './timeout.ts';
import type { Clock, ScreenEvent } from './types.ts';

/** 检索指示管着的外部依赖。 */
export type Dependency = '大模型后端' | '法律检索' | '政府网站搜索';

export interface SearchStatus {
  /** 这个依赖刚成功做完一次。 */
  ok(dependency: Dependency): void;
  /** 这个依赖刚出了错或超时。 */
  failed(dependency: Dependency, error: unknown): void;
}

/**
 * 检索指示：每个依赖以最近一次的结果为准，都正常时指示正常，有出错的就把出错的依赖和原因都写上。
 * 只在指示变了时上屏，一开始算正常。
 */
export function createSearchStatus(clock: Clock, emit: (event: ScreenEvent) => void): SearchStatus {
  const failing = new Map<Dependency, string>();
  let shown: string | null = null;

  function update() {
    const reason = failing.size ? [...failing].map(([dependency, why]) => `${dependency}${why}`).join('；') : null;
    if (reason === shown) return;
    shown = reason;
    emit(reason === null
      ? { type: 'status', at: clock.now(), stage: 'search', ok: true }
      : { type: 'status', at: clock.now(), stage: 'search', ok: false, reason });
  }

  return {
    ok(dependency) {
      failing.delete(dependency);
      update();
    },
    failed(dependency, error) {
      const message = error instanceof Error ? error.message : String(error);
      failing.set(dependency, error instanceof TimeoutError ? `超时：${message}` : `出错：${message}`);
      update();
    },
  };
}
