/**
 * 核心包里的副屏通道，替换电脑上的 src/screen/transport.js（npm run build:ipad 打成 screen/transport.js）。
 * iPad 上副屏网页和核心在同一个 WebView 里：核心发的事件直接交给副屏，律师的动作直接交给核心管线，不经本机服务。
 *
 * 和外壳的约定：
 * - 宿主：页面里有 WebKit 消息通道 legalLive 时，经它请 Swift 外壳代办（src/ipad/bridge.ts）；
 *   没有时用加载副屏网页之前放在 globalThis.legalLiveHost 的宿主（测试、浏览器里预览）。
 * - 启动参数：外壳在页面脚本之前放 globalThis.legalLiveLaunch，写明要回放的剧本和签名到期时间。
 * - 核心起来以后放在 globalThis.legalLive，并发 { kind: 'ready' } 告诉外壳。录音识别（#85）和开播（#88）时外壳经它
 *   把转写片段喂进核心（legalLive.ingest），识别出错、恢复时报识别指示（legalLive.recognition），开播时另报采集指示（legalLive.capture）。
 * 快捷键绑定不发：iPad 上点副屏的大按钮，按钮上的键名照网页里写的默认值。
 */
import { errorOrOk, parseScript, startCore, type Core, type Host } from '../core.ts';
import { isRecord } from '../json.ts';
import type { Indicator, ScreenEvent, TranscriptSegment } from '../pipeline/types.ts';
import type * as Desktop from '../screen/transport.js';
import { createBridge, type Bridge, type ShellMessage } from './bridge.ts';
import { FAKE_BACKEND_CONFIG } from './fake-backend.ts';
import { installIndicator } from './install.ts';

export interface Launch {
  /** 要回放的文字剧本（剧本文件的全文）；不给就不回放。 */
  script?: string;
  /** 回放倍速，默认 1。 */
  speed?: number;
  /** 签名到期的时刻（毫秒时间戳）；外壳读不到时不给。 */
  installExpiresAt?: number;
  /** 用假后端（src/ipad/fake-backend.ts），不花钱；不给时用设置页里的配置，经外壳读（#81）。 */
  fakeBackend?: boolean;
}

declare global {
  /** 外壳放的宿主。 */
  var legalLiveHost: Host | undefined;
  /** 外壳放的启动参数。 */
  var legalLiveLaunch: Launch | undefined;
  /** 核心起来以后由这里放上。 */
  var legalLive: Live | undefined;
}

export interface Live {
  core: Core;
  parseScript: typeof parseScript;
  /** 识别指示：null 是正常，否则是出错原因（模型缺失、加载失败、定稿模型出错）。只在变了时发给副屏。 */
  recognition(problem: string | null): void;
  /** 采集指示（#88）：开播时外壳把两路的状态、采集工具接没接上合成一个报来（ios/Listen/CaptureMonitor.swift）。只在变了时发给副屏。 */
  capture(indicator: Indicator): void;
  /**
   * 喂一个转写片段，交给当时的核心（外壳喂识别结果用它）。退到后台收尾时，旧的一场一开始收尾就不再收片段，
   * 片段等新的一场起来后按先后进去，不丢（#94）。
   */
  ingest(segment: TranscriptSegment): void;
}

let started: Promise<Core> | undefined;

export const connect: typeof Desktop.connect = ({ onEvent }) => {
  const launch = globalThis.legalLiveLaunch ?? {};
  const bridge = shellBridge(launch.fakeBackend ? FAKE_BACKEND_CONFIG : undefined);
  const host = bridge?.host ?? globalThis.legalLiveHost;
  if (!host) throw new Error('外壳没有放宿主：加载副屏网页之前要设好 globalThis.legalLiveHost');
  const log = (line: string) => (bridge ? bridge.log('info', line) : console.log(line));
  const logError = (line: string) => (bridge ? bridge.log('error', line) : console.error(line));

  const emit = (event: ScreenEvent) => onEvent(event);
  showInstall(launch.installExpiresAt, emit);
  const showRecognition = shellIndicator(emit, 'recognition');
  const recognition = (problem: string | null) => showRecognition(errorOrOk(problem));
  const capture = shellIndicator(emit, 'capture');
  /** 交给当时的核心：started 在收尾一开始就换成新的一场，之后的片段等它起来。 */
  const ingest = (segment: TranscriptSegment) => void started?.then((core) => core.pipeline.ingest(segment), () => {});
  /** 起一个核心（新的一场）：起来后放上 globalThis.legalLive，告诉外壳 ready。 */
  const boot = () => {
    const core = startCore(host, {
      emit,
      log,
      logError,
      onError: (error) => logError(`出错，副屏保持不动：${error instanceof Error ? error.message : String(error)}`),
    });
    void core.then(
      (ready) => {
        globalThis.legalLive = { core: ready, parseScript, recognition, capture, ingest };
        bridge?.ready();
      },
      (error: unknown) => logError(`核心没起来：${error instanceof Error ? error.message : String(error)}`),
    );
    return core;
  };
  started = boot();
  if (launch.script !== undefined) {
    const script = launch.script;
    void started.then(() => replay(ingest, () => started, script, launch.speed ?? 1, log, logError), () => {});
  }
  // 外壳请收尾（#94）：关副屏时收完就停；退到后台时收完清空副屏、起新的一场，和电脑版重启后一样
  bridge?.onEnd((id, keepGoing) => {
    const ending = started;
    const done = endCore(ending);
    if (keepGoing) {
      started = done.then(() => {
        emit({ type: 'next-caller', at: Date.now() });
        return boot();
      });
    }
    void done.then(() => bridge.ended(id));
  });
};

