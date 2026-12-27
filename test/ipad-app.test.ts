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
import { startStandIn, type StandIn } from '../tools/stand-in.ts';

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

/** 设置页里填的配置（Swift 从钥匙串和设置拼出来）；地址是假的，由各用例的 answer 回话。 */
const SETTINGS_CONFIG = {
  llm: { backend: 'deepseek', model: 'deepseek-flash' },
  lawSearch: { backend: 'farui' },
  govSearch: { backend: 'deepseek', domains: ['gov.cn'] },
  backends: {
    deepseek: { apiKey: 'sk-settings-deepseek-key', baseUrl: 'https://deepseek.settings' },
    farui: { apiKey: 'settings-farui-key', endpoint: 'https://farui.settings' },
  },
};

/**
 * 假外壳：记下网页发来的每条消息，answer 决定怎么回。回话照 Swift 的做法，经 legalLiveBridge.receive 送回网页。
 * 网页要配置时回 config（answer 先处理了就不回）。
 */
function fakeShell(answer: (message: Message, reply: (value: Message) => void) => void, config: unknown = SETTINGS_CONFIG) {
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
          if (message.kind === 'readConfig') reply({ id: message.id, type: 'config', value: config });
          else answer(message, reply);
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

describe('iPad App：连接没建起来时自动重试一次（#92）', () => {
  /** 头一个代发请求照 URLSession 连不上时的样子报错（带 domain、code），之后照常回话。 */
  function failFirstFetch(domain: string, code: number, description: string) {
    let failed = false;
    return fakeShell((message, reply) => {
      if (message.kind === 'fetch' && !failed) {
        failed = true;
        reply({ id: message.id, type: 'error', message: description, domain, code });
      } else realisticBackends(message, reply);
    });
  }

  async function replay() {
    globalThis.legalLiveLaunch = { script: SCRIPT, speed: 1000 };
    const transport = await loadTransport();
    const events: ScreenEvent[] = [];
    transport.connect({ onEvent: (event) => events.push(event), onKeys: () => {} });
    return events;
  }

  it('第一次报清单里的连接错误、第二次正常：检索指示不变红，App 日志里有「已重试一次，重试成功」那一行', async () => {
    const shell = failFirstFetch('NSURLErrorDomain', -1003, '未能找到使用指定主机名的服务器。');
    const events = await replay();

    await until(() => events.some((e) => e.type === 'conclusion' && e.done));
    expect(events.filter((e) => e.type === 'status' && e.level === 'error')).toEqual([]);
    const fetches = shell.messages.filter((m) => m.kind === 'fetch');
    expect(fetches[1]?.url).toBe(fetches[0]?.url);
    expect(fetches[1]?.body).toBe(fetches[0]?.body);
    expect(shell.messages).toContainEqual({
      kind: 'log',
      level: 'info',
      line: expect.stringMatching(/^大模型后端连不上（未能找到使用指定主机名的服务器。），已重试一次，重试成功$/),
    });
  });

  it('报清单外的错误（超时 -1001）：不重试，检索指示照旧变红（回归保护）', async () => {
    const shell = failFirstFetch('NSURLErrorDomain', -1001, '请求超时。');
    const events = await replay();

    await until(() => events.some((e) => e.type === 'status' && e.stage === 'search' && e.level === 'error'));
    const status = events.find((e) => e.type === 'status' && e.stage === 'search' && e.level === 'error');
    expect(status?.type === 'status' && status.level !== 'ok' && status.reason).toBe('大模型后端出错：请求超时。');
    const first = shell.messages.find((m) => m.kind === 'fetch');
    expect(shell.messages.filter((m) => m.kind === 'fetch' && m.url === first?.url && m.body === first?.body)).toHaveLength(1);
  });
});

describe('iPad App：关副屏、退到后台时外壳请核心收尾（#94）', () => {
  /**
   * 照 Swift 写文字记录的样子回，只是晚一点回「写完了」：收尾的回话必须等到它之后。
   * 写完时往消息表里记一行 { kind: '写完了' }，好看先后。
   */
  function slowRecords(shell: () => { messages: Message[] }) {
    return (message: Message, reply: (value: Message) => void) => {
      if (message.kind === 'writeRecord') {
        setTimeout(() => {
          shell().messages.push({ kind: '写完了' });
          reply({ id: message.id, type: 'done', value: `records/${String(message.folder)}/${String(message.file)}` });
        }, 50);
      } else unreachable(message, reply);
    };
  }

  /** 照 Swift 的做法请网页收尾：调 legalLiveBridge.end，网页收尾完了发 { kind: 'ended', id }。 */
  function askToEnd(id: number, keepGoing: boolean) {
    const bridge: unknown = Reflect.get(globalThis, 'legalLiveBridge');
    const end: unknown = isRecord(bridge) ? bridge.end : undefined;
    if (typeof end !== 'function') throw new Error('网页没有放 legalLiveBridge.end');
    end(id, keepGoing);
  }

  async function replayHalfway() {
    let shell: { messages: Message[] } = { messages: [] };
    shell = fakeShell(slowRecords(() => shell));
    // 第二个转写片段一小时以后才到：收尾时剧本只喂了一半
    globalThis.legalLiveLaunch = { script: '00:00 连麦者：律师你好，我被公司口头辞退了，能要赔偿吗？\n59:00 连麦者：我在上海。\n', speed: 1 };
    const transport = await loadTransport();
    const events: ScreenEvent[] = [];
    transport.connect({ onEvent: (event) => events.push(event), onKeys: () => {} });
    await until(() => events.some((e) => e.type === 'transcript' && e.segment.text.includes('口头辞退')));
    return { shell, events };
  }

  it('关副屏：剧本喂到一半时收尾，这一位的文字记录经外壳写出，收尾的回话在记录写完之后才到', async () => {
    const { shell } = await replayHalfway();
    askToEnd(7, false);

    await until(() => shell.messages.some((m) => m.kind === 'ended'));
    const kinds = shell.messages.map((m) => m.kind);
    expect(shell.messages.find((m) => m.kind === 'writeRecord')?.text).toEqual(expect.stringContaining('口头辞退'));
    expect(kinds.indexOf('ended')).toBeGreaterThan(kinds.indexOf('写完了'));
    expect(shell.messages.find((m) => m.kind === 'ended')?.id).toBe(7);
  });

  it('这一位一句话都没说时收尾：外壳不收到文字记录，收尾照样回话', async () => {
    let shell: { messages: Message[] } = { messages: [] };
    shell = fakeShell(slowRecords(() => shell));
    globalThis.legalLiveLaunch = {};
    const transport = await loadTransport();
    transport.connect({ onEvent: () => {}, onKeys: () => {} });
    await until(() => shell.messages.some((m) => m.kind === 'ready'));
    askToEnd(3, false);

    await until(() => shell.messages.some((m) => m.kind === 'ended'));
    expect(shell.messages.find((m) => m.kind === 'ended')?.id).toBe(3);
    expect(shell.messages.some((m) => m.kind === 'writeRecord')).toBe(false);
  });

  it('退到后台：收尾写出这一位，副屏清空；回来后下一句转写算新的一位，下次收尾另写一份', async () => {
    const { shell, events } = await replayHalfway();
    const before = globalThis.legalLive?.core;
    askToEnd(5, true);

    await until(() => shell.messages.some((m) => m.kind === 'ended'));
    expect(shell.messages.filter((m) => m.kind === 'writeRecord')).toHaveLength(1);
    await until(() => globalThis.legalLive !== undefined && globalThis.legalLive.core !== before);
    expect(events.at(-1)?.type).toBe('next-caller');

    globalThis.legalLive?.core.pipeline.ingest({ id: 'x-1', speaker: '连麦者', atMs: 0, text: '我想问工伤怎么认定。', final: true });
    await until(() => events.some((e) => e.type === 'transcript' && e.segment.text.includes('工伤')));
    askToEnd(6, false);

    await until(() => shell.messages.some((m) => m.kind === 'ended' && m.id === 6));
    const records = shell.messages.filter((m) => m.kind === 'writeRecord');
    expect(records).toHaveLength(2);
    expect(records[1]?.text).toEqual(expect.stringContaining('工伤'));
    expect(records[1]?.text).not.toEqual(expect.stringContaining('口头辞退'));
  });

  it('退到后台收尾、新的一场还没起来时外壳喂进的转写片段不丢，进新的一场', async () => {
    const { shell, events } = await replayHalfway();
    askToEnd(5, true);
    // 照 Swift 的做法经 legalLive 喂：这时旧的一场正在收尾，新的一场还没起来
    globalThis.legalLive?.ingest({ id: 'x-1', speaker: '连麦者', atMs: 0, text: '我想问工伤怎么认定。', final: true });

    await until(() => events.some((e) => e.type === 'transcript' && e.segment.text.includes('工伤')));
    askToEnd(6, false);
    await until(() => shell.messages.some((m) => m.kind === 'ended' && m.id === 6));
    const records = shell.messages.filter((m) => m.kind === 'writeRecord');
    expect(records.map((r) => String(r.text).includes('工伤'))).toEqual([false, true]);
  });
});

describe('iPad App：两路录音在 Swift 里识别，转写片段交给核心（#85）', () => {
  /** 照 Swift 的做法：核心起来后收到 ready，再经 legalLive 喂转写片段、报识别指示。用假后端。 */
  async function listening() {
    const shell = fakeShell(unreachable);
    globalThis.legalLiveLaunch = { fakeBackend: true };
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

  it('开播时外壳报采集指示：提醒、出错带原因上副屏，没变的不重发（#88）', async () => {
    const { live, events } = await listening();
    live.capture({ level: 'error', reason: '没找到采集工具' });
    live.capture({ level: 'error', reason: '没找到采集工具' });
    live.capture({ level: 'warning', reason: '连麦者一路：连续 60 秒没声音' });
    live.capture({ level: 'ok' });
    const statuses = events.flatMap((e) => (e.type === 'status' && e.stage === 'capture' ? [e.level === 'ok' ? 'ok' : `${e.level}：${e.reason}`] : []));
    expect(statuses).toEqual(['error：没找到采集工具', 'warning：连麦者一路：连续 60 秒没声音', 'ok']);
  });
});

describe('iPad App：配置从设置页来（#81）', () => {
  it('请求发到设置里填的地址、带设置里的密钥；网页交给外壳记的日志里没有密钥', async () => {
    const shell = fakeShell(realisticBackends);
    globalThis.legalLiveLaunch = { script: SCRIPT, speed: 1000 };
    const transport = await loadTransport();
    const events: ScreenEvent[] = [];
    transport.connect({ onEvent: (event) => events.push(event), onKeys: () => {} });

    await until(() => events.some((e) => e.type === 'conclusion' && e.done));
    const fetches = shell.messages.filter((m) => m.kind === 'fetch');
    expect(new Set(fetches.map((m) => new URL(String(m.url)).origin))).toEqual(new Set(['https://deepseek.settings', 'https://farui.settings']));
    const headers = fetches.map((m) => JSON.stringify(m.headers));
    expect(headers.some((h) => h.includes('sk-settings-deepseek-key'))).toBe(true);
    expect(headers.some((h) => h.includes('settings-farui-key'))).toBe(true);
    const logs = shell.messages.filter((m) => m.kind === 'log').map((m) => String(m.line));
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.filter((line) => line.includes('sk-settings-deepseek-key') || line.includes('settings-farui-key'))).toEqual([]);
  });

  it('设置里没填密钥：核心不起来，日志写明「设置：」缺哪一项', async () => {
    const shell = fakeShell(realisticBackends, { ...SETTINGS_CONFIG, backends: {} });
    globalThis.legalLiveLaunch = {};
    const transport = await loadTransport();
    transport.connect({ onEvent: () => {}, onKeys: () => {} });

    await until(() => shell.messages.some((m) => m.kind === 'log' && m.level === 'error'));
    const error = shell.messages.find((m) => m.kind === 'log' && m.level === 'error');
    expect(String(error?.line)).toMatch(/设置：缺少 backends\.deepseek\.apiKey/);
  });

  it('启动参数要假后端：不问外壳要配置，请求指向连不上的假地址，不花钱（回归保护：#80 的假后端回放照旧）', async () => {
    const shell = fakeShell(unreachable);
    globalThis.legalLiveLaunch = { script: '00:00 连麦者：律师你好，我被公司口头辞退了，干了三年，能要赔偿吗？\n', speed: 1000, fakeBackend: true };
    const transport = await loadTransport();
    const events: ScreenEvent[] = [];
    transport.connect({ onEvent: (event) => events.push(event), onKeys: () => {} });

    await until(() => events.some((e) => e.type === 'status' && e.stage === 'search' && e.level === 'error'));
    expect(shell.messages.filter((m) => m.kind === 'readConfig')).toEqual([]);
    const fetches = shell.messages.filter((m) => m.kind === 'fetch');
    expect(fetches.every((m) => String(m.url).startsWith('https://fake-backend.invalid/'))).toBe(true);
  });
});

describe('iPad App：本机替身服务器回放（#81，不花钱）', () => {
  let standIn: StandIn | undefined;
  let shell: ReturnType<typeof proxyingShell> | undefined;
  afterEach(async () => {
    // 先掐断还在代发的请求：用例结束后网页的桥已经撤了，回话没处送
    shell?.stop();
    await standIn?.close();
    standIn = undefined;
  });

  async function replayAgainstStandIn() {
    standIn = await startStandIn({ host: '127.0.0.1', port: 0, chunkDelayMs: 5 });
    const config = {
      ...SETTINGS_CONFIG,
      backends: { deepseek: { apiKey: 'stand-in', baseUrl: standIn.url }, farui: { apiKey: 'stand-in', endpoint: standIn.url } },
    };
    shell = proxyingShell(config);
    globalThis.legalLiveLaunch = { script: SCRIPT, speed: 1000 };
    const transport = await loadTransport();
    const events: ScreenEvent[] = [];
    transport.connect({ onEvent: (event) => events.push(event), onKeys: () => {} });
    await until(() => events.some((e) => e.type === 'conclusion' && e.done));
    return { shell, transport, events, standIn };
  }

  it('外壳照 Swift 的做法代发到替身服务器：问题总结、法规原文、结论依次上屏，结论边写边出', async () => {
    const { events } = await replayAgainstStandIn();
    const first = (type: ScreenEvent['type']) => events.findIndex((e) => e.type === type);
    expect(first('summary')).toBeGreaterThanOrEqual(0);
    expect(first('statutes')).toBeGreaterThan(first('summary'));
    expect(first('conclusion')).toBeGreaterThan(first('statutes'));
    const conclusions = events.filter((e) => e.type === 'conclusion');
    expect(conclusions.filter((e) => !e.done).length).toBeGreaterThan(1);
    const statutes = events.findLast((e) => e.type === 'statutes');
    expect(statutes?.type === 'statutes' && statutes.statutes.length).toBeGreaterThan(0);
    expect(events.filter((e) => e.type === 'status' && e.level === 'error')).toEqual([]);
  });

  it('「重新查」只重新检索、重写结论，不重做问题总结；「切到下一位」清空副屏并经外壳写出上一位的文字记录', async () => {
    const { shell, transport, events, standIn: server } = await replayAgainstStandIn();
    await globalThis.legalLive?.core.pipeline.idle();
    const summaries = () => server.requests.filter((r) => r.path.endsWith('/chat/completions') && r.body.response_format !== undefined).length;
    const lawSearches = () => server.requests.filter((r) => r.path === '/open/v1/law/search').length;
    const [summariesBefore, lawBefore, doneBefore] = [summaries(), lawSearches(), events.filter((e) => e.type === 'conclusion' && e.done).length];

    expect(await transport.sendAction('recheck')).toBe(true);
    await until(() => events.filter((e) => e.type === 'conclusion' && e.done).length > doneBefore);
    expect(lawSearches()).toBeGreaterThan(lawBefore);
    expect(summaries()).toBe(summariesBefore);

    expect(await transport.sendAction('next-caller')).toBe(true);
    await until(() => shell.messages.some((m) => m.kind === 'writeRecord'));
    expect(events.at(-1)?.type).toBe('next-caller');
    const record = shell.messages.find((m) => m.kind === 'writeRecord');
    expect(record?.file).toEqual(expect.stringMatching(/^第1位 .*\.md$/));
    expect(record?.text).toEqual(expect.stringContaining('口头辞退'));
  });
});

/**
 * 照 Swift 外壳（ios/App/ShellBridge.swift）的做法代发：真的发 HTTP 请求，回应头先回，返回体收到一段转一段，
 * 网页说不要了就掐断。文字记录回写到了哪。
 */
function proxyingShell(config: unknown) {
  const requests = new Map<unknown, AbortController>();
  let stopped = false;
  const shell = fakeShell((message, replyNow) => {
    const reply = (value: Message) => void (stopped || replyNow(value));
    const { id } = message;
    if (message.kind === 'writeRecord') reply({ id, type: 'done', value: `records/${String(message.folder)}/${String(message.file)}` });
    else if (message.kind === 'abort') requests.get(id)?.abort();
    else if (message.kind === 'fetch') {
      const controller = new AbortController();
      requests.set(id, controller);
      const headers = isRecord(message.headers) ? Object.fromEntries(Object.entries(message.headers).map(([k, v]) => [k, String(v)])) : {};
      void (async () => {
        try {
          const body = typeof message.body === 'string' ? message.body : null;
          const response = await fetch(String(message.url), { method: String(message.method), headers, body, signal: controller.signal });
          reply({ id, type: 'head', status: response.status, headers: Object.fromEntries(response.headers) });
          const reader = response.body?.getReader();
          for (let read = await reader?.read(); read && !read.done; read = await reader?.read()) {
            reply({ id, type: 'chunk', base64: Buffer.from(read.value).toString('base64') });
          }
          reply({ id, type: 'end' });
        } catch (error) {
          if (!controller.signal.aborted) reply({ id, type: 'error', message: error instanceof Error ? error.message : String(error) });
        }
      })();
    }
  }, config);
  return {
    ...shell,
    stop() {
      stopped = true;
      for (const controller of requests.values()) controller.abort();
    },
  };
}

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
const NEWER_THAN_SAFARI_16: [owner: object, name: PropertyKey, since: string][] = [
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
  // for await (const bytes of response.body)：Safari 的 ReadableStream 不能这样遍历（#97，iPad 上报 undefined is not a function）
  [ReadableStream.prototype, Symbol.asyncIterator, '27'],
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
