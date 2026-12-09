import { readFileSync } from 'node:fs';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer as createNetServer, type Server as NetServer, type Socket } from 'node:net';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { notConnected } from '../src/connect.ts';
import { createDeepSeekGovSearch } from '../src/gov/deepseek.ts';
import { HostFetchError } from '../src/host.ts';
import type { GovSearch } from '../src/gov/search.ts';
import { parseJsonObject } from '../src/json.ts';
import { createFaRuiLawSearch } from '../src/law/farui.ts';
import type { LawSearch } from '../src/law/search.ts';
import type { LlmBackend } from '../src/llm/backend.ts';
import { createDeepSeekBackend } from '../src/llm/deepseek.ts';
import { createPipeline, type PipelineDeps } from '../src/pipeline/pipeline.ts';
import type { ScreenEvent } from '../src/pipeline/types.ts';

/*
 * 连接没建起来时自动重试一次（#54）。替身是本机起的 HTTPS 服务器，每条 TCP 连接按计划处理：
 * - cut：收到客户端的第一个包（TLS ClientHello）就关掉连接。实测 fetch 报 fetch failed，
 *   cause 是 ECONNRESET「Client network socket disconnected before secure TLS connection was established」，
 *   和 2026-11-30 预演里代理软件掐断 DeepSeek 时一样（见 docs/接口/连接失败.md）；
 * - hang：连上了但一直不理；
 * - serve：照常走 HTTPS，交给 respond 作答。
 */

const cert = readFileSync(new URL('./fixtures/tls-cert.pem', import.meta.url), 'utf8');
const key = readFileSync(new URL('./fixtures/tls-key.pem', import.meta.url), 'utf8');
const LAW_FIXTURE = parseJsonObject(readFileSync(new URL('../tools/fixtures/farui-law-search.json', import.meta.url), 'utf8'), '法睿的录制');
const SEARCH_FIXTURE = parseJsonObject(readFileSync(new URL('../tools/fixtures/deepseek-search.json', import.meta.url), 'utf8'), 'DeepSeek 搜索的录制');

beforeAll(() => {
  // 替身用自签证书，让本进程的 fetch 认它
  setDefaultCACertificates([...getCACertificates('default'), cert]);
});

type Plan = 'cut' | 'hang' | 'serve';

interface Substitute {
  url: string;
  /** 替身收到的 TCP 连接数。 */
  connections: number;
  /** 真到了替身的业务请求：路径和请求体。 */
  requests: { path: string; body: string }[];
}

const running: { net: NetServer; https: HttpsServer; sockets: Set<Socket> }[] = [];

afterEach(async () => {
  for (const { net, https, sockets } of running.splice(0)) {
    for (const socket of sockets) socket.destroy();
    https.closeAllConnections();
    await new Promise((resolve) => net.close(resolve));
  }
});

async function substitute(
  plans: Plan[],
  respond: (path: string, body: string, res: ServerResponse) => void = (_path, _body, res) => res.end('{}'),
  onConnection: (index: number) => void = () => {},
): Promise<Substitute> {
  const sockets = new Set<Socket>();
  const https = createHttpsServer({ key, cert }, (req: IncomingMessage, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => (body += chunk));
    req.on('end', () => {
      sub.requests.push({ path: req.url ?? '', body });
      respond(req.url ?? '', body, res);
    });
  });
  const net = createNetServer((socket) => {
    const index = sub.connections;
    sub.connections += 1;
    sockets.add(socket);
    socket.on('error', () => {});
    onConnection(index);
    const plan = plans[index] ?? 'serve';
    if (plan === 'cut') socket.once('data', () => socket.destroy());
    else if (plan === 'serve') https.emit('connection', socket);
  });
  running.push({ net, https, sockets });
  await new Promise<void>((resolve) => net.listen(0, '127.0.0.1', resolve));
  const address = net.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const sub: Substitute = { url: `https://127.0.0.1:${port}`, connections: 0, requests: [] };
  return sub;
}

const 辞退 = {
  gist: '连麦者被公司口头辞退，想知道能否要赔偿',
  facts: ['在公司工作三年'],
  caseType: '劳动争议',
  region: null,
  followUps: [],
};

