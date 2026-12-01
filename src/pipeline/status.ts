import { TimeoutError, type Dependency } from './timeout.ts';
import type { Clock, Indicator, ScreenEvent } from './types.ts';

/** 只分正常和出错的来源（检索、识别）报的「null 或原因」换成指示。 */
export function errorOrOk(problem: string | null): Indicator {
  return problem === null ? { level: 'ok' } : { level: 'error', reason: problem };
}

/** 一次已发起的依赖调用，返回时凭它回报结果。 */
export interface DependencyCall {
  /** 这次调用成功做完了。 */
  ok(): void;
  /** 这次调用出了错或超时。 */
  failed(error: unknown): void;
}

export interface SearchStatus {
  /** 发起一次对这个依赖的调用，返回时用拿到的登记回报结果。 */
  begin(dependency: Dependency): DependencyCall;
  /** 开播前自检发现这个依赖可能有问题：报提醒，直到它下一次真实调用成功。 */
  warn(dependency: Dependency, why: string): void;
}

/**
 * 检索指示：每个依赖以最近发起的那次调用为准，都正常时指示正常，有出错的就把出错的依赖和原因都写上。
 * 较早发起的调用若在较新发起的调用之后才返回，它的结果不改变指示；较新的还没返回时照常生效。
 * 开播前自检的提醒不变红：没有出错时报提醒；有出错时变红，原因里出错的在前、提醒的在后。
 * 某个依赖的提醒在它之后第一次真实调用成功时消失。只在指示变了时上屏，一开始算正常。
 */
export function createSearchStatus(clock: Clock, emit: (event: ScreenEvent) => void): SearchStatus {
  const failing = new Map<Dependency, string>();
  const warnings = new Map<Dependency, string>();
  /** 每个依赖发起过几次调用，和指示现在依据的是第几次。 */
  const begun = new Map<Dependency, number>();
  const reflected = new Map<Dependency, number>();
  let shown = JSON.stringify({ level: 'ok' });

  function update() {
    const reasons = [...failing, ...warnings].map(([dependency, why]) => `${dependency}${why}`);
    const indicator: Indicator = !reasons.length
      ? { level: 'ok' }
      : { level: failing.size ? 'error' : 'warning', reason: reasons.join('；') };
    const key = JSON.stringify(indicator);
    if (key === shown) return;
    shown = key;
    emit({ type: 'status', at: clock.now(), stage: 'search', ...indicator });
  }

  return {
    warn(dependency, why) {
      warnings.set(dependency, why);
      update();
    },
    begin(dependency) {
      const seq = (begun.get(dependency) ?? 0) + 1;
      begun.set(dependency, seq);
      /** 比指示现在依据的那次更早发起的，晚到了也不算。 */
      const report = (why: string | null) => {
        if (seq < (reflected.get(dependency) ?? 0)) return;
        reflected.set(dependency, seq);
        if (why === null) {
          failing.delete(dependency);
          warnings.delete(dependency);
        } else failing.set(dependency, why);
        update();
      };
      return {
        ok: () => report(null),
        failed(error) {
          const message = error instanceof Error ? error.message : String(error);
          report(error instanceof TimeoutError ? `超时：${message}` : `出错：${message}`);
        },
      };
    },
  };
}
