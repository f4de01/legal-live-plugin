/**
 * 连接没建起来时自动重试一次（#54）。大模型后端、法规检索、政府网站搜索发请求都经这里。
 * 哪些失败算「连接没建起来」按实测定：电脑上是本机实测的 Node fetch 错误形状，iPad 上是构建机实测的 URLSession code
 * （外壳经 HostFetchError 报上来），见 docs/接口/连接失败.md。
 */
import { HostFetchError, type Fetch } from './host.ts';
import type { Dependency } from './pipeline/timeout.ts';

/**
 * 实测在连接阶段出现的 cause.code：域名解析不到、端口被拒、连接超时。
 * EAI_AGAIN（DNS 暂时失败）本机造不出来，按 getaddrinfo 的同类错误一并认。
 */
const NOT_CONNECTED_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT']);
/** ECONNRESET 只认这一种：TLS 握手没完成就断了，请求还没发出去。别的 ECONNRESET 可能发生在请求发出之后。 */
const TLS_NOT_ESTABLISHED = 'before secure TLS connection was established';

/**
 * iPad 外壳（URLSession）报的 NSURLErrorDomain code，在 macOS 构建机上实测（docs/接口/连接失败.md「iPad（URLSession）」）。
 * 只收确定请求还没发出去的。-1005（连接断了）请求发出前后都报，分不清，不收。
 */
const URL_SESSION_NOT_CONNECTED = new Set([
  -1003, // NSURLErrorCannotFindHost：主机名解析不到
  -1004, // NSURLErrorCannotConnectToHost：端口被拒
  -1200, // NSURLErrorSecureConnectionFailed：加密连接没建起来（握手中途被关、被 RST），加密的请求一定还没发出
]);

/** 这次 fetch 失败是不是连接没建起来（请求没发到服务端）。认的范围故意窄：拿不准的不算。 */
export function notConnected(error: unknown): boolean {
  if (error instanceof HostFetchError) {
    return error.domain === 'NSURLErrorDomain' && error.code !== undefined && URL_SESSION_NOT_CONNECTED.has(error.code);
  }
  if (!(error instanceof TypeError) || error.message !== 'fetch failed') return false;
  const cause: unknown = error.cause;
  if (!(cause instanceof Error) || !('code' in cause)) return false;
  if (typeof cause.code === 'string' && NOT_CONNECTED_CODES.has(cause.code)) return true;
  return cause.code === 'ECONNRESET' && cause.message.includes(TLS_NOT_ESTABLISHED);
}

/** 原因写给人看：fetch 自己的消息只有「fetch failed」，把 cause 的消息接上。 */
export function reason(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.cause instanceof Error ? `${error.message}：${error.cause.message}` : error.message;
}

export interface ConnectRetry {
  /** 经宿主发请求（src/host.ts）。三个依赖的 Options 都经 Pick 取这一项。 */
  fetch: Fetch;
  /** 哪个依赖，写进终端那一行。 */
  who: Dependency;
  /** 连接没建起来、重试成功时打的那一行，默认打到终端。三个依赖的 Options 都经 Pick 取这一项。 */
  onLog?: (line: string) => void;
}

/**
 * fetch 一次；连接没建起来就立即用同样的请求再发一次，只重试一次。拿到响应（不论状态码）就返回，
 * 流式输出开始之后断的不归这里管。重试前已取消的不再发，重试中取消照旧立即生效（fetch 自己听 signal）。
 * 两次都受调用方超时包装的同一个 signal 管，不另外加时间。
 * 重试也失败时，报错写成「<第二次的原因>（连不上，已重试一次）」，cause 是第二次的错误。
 */
export async function fetchRetryingConnect(url: string | URL, init: RequestInit, { fetch, who, onLog = console.log }: ConnectRetry): Promise<Response> {
  let first: unknown;
  try {
    return await fetch(url, init);
  } catch (error) {
    if (!notConnected(error)) throw error;
    first = error;
  }
  init.signal?.throwIfAborted();
  try {
    const response = await fetch(url, init);
    onLog(`${who}连不上（${reason(first)}），已重试一次，重试成功`);
    return response;
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new Error(`${reason(error)}（连不上，已重试一次）`, { cause: error });
  }
}
