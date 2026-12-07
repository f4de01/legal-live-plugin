/**
 * 开播前自检（#52）：live 启动时对每个外部依赖各发几次不花钱的请求，量每次耗时、记下失败；
 * 有一次失败或慢过阈值就在检索指示上报提醒，提示查代理。不进文字记录，不算法规检索次数。
 * 发什么请求、阈值怎么来的，见 docs/接口/连接失败.md「开播前自检」。
 */
import type { Config } from './config.ts';
import { reason } from './connect.ts';
import { selfCheckDeepSeek } from './deepseek.ts';
import type { Fetch } from './host.ts';
import { selfCheckFaRui } from './law/farui.ts';
import type { SelfCheckWarn } from './pipeline/status.ts';
import type { Dependency } from './pipeline/timeout.ts';

/**
 * 一次自检请求超过这么久算「太慢」（毫秒）。关掉代理时三个依赖 60 次全在 0.5 秒内（最慢 461 毫秒）；
 * 开着代理（TUN）时 DeepSeek 好的时段多数 0.3～0.4 秒，差的时段成功的也要 0.8～8.5 秒、近一半失败；
 * 问题总结的目标是 3 秒，单建连接就超过 2 秒的已经吃掉大半。见 docs/接口/连接失败.md「开播前自检」。
 */
export const SLOW_MS = 2_000;
/** 每个依赖发几次。 */
export const ROUNDS = 3;
/** 一次自检请求最多等多久（毫秒），超了算失败。 */
const TIMEOUT_MS = 10_000;

export interface SelfCheckOptions {
  /** 经宿主发请求（src/host.ts）。 */
  fetch: Fetch;
  /** 某个依赖失败或太慢时调用；live 里是 pipeline.beginSelfCheck() 的返回。 */
  warn: SelfCheckWarn;
  /** 每次请求的耗时和失败原因打到哪，默认终端。 */
  log?: (line: string) => void;
  rounds?: number;
  slowMs?: number;
  timeoutMs?: number;
}

export interface SelfCheckAttempt {
  ms: number;
  /** 失败原因；成功时没有。 */
  error?: string;
}

export interface SelfCheckResult {
  dependency: Dependency;
  attempts: SelfCheckAttempt[];
  /** 没有另发请求、沿用了哪个依赖的结果（attempts 就是那边的）；汇总耗时时不重复算。 */
  sameAs?: Dependency;
  /** 报给检索指示的提醒；没问题时为 null。 */
  problem: string | null;
}

/** 自检三个外部依赖。不会抛错：连不上的照样返回结果、报提醒。 */
export async function selfCheck(config: Config, options: SelfCheckOptions): Promise<SelfCheckResult[]> {
  const { fetch, warn, log = console.log, rounds = ROUNDS, slowMs = SLOW_MS, timeoutMs = TIMEOUT_MS } = options;
  const deepseek = { apiKey: config.backends.deepseek?.apiKey ?? '', baseUrl: config.backends.deepseek?.baseUrl, fetch };
  const farui = { endpoint: config.backends.farui?.endpoint, fetch };

  async function check(dependency: Dependency, probe: (signal: AbortSignal) => Promise<void>): Promise<SelfCheckResult> {
    const attempts: SelfCheckAttempt[] = [];
    for (let i = 1; i <= rounds; i += 1) {
      const startedAt = performance.now();
      let error: string | undefined;
      try {
        await probe(AbortSignal.timeout(timeoutMs));
      } catch (caught) {
        error = caught instanceof DOMException && caught.name === 'TimeoutError' ? `${timeoutMs / 1000} 秒没有返回` : reason(caught);
      }
      const ms = Math.round(performance.now() - startedAt);
      attempts.push(error === undefined ? { ms } : { ms, error });
      log(`开播前自检 ${dependency} 第 ${i} 次：${error === undefined ? '' : '失败，'}${ms} 毫秒${error === undefined ? '' : `（${error}）`}`);
    }
    return { dependency, attempts, problem: problemOf(attempts, slowMs) };
  }

  const [llm, law] = await Promise.all([
    check('大模型后端', (signal) => selfCheckDeepSeek(deepseek, signal)),
    check('法律检索', (signal) => selfCheckFaRui(farui, signal)),
  ]);
  // 政府网站搜索不另发、沿用大模型后端的结果，也不比较两边的地址：配置里只有 backends.deepseek 一份地址和 Key，
  // 两者都从这里取（见 src/deepseek.ts），地址必然相同。哪天配置能给政府网站搜索单写地址，这里要改成另测
  log('开播前自检 政府网站搜索：和大模型后端同一个地址，沿用上面的结果');
  const gov: SelfCheckResult = { ...llm, dependency: '政府网站搜索', sameAs: '大模型后端' };
  const results = [llm, law, gov];
  for (const { dependency, problem } of results) {
    log(`开播前自检 ${dependency}：${problem ?? '正常'}`);
    if (problem) warn(dependency, problem);
  }
  return results;
}

function problemOf(attempts: SelfCheckAttempt[], slowMs: number): string | null {
  const failed = attempts.filter((a) => a.error !== undefined);
  if (failed.length) return `开播前自检 ${attempts.length} 次有 ${failed.length} 次失败（${failed[0]?.error}），查一下代理`;
  const slowest = Math.max(...attempts.map((a) => a.ms));
  if (slowest > slowMs) return `开播前自检偏慢（最慢 ${(slowest / 1000).toFixed(1)} 秒，超过 ${slowMs / 1000} 秒），查一下代理`;
  return null;
}
