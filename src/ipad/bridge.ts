/**
 * iPad 上的宿主：网页经 WebKit 消息通道请 Swift 外壳代办（ADR-0003）。网页发消息用
 * webkit.messageHandlers.legalLive.postMessage，外壳回话调 globalThis.legalLiveBridge.receive。
 *
 * 网页发给外壳的（kind 分辨）：
 *   { kind: 'fetch', id, url, method, headers, body }   代发一次请求；body 是文本或 null
 *   { kind: 'abort', id }                               核心不要这次请求了
 *   { kind: 'writeRecord', id, folder, file, text }     写一份文字记录
 *   { kind: 'readConfig', id }                          要设置页里的配置（含钥匙串里的密钥）
 *   { kind: 'log', level, line }                        网页里的一行日志，记进 App 的日志
 *   { kind: 'ready' }                                   核心起来了，globalThis.legalLive 已放上：外壳可以喂转写片段、报识别指示
 *   { kind: 'ended', id }                               外壳请的收尾办完了：当前这一位的文字记录已经经外壳写完（没说话的不写）
 * 外壳请网页收尾（#94）：调 globalThis.legalLiveBridge.end(id, keepGoing)。关副屏时 keepGoing 为 false，
 * 外壳等到 ended 再拆 WebView；退到后台时为 true，收尾后副屏清空、核心重新起来（新的一场），之后的转写算新的一位。
 * 外壳回给网页的（id 对上发出的那条，type 分辨）：
 *   { id, type: 'head', status, headers }   请求有了回应，返回体接着来
 *   { id, type: 'chunk', base64 }           返回体的一段，按到达的先后
 *   { id, type: 'end' }                     返回体完了
 *   { id, type: 'done', value }             写文字记录办完，value 是写到了哪
 *   { id, type: 'config', value }           设置页里的配置，形状见 src/core-config.ts 的 CoreConfig，核心起来前校验
 *   { id, type: 'error', message, domain?, code? }
 *                                           出错；回应头之前到就是请求失败，之后到就是返回体断了。代发请求失败时
 *                                           domain、code 是 URLSession 报的 NSError 原样（如 NSURLErrorDomain、-1003），
 *                                           回应头之前到的抛成 HostFetchError 带上它们，核心据此判断连接没建起来、要不要重试（#92）
 */
// HostFetchError 从核心取：核心包里副屏通道和核心分开打，直接引 host.ts 会多出一份类，核心的 instanceof 认不出
import { HostFetchError, type Host } from '../core.ts';
import { isRecord } from '../json.ts';

export type ShellMessage =
  | { kind: 'fetch'; id: number; url: string; method: string; headers: Record<string, string>; body: string | null }
  | { kind: 'abort'; id: number }
  | { kind: 'writeRecord'; id: number; folder: string; file: string; text: string }
  | { kind: 'readConfig'; id: number }
  | { kind: 'log'; level: 'info' | 'error'; line: string }
  | { kind: 'ready' }
  | { kind: 'ended'; id: number };

export interface Bridge {
  host: Host;
  /** 核心起来了，告诉外壳。 */
  ready(): void;
  /** 外壳请收尾（外壳调 legalLiveBridge.end）；交给 onEnd 设的处理，还没设时当即回 ended。 */
  end(id: unknown, keepGoing: unknown): void;
  /** 设收尾的处理：办完后调 ended(id)。 */
  onEnd(handler: (id: number, keepGoing: boolean) => void): void;
  /** 外壳请的收尾（id 是外壳给的）办完了，告诉外壳。 */
  ended(id: number): void;
  /** 外壳的一条回话。认不出的丢掉。 */
  receive(reply: unknown): void;
  /** 网页里的一行日志交给外壳。 */
  log(level: 'info' | 'error', line: string): void;
}

interface Pending {
  head?(status: number, headers: Record<string, string>): void;
  chunk?(bytes: Uint8Array): void;
  end?(): void;
  done?(value: string): void;
  config?(value: unknown): void;
  /** domain、code 是外壳报的系统错误（NSError），外壳没带时为 undefined。 */
  error(message: string, domain?: string, code?: number): void;
}

/**
 * 配置默认问外壳要：设置页里填的，密钥存在钥匙串里（#81）。给了 config（假后端）就用它，不问外壳。
 * 形状见 src/core-config.ts 的 CoreConfig，核心起来前会校验，写错时报错以「设置：」开头。
 */