/** 大模型后端的替身作答：一行一块的 SSE，最后 [DONE]。 */
function sse(res: ServerResponse, text: string) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (let i = 0; i < text.length; i += 20) {
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text.slice(i, i + 20) } }] })}\n\n`);
  }
  res.end('data: [DONE]\n\n');
}

function lawResponse(_path: string, _body: string, res: ServerResponse) {
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(LAW_FIXTURE.response));
}

function govResponse(_path: string, _body: string, res: ServerResponse) {
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(SEARCH_FIXTURE.response));
}

function farui(sub: Substitute, log: string[] = []): LawSearch {
  return createFaRuiLawSearch({ apiKey: 'test', endpoint: sub.url, fetch, onLog: (line) => log.push(line) });
}

function deepseek(sub: Substitute, log: string[] = []): LlmBackend {
  return createDeepSeekBackend({ apiKey: 'test', model: 'test', baseUrl: sub.url, fetch, onLog: (line) => log.push(line) });
}

function govSearch(sub: Substitute, log: string[] = []): GovSearch {
  return createDeepSeekGovSearch({ apiKey: 'test', domains: ['gov.cn'], baseUrl: sub.url, fetch, onLog: (line) => log.push(line) });
}

async function collect(stream: AsyncIterable<string>): Promise<string> {
  let text = '';
  for await (const chunk of stream) text += chunk;
  return text;
}

async function rejection(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
  } catch (error) {
    return error;
  }
  throw new Error('没有报错');
}

const 请求 = { query: '违法解除劳动合同 赔偿金', region: null };

/** 照 docs/接口/连接失败.md 录下的形状造一个 fetch 的失败：TypeError，cause 带 code 和消息。 */
function fetchError(code: string, message: string, outer = 'fetch failed'): TypeError {
  return new TypeError(outer, { cause: Object.assign(new Error(message), { code }) });
}

describe('连接没建起来的判断（按实测的错误形状）', () => {
  it.each([
    ['ENOTFOUND', 'getaddrinfo ENOTFOUND nosuch-probe'],
    ['ECONNREFUSED', 'connect ECONNREFUSED 127.0.0.1:53760'],
    ['UND_ERR_CONNECT_TIMEOUT', 'Connect Timeout Error (attempted address: 192.168.111.253:443, timeout: 10000ms)'],
    ['ECONNRESET', 'Client network socket disconnected before secure TLS connection was established'],
  ])('%s「%s」算连接没建起来', (code, message) => {
    expect(notConnected(fetchError(code, message))).toBe(true);
  });

  it.each([
    ['ECONNRESET', 'read ECONNRESET', 'fetch failed'],
    ['UND_ERR_SOCKET', 'other side closed', 'fetch failed'],
    ['UND_ERR_SOCKET', 'other side closed', 'terminated'],
    ['DEPTH_ZERO_SELF_SIGNED_CERT', 'self-signed certificate', 'fetch failed'],
  ])('%s「%s」（外层 %s）不算', (code, message, outer) => {
    expect(notConnected(fetchError(code, message, outer))).toBe(false);
  });

  it('取消和超时的错误不算', () => {
    expect(notConnected(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))).toBe(false);
    expect(notConnected(new Error('切到下一位'))).toBe(false);
  });
});

describe('连接没建起来的判断：iPad 外壳报的错（URLSession 的 domain、code，按构建机实测）', () => {
  const shellError = (domain: string | undefined, code: number | undefined) => new HostFetchError('外壳给人看的原因', domain, code);

  it.each([
    [-1003, '主机名解析不到'],
    [-1004, '端口被拒'],
    [-1200, '加密连接没建起来：收到 ClientHello 后关连接'],
  ])('NSURLErrorDomain %i（%s）算连接没建起来', (code) => {
    expect(notConnected(shellError('NSURLErrorDomain', code))).toBe(true);
  });

  it.each<[string | undefined, number | undefined, string]>([
    ['NSURLErrorDomain', -999, '取消'],
    ['NSURLErrorDomain', -1001, '超时'],
    ['NSURLErrorDomain', -1005, '连接断了：请求发出前后都报'],
    ['NSURLErrorDomain', -1202, '证书不受信'],
    ['NSURLErrorDomain', -1009, '没联网：构建机上造不出来，没实测'],
    ['NSURLErrorDomain', -1, '清单外的 code'],
    ['kCFErrorDomainCFNetwork', -1003, '别的 domain'],
    ['NSURLErrorDomain', undefined, '没带 code'],
    [undefined, -1003, '没带 domain'],
  ])('%s %s（%s）不算', (domain, code) => {
    expect(notConnected(shellError(domain, code))).toBe(false);
  });

  it('只带了外壳的消息、没有 domain 和 code 的普通错误不算（回归保护）', () => {
    expect(notConnected(new Error('未能找到使用指定主机名的服务器。'))).toBe(false);
  });
});

describe('连接没建起来时自动重试一次：三个依赖', () => {
  it('法律检索第一次连接被掐断、第二次正常：拿到法规，替身收到两次连接、业务请求只到一次，终端打一行', async () => {
    const sub = await substitute(['cut', 'serve'], lawResponse);
    const log: string[] = [];

    const statutes = await farui(sub, log).search(请求);

    expect(statutes.length).toBeGreaterThan(0);
    expect(sub.connections).toBe(2);
    expect(sub.requests).toHaveLength(1);
    expect(log).toHaveLength(1);
    expect(log[0]).toContain('法律检索');
    expect(log[0]).toContain('before secure TLS connection was established');
    expect(log[0]).toContain('重试成功');
  });

  it('政府网站搜索第一次连接被掐断、第二次正常：拿到结果，业务请求只到一次', async () => {
    const sub = await substitute(['cut', 'serve'], govResponse);
    const log: string[] = [];

    const pages = await govSearch(sub, log).search(请求);

    expect(pages.length).toBeGreaterThan(0);
    expect(sub.connections).toBe(2);
    expect(sub.requests).toHaveLength(1);
    expect(log).toEqual([expect.stringContaining('政府网站搜索')]);
  });

  it('大模型后端第一次连接被掐断、第二次正常：流式输出完整，业务请求只到一次', async () => {
    const sub = await substitute(['cut', 'serve'], (_path, _body, res) => sse(res, '可以主张赔偿金。'));
    const log: string[] = [];

    const text = await collect(deepseek(sub, log).stream({ system: 's', user: 'u', json: false }));

    expect(text).toBe('可以主张赔偿金。');
    expect(sub.connections).toBe(2);
    expect(sub.requests).toHaveLength(1);
    expect(log).toEqual([expect.stringContaining('大模型后端')]);
  });

  it('法睿两次连接都被掐断：报错写明第二次的原因和「（连不上，已重试一次）」，不重试第二次', async () => {
    const sub = await substitute(['cut', 'cut', 'serve'], lawResponse);

    const error = await rejection(farui(sub).search(请求));

    expect(error).toBeInstanceOf(Error);
    expect(error).toHaveProperty('message', expect.stringContaining('before secure TLS connection was established'));
    expect(error).toHaveProperty('message', expect.stringMatching(/（连不上，已重试一次）$/));
    expect(sub.connections).toBe(2);
    expect(sub.requests).toHaveLength(0);
  });

  it('法睿重试时两次请求用同一个 searchId', async () => {
    // 第一次连接被掐断，请求体到不了替身，只能在 fetch 这一边记下两次要发的请求体
    const sub = await substitute(['cut', 'serve'], lawResponse);
    const sent: string[] = [];
    const realFetch = globalThis.fetch;
    // 只记下发出去的请求体，不改它的行为
    globalThis.fetch = (input, init) => {
      if (typeof init?.body === 'string') sent.push(init.body);
      return realFetch(input, init);
    };
    try {
      await farui(sub).search(请求);
    } finally {
      globalThis.fetch = realFetch;
    }

    const ids = sent.map((body) => parseJsonObject(body, '请求体').searchId);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
    expect(parseJsonObject(sub.requests[0]?.body ?? '', '替身收到的请求体').searchId).toBe(ids[0]);
  });
});

describe('连接没建起来时自动重试一次：不该重试的', () => {
  it('请求发出后才断：不重试，替身只收到一次连接（回归保护）', async () => {
    const sub = await substitute([], (_path, _body, res) => res.socket?.destroy());

    await rejection(farui(sub).search(请求));

    expect(sub.connections).toBe(1);
    expect(sub.requests).toHaveLength(1);
  });

  it('收到 HTTP 错误码：不重试（回归保护）', async () => {
    const sub = await substitute([], (_path, _body, res) => res.writeHead(502).end('bad gateway'));

    const error = await rejection(govSearch(sub).search(请求));

    expect(error).toHaveProperty('message', expect.stringContaining('502'));
    expect(sub.requests).toHaveLength(1);
  });

  it('大模型后端输出到一半断：不重试，已输出的部分照常给出（回归保护）', async () => {
    const sub = await substitute([], (_path, _body, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '可以主张' } }] })}\n\n`);
      setTimeout(() => res.socket?.destroy(), 20);
    });
    const chunks: string[] = [];

    await rejection(
      (async () => {
        for await (const chunk of deepseek(sub).stream({ system: 's', user: 'u', json: false })) chunks.push(chunk);
      })(),
    );

    expect(chunks).toEqual(['可以主张']);
    expect(sub.connections).toBe(1);
    expect(sub.requests).toHaveLength(1);
  });

  it('第一次连接时就被取消：不再重试（回归保护）', async () => {
    const controller = new AbortController();
    const sub = await substitute(['cut', 'serve'], lawResponse, () => controller.abort(new Error('切到下一位')));

    const error = await rejection(farui(sub).search(请求, controller.signal));

    expect(error).toHaveProperty('message', '切到下一位');
    expect(sub.connections).toBe(1);
  });

  it('重试在途时取消：立即停下，按取消的原因出错，不写「已重试一次」', async () => {
    const controller = new AbortController();
    const sub = await substitute(['cut', 'hang'], lawResponse, (index) => {
      if (index === 1) setTimeout(() => controller.abort(new Error('切到下一位')), 20);
    });

    const error = await rejection(farui(sub).search(请求, controller.signal));

    expect(error).toHaveProperty('message', '切到下一位');
    expect(sub.connections).toBe(2);
  });
});

