/**
 * iPad App（#80）：核心包放进 WebView，外壳经 WebKit 消息通道当宿主（ADR-0003）。
 * 这里用一个假外壳代替 Swift：收网页发来的消息，照约定回话；看副屏收到什么事件、外壳收到什么请求。
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ScreenEvent } from '../src/pipeline/types.ts';
import { isRecord, parseJsonObject } from '../src/json.ts';
import { buildIpadCore } from '../tools/build-ipad.ts';

type Transport = typeof import('../src/screen/transport.js');

let bundleDir = '';

beforeAll(async () => {
  bundleDir = mkdtempSync(join(tmpdir(), 'legal-live-ipad-app-'));
  await buildIpadCore(bundleDir);
}, 30_000);

afterEach(() => {
  delete globalThis.legalLiveHost;
  delete globalThis.legalLive;
  delete globalThis.legalLiveLaunch;
  Reflect.deleteProperty(globalThis, 'webkit');
  Reflect.deleteProperty(globalThis, 'legalLiveBridge');
});

/** 每个用例一份新的副屏通道：核心包的模块按地址缓存，带上查询串才是新的一份。 */
let loads = 0;
async function loadTransport(): Promise<Transport> {
  loads += 1;
  return import(`${pathToFileURL(join(bundleDir, 'screen/transport.js')).href}?${loads}`);
}

type Message = Record<string, unknown>;

/** 假外壳：记下网页发来的每条消息，answer 决定怎么回。回话照 Swift 的做法，经 legalLiveBridge.receive 送回网页。 */
function fakeShell(answer: (message: Message, reply: (value: Message) => void) => void) {
  const messages: Message[] = [];
  const reply = (value: Message) => {
    const bridge: unknown = Reflect.get(globalThis, 'legalLiveBridge');
    const receive: unknown = isRecord(bridge) ? bridge.receive : undefined;
    if (typeof receive !== 'function') throw new Error('网页没有放 legalLiveBridge.receive');
    // Swift 的 evaluateJavaScript 是异步送到的，不在 postMessage 里面同步回
    setTimeout(() => receive(value), 0);
  };
  Reflect.set(globalThis, 'webkit', {
    messageHandlers: {
      legalLive: {
        postMessage(message: unknown) {
          if (!isRecord(message)) throw new Error('网页发来的消息不是对象');
          messages.push(message);
          answer(message, reply);
        },
      },
    },
  });
  return { messages };
}

/** 照 Swift 用 URLSession 连不存在的地址时的样子回：请求没发出去。 */
function unreachable(message: Message, reply: (value: Message) => void) {
  if (message.kind === 'fetch') reply({ id: message.id, type: 'error', message: '未能找到使用指定主机名的服务器。' });
}

describe('iPad App：外壳经 WebKit 消息当宿主', () => {
  it('回放剧本：转写上屏；假后端连不上时检索指示写明大模型后端出错和原因', async () => {
    const shell = fakeShell(unreachable);
    globalThis.legalLiveLaunch = { script: '00:00 连麦者：律师你好，我被公司口头辞退了，干了三年，能要赔偿吗？\n', speed: 1000 };
    const transport = await loadTransport();
    const events: ScreenEvent[] = [];
    transport.connect({ onEvent: (event) => events.push(event), onKeys: () => {} });

    await until(() => events.some((e) => e.type === 'status' && e.stage === 'search' && e.level === 'error'));
    expect(events.some((e) => e.type === 'transcript' && e.segment.text.includes('口头辞退'))).toBe(true);
    const status = events.find((e) => e.type === 'status' && e.stage === 'search');
    expect(status?.type === 'status' && status.level !== 'ok' && status.reason).toBe('大模型后端出错：未能找到使用指定主机名的服务器。');
    expect(shell.messages.some((m) => m.kind === 'fetch')).toBe(true);
  });

  it('iPadOS 16 的 WebView 没有 AbortSignal.any（Safari 17.4 才有）：照样回放，检索指示报的是连不上后端', async () => {
    const any = Reflect.get(AbortSignal, 'any');
    Reflect.deleteProperty(AbortSignal, 'any');
    try {
      fakeShell(unreachable);
      globalThis.legalLiveLaunch = { script: '00:00 连麦者：律师你好，我被公司口头辞退了，干了三年，能要赔偿吗？\n', speed: 1000 };
      const transport = await loadTransport();
      const events: ScreenEvent[] = [];
      transport.connect({ onEvent: (event) => events.push(event), onKeys: () => {} });

      await until(() => events.some((e) => e.type === 'status' && e.stage === 'search' && e.level === 'error'));
      const status = events.find((e) => e.type === 'status' && e.stage === 'search');
      expect(status?.type === 'status' && status.level !== 'ok' && status.reason).toBe('大模型后端出错：未能找到使用指定主机名的服务器。');
    } finally {
      Reflect.set(AbortSignal, 'any', any);
    }
  });

  it('外壳没回应头就说完了：请求当即失败，检索指示写明原因，不干等到超时', async () => {
    fakeShell((message, reply) => {
      if (message.kind === 'fetch') reply({ id: message.id, type: 'end' });
    });
    globalThis.legalLiveLaunch = { script: '00:00 连麦者：律师你好，我被公司口头辞退了，干了三年，能要赔偿吗？\n', speed: 1000 };
    const transport = await loadTransport();
    const events: ScreenEvent[] = [];
    transport.connect({ onEvent: (event) => events.push(event), onKeys: () => {} });

    await until(() => events.some((e) => e.type === 'status' && e.stage === 'search' && e.level === 'error'));
    const status = events.find((e) => e.type === 'status' && e.stage === 'search');
    expect(status?.type === 'status' && status.level !== 'ok' && status.reason).toBe('大模型后端出错：外壳回话的顺序不对：没回应头就说完了');
  });

  it('外壳分段送回的返回体逐段到核心，结论边写边出；切到下一位时文字记录经外壳写出', async () => {
    const shell = fakeShell(realisticBackends);
    globalThis.legalLiveLaunch = { script: SCRIPT, speed: 1000 };
    const transport = await loadTransport();
    const events: ScreenEvent[] = [];
    transport.connect({ onEvent: (event) => events.push(event), onKeys: () => {} });

    await until(() => events.some((e) => e.type === 'conclusion' && e.done));
    const conclusions = events.filter((e) => e.type === 'conclusion');
    expect(conclusions.filter((e) => !e.done).length).toBeGreaterThan(1);
    expect(conclusions.at(-1)?.text).toBe(CONCLUSION);
    expect(events.findLast((e) => e.type === 'statutes')).toBeDefined();

    expect(await transport.sendAction('next-caller')).toBe(true);
    await until(() => shell.messages.some((m) => m.kind === 'writeRecord'));
    const record = shell.messages.find((m) => m.kind === 'writeRecord');
    expect(record?.text).toEqual(expect.stringContaining('口头辞退'));
  });
});