export function createBridge(post: (message: ShellMessage) => void, config?: unknown): Bridge {
  const pending = new Map<number, Pending>();
  let nextId = 0;
  let endHandler: ((id: number, keepGoing: boolean) => void) | undefined;

  function fetchViaShell(url: string | URL, init: RequestInit): Promise<Response> {
    const id = (nextId += 1);
    const { signal } = init;
    const requestBody = init.body ?? null;
    if (requestBody !== null && typeof requestBody !== 'string') return Promise.reject(new Error('外壳只代发文本的请求体'));
    return new Promise<Response>((resolve, reject) => {
      let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
      const finish = () => {
        pending.delete(id);
        signal?.removeEventListener('abort', onAbort);
      };
      const aborted = () => (signal?.reason instanceof Error ? signal.reason : new Error('请求被取消'));
      const onAbort = () => {
        finish();
        post({ kind: 'abort', id });
        if (stream) stream.error(aborted());
        else reject(aborted());
      };
      if (signal?.aborted) {
        reject(aborted());
        return;
      }
      signal?.addEventListener('abort', onAbort);
      pending.set(id, {
        head(status, headers) {
          // 核心读到想要的就不读了（如 SSE 的 [DONE]）：这条的后续回话丢掉，外壳那边停掉
          const body = new ReadableStream<Uint8Array>({
            start: (controller) => void (stream = controller),
            cancel() {
              finish();
              post({ kind: 'abort', id });
            },
          });
          resolve(new Response(body, { status, headers }));
        },
        chunk(bytes) {
          if (stream) stream.enqueue(bytes);
          else this.error('外壳回话的顺序不对：没回应头就送来返回体');
        },
        end() {
          if (!stream) {
            this.error('外壳回话的顺序不对：没回应头就说完了');
            return;
          }
          finish();
          stream.close();
        },
        error(message, domain, code) {
          finish();
          // 回应头之后断的是返回体断了，不归重试管；之前的带上 domain、code，核心据此判断连接没建起来
          if (stream) stream.error(new Error(message));
          else reject(new HostFetchError(message, domain, code));
        },
      });
      const headers: Record<string, string> = {};
      new Headers(init.headers).forEach((value, name) => (headers[name] = value));
      post({ kind: 'fetch', id, url: String(url), method: init.method ?? 'GET', headers, body: requestBody });
    });
  }

  return {
    host: {
      fetch: fetchViaShell,
      readConfig() {
        if (config !== undefined) return Promise.resolve(config);
        const id = (nextId += 1);
        return new Promise<unknown>((resolve, reject) => {
          pending.set(id, {
            config(value) {
              pending.delete(id);
              resolve(value);
            },
            error(message) {
              pending.delete(id);
              reject(new Error(message));
            },
          });
          post({ kind: 'readConfig', id });
        });
      },
      configSource: '设置',
      writeRecord(folder, file, text) {
        const id = (nextId += 1);
        return new Promise<string>((resolve, reject) => {
          pending.set(id, {
            done(value) {
              pending.delete(id);
              resolve(value);
            },
            error(message) {
              pending.delete(id);
              reject(new Error(message));
            },
          });
          post({ kind: 'writeRecord', id, folder, file, text });
        });
      },
    },
    receive(reply) {
      if (!isRecord(reply) || typeof reply.id !== 'number') return;
      const call = pending.get(reply.id);
      if (!call) return;
      if (reply.type === 'head' && typeof reply.status === 'number') call.head?.(reply.status, stringRecord(reply.headers));
      else if (reply.type === 'chunk' && typeof reply.base64 === 'string') call.chunk?.(fromBase64(reply.base64));
      else if (reply.type === 'end') call.end?.();
      else if (reply.type === 'done' && typeof reply.value === 'string') call.done?.(reply.value);
      else if (reply.type === 'config') call.config?.(reply.value);
      else if (reply.type === 'error') {
        call.error(
          typeof reply.message === 'string' ? reply.message : '外壳报错，没写原因',
          typeof reply.domain === 'string' ? reply.domain : undefined,
          typeof reply.code === 'number' ? reply.code : undefined,
        );
      }
    },
    log: (level, line) => post({ kind: 'log', level, line }),
    ready: () => post({ kind: 'ready' }),
    end(id, keepGoing) {
      if (typeof id !== 'number') return;
      if (endHandler) endHandler(id, keepGoing === true);
      else post({ kind: 'ended', id });
    },
    onEnd: (handler) => void (endHandler = handler),
    ended: (id) => post({ kind: 'ended', id }),
  };
}

function stringRecord(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
}

function fromBase64(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
