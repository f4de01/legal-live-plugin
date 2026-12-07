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
    await withoutNewerApis(async () => {
      fakeShell(unreachable);
      globalThis.legalLiveLaunch = { script: '00:00 连麦者：律师你好，我被公司口头辞退了，干了三年，能要赔偿吗？\n', speed: 1000 };
      const transport = await loadTransport();
      const events: ScreenEvent[] = [];
      transport.connect({ onEvent: (event) => events.push(event), onKeys: () => {} });

      await until(() => events.some((e) => e.type === 'status' && e.stage === 'search' && e.level === 'error'));
      const status = events.find((e) => e.type === 'status' && e.stage === 'search');
      expect(status?.type === 'status' && status.level !== 'ok' && status.reason).toBe('大模型后端出错：未能找到使用指定主机名的服务器。');
    });
  });

  it('iPadOS 16 的 WebView 里没有 Safari 16.0 以后的接口：整段剧本照样出问题总结、法规原文、结论，文字记录写得出（回归保护）', async () => {
    await withoutNewerApis(async () => {
      const shell = fakeShell(realisticBackends);
      globalThis.legalLiveLaunch = { script: SCRIPT, speed: 1000 };
      const transport = await loadTransport();
      const events: ScreenEvent[] = [];
      transport.connect({ onEvent: (event) => events.push(event), onKeys: () => {} });

      await until(() => events.some((e) => e.type === 'conclusion' && e.done));
      expect(await transport.sendAction('next-caller')).toBe(true);
      await until(() => shell.messages.some((m) => m.kind === 'writeRecord'));
      expect(events.some((e) => e.type === 'summary')).toBe(true);
      expect(events.some((e) => e.type === 'statutes' && e.statutes.length > 0)).toBe(true);
      expect(events.filter((e) => e.type === 'status' && e.stage === 'search' && e.level === 'error')).toEqual([]);
      expect(shell.messages.filter((m) => m.kind === 'log' && m.level === 'error')).toEqual([]);
    });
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

describe('iPad App：两路录音在 Swift 里识别，转写片段交给核心（#85）', () => {
  /** 照 Swift 的做法：核心起来后收到 ready，再经 legalLive 喂转写片段、报识别指示。 */
  async function listening() {
    const shell = fakeShell(unreachable);
    globalThis.legalLiveLaunch = {};
    const transport = await loadTransport();
    const events: ScreenEvent[] = [];
    transport.connect({ onEvent: (event) => events.push(event), onKeys: () => {} });
    await until(() => shell.messages.some((m) => m.kind === 'ready'));
    const live = globalThis.legalLive;
    if (!live) throw new Error('外壳收到 ready 时核心还没放上');
    return { live, events };
  }

  it('临时片段上屏后就地换成定稿；假后端时检索指示报错、转写照出', async () => {
    const { live, events } = await listening();
    live.core.pipeline.ingest({ id: '连麦者-1', speaker: '连麦者', atMs: 900, text: '我被公司口头', final: false });
    live.core.pipeline.ingest({ id: '连麦者-1', speaker: '连麦者', atMs: 2100, text: '我被公司口头辞退了，能要赔偿吗？', final: true });

    await until(() => events.some((e) => e.type === 'status' && e.stage === 'search' && e.level === 'error'));
    const transcripts = events.flatMap((e) => (e.type === 'transcript' ? [e.segment] : []));
    expect(transcripts.map((s) => [s.id, s.final])).toEqual([['连麦者-1', false], ['连麦者-1', true]]);
  });

  it('识别出错时识别指示写明原因，恢复后变回正常', async () => {
    const { live, events } = await listening();
    live.recognition('安装包里没有语音识别模型');
    live.recognition(null);
    const statuses = events.filter((e) => e.type === 'status' && e.stage === 'recognition');
    expect(statuses.map((e) => (e.type === 'status' && e.level !== 'ok' ? e.reason : e.type === 'status' && e.level))).toEqual([
      '安装包里没有语音识别模型',
      'ok',
    ]);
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

/**
 * iPadOS 16 的 WebView 跟 Safari 16 一样，比 Node 少一批接口；打包的 target 只转换语法，不补接口。
 * 这里列的是 Safari 16.0 以后才有、Node 22 里有的（最低系统是 iPadOS 16.0），跑 fn 的时候拿掉，跑完放回。
 * 核心里新用了一个较新的浏览器接口，先查它从 Safari 哪一版有；16.0 以后的加进这张表。
 */
const ITERATOR_PROTOTYPE: object = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]()));
const NEWER_THAN_SAFARI_16: [owner: object, name: string, since: string][] = [
  [AbortSignal, 'any', '17.4'],
  [Promise, 'withResolvers', '17.4'],
  [Object, 'groupBy', '17.4'],
  [Map, 'groupBy', '17.4'],
  [Array, 'fromAsync', '16.4'],
  [String.prototype, 'isWellFormed', '16.4'],
  [String.prototype, 'toWellFormed', '16.4'],
  [ArrayBuffer.prototype, 'transfer', '17.4'],
  [URL, 'canParse', '17'],
  [URL, 'parse', '18'],
  [Promise, 'try', '18.2'],
  ...['union', 'intersection', 'difference', 'symmetricDifference', 'isSubsetOf', 'isSupersetOf', 'isDisjointFrom'].map(
    (name): [object, string, string] => [Set.prototype, name, '17'],
  ),
  // 迭代器的新方法挂在迭代器原型上，[].values().map(...) 这样用；Safari 18.4 才有
  ...['map', 'filter', 'take', 'drop', 'flatMap', 'reduce', 'toArray', 'forEach', 'some', 'every', 'find'].map(
    (name): [object, string, string] => [ITERATOR_PROTOTYPE, name, '18.4'],
  ),
];

async function withoutNewerApis(fn: () => Promise<void>): Promise<void> {
  const saved = NEWER_THAN_SAFARI_16.map(([owner, name]) => [owner, name, Object.getOwnPropertyDescriptor(owner, name)] as const);
  for (const [owner, name] of NEWER_THAN_SAFARI_16) Reflect.deleteProperty(owner, name);
  try {
    await fn();
  } finally {
    for (const [owner, name, descriptor] of saved) if (descriptor) Object.defineProperty(owner, name, descriptor);
  }
}

/** 等到条件成立，最多 5 秒。 */
async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('等了 5 秒条件还不成立');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