/** 每个核心只收尾一次：外壳关副屏时可能已经为退到后台收过尾。 */
const endings = new WeakMap<Core, Promise<void>>();

/** 核心收尾：归档当前这一位，等文字记录经宿主写完。核心没起来的，没有可收的。 */
async function endCore(core: Promise<Core> | undefined): Promise<void> {
  const ending = await core?.catch(() => undefined);
  if (!ending) return;
  let done = endings.get(ending);
  if (!done) {
    done = ending.end();
    endings.set(ending, done);
  }
  await done;
}

export const sendAction: typeof Desktop.sendAction = async (action) => {
  const core = await started;
  if (!core) return false;
  if (action === 'next-caller') core.pipeline.nextCaller();
  else if (action === 'recheck') core.pipeline.recheck();
  else return false;
  return true;
};

/**
 * 页面里有外壳的消息通道就建桥，外壳的回话从 globalThis.legalLiveBridge.receive 进来。
 * config 给了（假后端）就用它；不给时问外壳要设置页里的配置。
 */
function shellBridge(config: unknown): Bridge | undefined {
  const webkit: unknown = Reflect.get(globalThis, 'webkit');
  const handlers = isRecord(webkit) ? webkit.messageHandlers : undefined;
  const channel = isRecord(handlers) ? handlers.legalLive : undefined;
  const postMessage = isRecord(channel) ? channel.postMessage : undefined;
  if (!isRecord(channel) || typeof postMessage !== 'function') return undefined;
  const bridge = createBridge((message: ShellMessage) => void postMessage.call(channel, message), config);
  Reflect.set(globalThis, 'legalLiveBridge', { receive: bridge.receive, end: bridge.end });
  return bridge;
}

/**
 * 按剧本里的时间把转写片段喂进核心管线，和电脑上的 npm run replay 一样。
 * 经 ingest 喂给当时的核心：退到后台收尾后起了新的一场，后面的片段进新的一场。core() 是当时的核心，回放完等它做完。
 */
async function replay(
  ingest: (segment: TranscriptSegment) => void,
  core: () => Promise<Core> | undefined,
  script: string,
  speed: number,
  log: (line: string) => void,
  logError: (line: string) => void,
) {
  let segments;
  try {
    segments = parseScript(script);
  } catch (error) {
    logError(`剧本读不了：${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  log(`开始回放剧本：${segments.length} 段`);
  const start = Date.now();
  for (const segment of segments) {
    const due = start + segment.atMs / speed;
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, due - Date.now())));
    ingest(segment);
  }
  await (await core()?.catch(() => undefined))?.pipeline.idle();
  log('剧本回放完毕');
}

/** 外壳报的指示（识别、采集）：和电脑上 listen、live 一样，只在变了时发。 */
function shellIndicator(emit: (event: ScreenEvent) => void, stage: 'recognition' | 'capture'): (indicator: Indicator) => void {
  let shown: string | undefined;
  return (indicator) => {
    const key = JSON.stringify(indicator);
    if (key === shown) return;
    shown = key;
    emit({ type: 'status', at: Date.now(), stage, ...indicator });
  };
}

/** 签名剩多久，每隔这么久重新看一次（毫秒）：App 可能开着过夜。 */
const INSTALL_CHECK_MS = 10 * 60 * 1000;
let installTimer: ReturnType<typeof setInterval> | undefined;

/** 签名快到期时，副屏状态指示多出「安装」标签报提醒（src/ipad/install.ts）；只在变了时发。外壳读不到到期时间就不报。 */
function showInstall(expiresAt: number | undefined, emit: (event: ScreenEvent) => void) {
  clearInterval(installTimer);
  if (expiresAt === undefined) return;
  let shown = JSON.stringify({ level: 'ok' });
  const check = () => {
    const now = Date.now();
    const indicator = installIndicator(expiresAt, now);
    const key = JSON.stringify(indicator);
    if (key === shown) return;
    shown = key;
    emit({ type: 'status', at: now, stage: 'install', ...indicator });
  };
  check();
  installTimer = setInterval(check, INSTALL_CHECK_MS);
}
