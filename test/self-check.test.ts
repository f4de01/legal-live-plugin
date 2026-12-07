import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import type { Config } from '../src/config.ts';
import type { LlmBackend } from '../src/llm/backend.ts';
import { createPipeline } from '../src/pipeline/pipeline.ts';
import type { ScreenEvent } from '../src/pipeline/types.ts';
import { selfCheck } from '../src/self-check.ts';

/*
 * 开播前自检（#52）。替身是本机起的 HTTP 服务器，按收到的第几个请求决定怎么答：
 * - ok：200 和一个空 JSON；
 * - cut：不答，直接掐断连接（fetch 报 fetch failed）；
 * - 数字：等这么多毫秒再答 200。
 * 法睿那一路照真实的网关答 400「AccessKeyId is mandatory」：不带 Key 的请求收到 HTTP 响应就算连得上。
 */

type Reply = 'ok' | 'cut' | number;

interface Substitute {
  url: string;
  /** 收到的 TCP 连接数。 */
  connections: number;
  requests: { method: string; path: string; headers: IncomingHttpHeaders }[];
}

const servers: ReturnType<typeof createServer>[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

async function substitute(replies: Reply[], answer: (res: ServerResponse) => void = (res) => res.end('{}')): Promise<Substitute> {
  const sub: Substitute = { url: '', connections: 0, requests: [] };
  const server = createServer((req, res) => {
    const reply = replies[sub.requests.length] ?? 'ok';
    sub.requests.push({ method: req.method ?? '', path: req.url ?? '', headers: req.headers });
    req.resume();
    if (reply === 'cut') req.socket.destroy();
    else if (reply === 'ok') answer(res);
    else setTimeout(() => answer(res), reply);
  });
  server.on('connection', () => (sub.connections += 1));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  sub.url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  return sub;
}

/** 法睿网关对不带 Key 的检索请求的真实回答（2026-11-30 实测，见 docs/接口/连接失败.md「开播前自检」）。 */
async function faruiGateway(replies: Reply[] = []): Promise<Substitute> {
  return substitute(replies, (res) => {
    res.statusCode = 400;
    res.end('{"Code":"MissingAccessKeyId","Message":"AccessKeyId is mandatory for this action."}');
  });
}

function config(deepseek: string, farui: string): Config {
  return {
    llm: { backend: 'deepseek', model: 'deepseek-chat' },
    lawSearch: { backend: 'farui' },
    govSearch: { backend: 'deepseek', domains: ['gov.cn'] },
    backends: {
      deepseek: { apiKey: 'sk-test', baseUrl: deepseek },
      farui: { apiKey: 'farui-key-test', endpoint: farui },
    },
    records: { dir: '.' },
    capture: { processName: '直播伴侣.exe' },
  };
}

/** 替身大模型后端：问题总结照答一份能用的 JSON，结论答一句话。 */
const llm: LlmBackend = {
  async *stream(request) {
    yield request.json ? JSON.stringify({ gist: '被辞退要赔偿', facts: [], followUps: [], searchTerms: ['经济补偿'] }) : '可以主张经济补偿。';
  },
};

function setupPipeline() {
  const events: ScreenEvent[] = [];
  const pipeline = createPipeline({
    llm,
    law: { search: () => Promise.resolve([]) },
    gov: { search: () => Promise.resolve([]) },
    clock: { now: () => 1_000 },
    emit: (event) => events.push(event),
    onError: () => {},
  });
  return { pipeline, events };
}

/** 副屏上检索指示收到的每一次变化。 */
function searchStatus(events: ScreenEvent[]) {
  return events.flatMap((e) => (e.type === 'status' && e.stage === 'search' ? [e.level === 'ok' ? '正常' : `${e.level}：${e.reason}`] : []));
}

const quiet = () => {};

describe('开播前自检', () => {
  it('大模型后端 3 次里失败 1 次：检索指示报提醒、写明是大模型后端失败；之后第一次真实调用成功，提醒消失', async () => {
    const deepseek = await substitute(['ok', 'cut', 'ok']);
    const farui = await faruiGateway();
    const { pipeline, events } = setupPipeline();

    await selfCheck(config(deepseek.url, farui.url), { fetch, warn: pipeline.beginSelfCheck(), log: quiet });

    const shown = searchStatus(events);
    expect(shown.every((s) => s.startsWith('warning：'))).toBe(true);
    expect(shown.at(-1)).toMatch(/^warning：大模型后端开播前自检 3 次有 1 次失败/);
    expect(shown.at(-1)).not.toContain('法律检索');

    pipeline.ingest({ id: '1', speaker: '连麦者', atMs: 0, text: '我被公司辞退了，能要赔偿吗？', final: true });
    await pipeline.idle();
    expect(searchStatus(events).at(-1)).toBe('正常');
  });

  it('有提醒时真实调用出错照旧变红；别的依赖调用成功不消掉这个依赖的提醒', async () => {
    const events: ScreenEvent[] = [];
    let lawCalls = 0;
    const pipeline = createPipeline({
      llm,
      law: { search: () => ((lawCalls += 1) === 1 ? Promise.reject(new Error('fetch failed')) : Promise.resolve([])) },
      gov: { search: () => Promise.resolve([]) },
      clock: { now: () => 1_000 },
      emit: (event) => events.push(event),
      onError: () => {},
    });
    const warn = pipeline.beginSelfCheck();
    warn('法律检索', '开播前自检偏慢');
    warn('政府网站搜索', '开播前自检偏慢');

    pipeline.ingest({ id: '1', speaker: '连麦者', atMs: 0, text: '我被公司辞退了，能要赔偿吗？', final: true });
    await pipeline.idle();
    const shown = searchStatus(events);
    expect(shown).toContain('error：法律检索出错：fetch failed；法律检索开播前自检偏慢');
    expect(shown.at(-1)).toBe('error：法律检索出错：fetch failed；法律检索开播前自检偏慢');

    pipeline.recheck();
    await pipeline.idle();
    expect(searchStatus(events).at(-1)).toBe('正常');
  });

  it('自检开始后某依赖的真实调用已成功过，晚到的提醒不挂；没成功过的依赖照旧挂', async () => {
    const { pipeline, events } = setupPipeline();
    const warn = pipeline.beginSelfCheck();

    // 自检还在跑，连麦者先问了：三个依赖的真实调用都成功
    pipeline.ingest({ id: '1', speaker: '连麦者', atMs: 0, text: '我被公司辞退了，能要赔偿吗？', final: true });
    await pipeline.idle();
    warn('大模型后端', '开播前自检偏慢');
    expect(searchStatus(events)).toEqual([]);

    // 自检开始之前成功的不算：新一次自检的提醒照旧挂
    pipeline.beginSelfCheck()('法律检索', '开播前自检偏慢');
    expect(searchStatus(events).at(-1)).toBe('warning：法律检索开播前自检偏慢');
  });

  it('响应慢于阈值：报「慢」的提醒；都正常：不报', async () => {
    const slow = await substitute([200, 200, 200]);
    const farui = await faruiGateway();
    const first = setupPipeline();
    await selfCheck(config(slow.url, farui.url), { fetch, warn: first.pipeline.beginSelfCheck(), log: quiet, slowMs: 100 });
    expect(searchStatus(first.events).at(-1)).toMatch(/^warning：大模型后端.*慢/);

    const fast = await substitute([]);
    const second = setupPipeline();
    await selfCheck(config(fast.url, farui.url), { fetch, warn: second.pipeline.beginSelfCheck(), log: quiet, slowMs: 1_000 });
    expect(searchStatus(second.events)).toEqual([]);
  });

  it('依赖全都连不上也照常返回，之后管线照常工作', async () => {
    const closed = await substitute([]);
    const deadUrl = closed.url;
    await new Promise((resolve) => servers.pop()?.close(resolve));
    const { pipeline, events } = setupPipeline();
    const lines: string[] = [];

    const results = await selfCheck(config(deadUrl, deadUrl), { fetch, warn: pipeline.beginSelfCheck(), log: (line) => lines.push(line) });

    expect(results.map((r) => r.dependency)).toEqual(['大模型后端', '法律检索', '政府网站搜索']);
    expect(searchStatus(events).at(-1)).toMatch(/^warning：.*大模型后端.*法律检索/);
    pipeline.ingest({ id: '1', speaker: '连麦者', atMs: 0, text: '我被公司辞退了，能要赔偿吗？', final: true });
    await pipeline.idle();
    expect(events.some((e) => e.type === 'summary')).toBe(true);
  });

  it('终端打印每个依赖每次的耗时和失败原因', async () => {
    const deepseek = await substitute(['ok', 'cut', 'ok']);
    const farui = await faruiGateway();
    const lines: string[] = [];

    await selfCheck(config(deepseek.url, farui.url), { fetch, warn: quiet, log: (line) => lines.push(line) });

    const text = lines.join('\n');
    expect(text).toMatch(/大模型后端.*\d+ 毫秒/);
    expect(text).toMatch(/大模型后端.*失败.*fetch failed/);
    expect(text).toMatch(/法律检索.*\d+ 毫秒/);
    expect(text).toContain('政府网站搜索');
  });

  it('每次自检都新建连接，量到建连接的时间', async () => {
    const deepseek = await substitute([]);
    const farui = await faruiGateway();

    await selfCheck(config(deepseek.url, farui.url), { fetch, warn: quiet, log: quiet });

    expect(deepseek.connections).toBe(3);
    expect(farui.connections).toBe(3);
  });

  it('法睿那一路不带 Key：请求里没有 Authorization，鉴权错误也算连得上', async () => {
    const deepseek = await substitute([]);
    const farui = await faruiGateway();
    const { pipeline, events } = setupPipeline();

    await selfCheck(config(deepseek.url, farui.url), { fetch, warn: pipeline.beginSelfCheck(), log: quiet });

    expect(farui.requests).toHaveLength(3);
    expect(farui.requests.every((r) => r.headers.authorization === undefined)).toBe(true);
    expect(searchStatus(events)).toEqual([]);
  });

  it('大模型后端发的是模型列表；政府网站搜索和它同一个地址，沿用它的结果、不另发，失败时一并提醒', async () => {
    const deepseek = await substitute(['cut']);
    const farui = await faruiGateway();
    const { pipeline, events } = setupPipeline();

    await selfCheck(config(deepseek.url, farui.url), { fetch, warn: pipeline.beginSelfCheck(), log: quiet });

    expect(deepseek.requests.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /models', 'GET /models', 'GET /models']);
    expect(deepseek.requests[0]?.headers.authorization).toBe('Bearer sk-test');
    expect(searchStatus(events).at(-1)).toMatch(/大模型后端.*政府网站搜索/);
  });
});