function searchStatus(events: ScreenEvent[]) {
  return events.flatMap((e) => (e.type === 'status' && e.stage === 'search' ? [e.level === 'ok' ? '正常' : e.reason] : []));
}

/** 核心管线接真的法睿适配器（连替身），大模型后端和政府网站搜索用进程内替身。 */
function pipelineWith(law: LawSearch, timeoutsMs?: PipelineDeps['timeoutsMs']) {
  const events: ScreenEvent[] = [];
  const llm: LlmBackend = {
    async *stream(request) {
      yield request.json ? JSON.stringify(辞退) : '可以主张赔偿金。';
    },
  };
  const pipeline = createPipeline({
    llm,
    law,
    gov: { search: () => Promise.resolve([]) },
    timeoutsMs,
    clock: { now: () => 1_000 },
    emit: (event) => events.push(event),
    onError: () => {},
  });
  pipeline.ingest({ id: 'c@0', speaker: '连麦者', atMs: 0, text: '我被公司辞退了，能要赔偿吗？', final: true });
  return { pipeline, events };
}

describe('连接没建起来时自动重试一次：副屏和检索指示', () => {
  it('第一次连接被掐断、重试成功：法规照常上屏，检索指示没变红', async () => {
    const sub = await substitute(['cut', 'serve'], lawResponse);
    const { pipeline, events } = pipelineWith(farui(sub));
    await pipeline.idle();

    const shown = events.filter((e) => e.type === 'statutes');
    expect(shown).toHaveLength(1);
    expect(shown[0]?.type === 'statutes' && shown[0].statutes.length).toBeGreaterThan(0);
    expect(searchStatus(events)).toEqual([]);
    expect(sub.connections).toBe(2);
  });

  it('两次都连不上：检索指示变红，写「出错：<第二次的原因>（连不上，已重试一次）」', async () => {
    const sub = await substitute(['cut', 'cut'], lawResponse);
    const { pipeline, events } = pipelineWith(farui(sub));
    await pipeline.idle();

    expect(searchStatus(events)).toEqual([expect.stringMatching(/^法律检索出错：.*before secure TLS connection was established.*（连不上，已重试一次）$/)]);
    expect(sub.connections).toBe(2);
  });

  it('两次加起来超过法律检索的超时：按超时报', async () => {
    const sub = await substitute(['cut', 'hang'], lawResponse);
    const { pipeline, events } = pipelineWith(farui(sub), { 法律检索: 300 });
    await pipeline.idle();

    expect(searchStatus(events)).toEqual(['法律检索超时：0.3 秒没有返回']);
    expect(sub.connections).toBe(2);
  });
});