describe('iPad App：签名快到期时副屏报提醒', () => {
  const HOUR = 60 * 60 * 1000;

  async function installEvents(installExpiresAt: number): Promise<ScreenEvent[]> {
    fakeShell(unreachable);
    globalThis.legalLiveLaunch = { installExpiresAt };
    const transport = await loadTransport();
    const events: ScreenEvent[] = [];
    transport.connect({ onEvent: (event) => events.push(event), onKeys: () => {} });
    await until(() => globalThis.legalLive !== undefined);
    return events.filter((e) => e.type === 'status' && e.stage === 'install');
  }

  it('剩 2 天以内：「安装」标签报提醒，写明还剩多久、要续签', async () => {
    const [event] = await installEvents(Date.now() + 30 * HOUR);
    expect(event?.type === 'status' && event.level).toBe('warning');
    expect(event?.type === 'status' && event.level === 'warning' && event.reason).toBe('签名还剩 1 天 6 小时，请工程师用 AltStore 续签');
  });

  it('已经过期：提醒写明已过期', async () => {
    const [event] = await installEvents(Date.now() - HOUR);
    expect(event?.type === 'status' && event.level === 'warning' && event.reason).toBe('签名已过期，请工程师用 AltStore 续签');
  });

  it('还剩 2 天以上：不报提醒', async () => {
    const events = await installEvents(Date.now() + 49 * HOUR);
    expect(events.filter((e) => e.type === 'status' && e.level !== 'ok')).toEqual([]);
  });
});

const SCRIPT = readFileSync(new URL('../scenarios/劳动-口头辞退.txt', import.meta.url), 'utf8');
const fixture = (name: string) => parseJsonObject(readFileSync(new URL(`../tools/fixtures/${name}`, import.meta.url), 'utf8'), name);
const SUMMARY = JSON.stringify({
  gist: '连麦者被公司口头辞退，想知道能不能要赔偿',
  facts: ['干了三年'],
  caseType: '劳动争议',
  searchTerms: ['口头辞退', '赔偿'],
  followUps: [{ question: '您在哪个城市？', priority: 1 }],
});
const CONCLUSION = '能要赔偿。依照《中华人民共和国劳动合同法》第八十七条，违法解除要付赔偿金。';

/**
 * 照 Swift 代发真实请求时的样子回：先回应头，返回体分几段送，最后说完了。法规检索和政府网站搜索回真实录制，
 * 大模型按请求要不要 JSON 回问题总结或结论，都是 SSE。文字记录回写到了哪。
 */
function realisticBackends(message: Message, reply: (value: Message) => void) {
  const { id } = message;
  if (message.kind === 'writeRecord') {
    reply({ id, type: 'done', value: `记录/${String(message.folder)}/${String(message.file)}` });
    return;
  }
  if (message.kind !== 'fetch') return;
  const send = (contentType: string, chunks: string[]) => {
    reply({ id, type: 'head', status: 200, headers: { 'content-type': contentType } });
    for (const chunk of chunks) reply({ id, type: 'chunk', base64: Buffer.from(chunk).toString('base64') });
    reply({ id, type: 'end' });
  };
  const url = String(message.url);
  if (url.endsWith('/open/v1/law/search')) send('application/json', [JSON.stringify(fixture('farui-law-search.json').response)]);
  else if (url.endsWith('/v1/tools/search')) send('application/json', [JSON.stringify(fixture('deepseek-search.json').response)]);
  else if (url.endsWith('/chat/completions')) {
    const body = parseJsonObject(String(message.body), '核心发给大模型的请求');
    send('text/event-stream', sse(body.response_format === undefined ? CONCLUSION : SUMMARY));
  } else reply({ id, type: 'error', message: `假外壳不认识的地址：${url}` });
}

/** 一段 SSE：把回答切成几块，每块一行 data。 */
function sse(answer: string): string[] {
  const lines: string[] = [];
  for (let i = 0; i < answer.length; i += 10) {
    lines.push(`data: ${JSON.stringify({ choices: [{ delta: { content: answer.slice(i, i + 10) } }] })}\n\n`);
  }
  return [...lines, 'data: [DONE]\n\n'];
}

/** 等到条件成立，最多 5 秒。 */
async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('等了 5 秒条件还不成立');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
