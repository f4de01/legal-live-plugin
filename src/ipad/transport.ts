/**
 * 核心包里的副屏通道，替换电脑上的 src/screen/transport.js（npm run build:ipad 打成 screen/transport.js）。
 * iPad 上副屏网页和核心在同一个 WebView 里：核心发的事件直接交给副屏，律师的动作直接交给核心管线，不经本机服务。
 *
 * 和外壳的约定：
 * - 宿主：页面里有 WebKit 消息通道 legalLive 时，经它请 Swift 外壳代办（src/ipad/bridge.ts）；
 *   没有时用加载副屏网页之前放在 globalThis.legalLiveHost 的宿主（测试、浏览器里预览）。
 * - 启动参数：外壳在页面脚本之前放 globalThis.legalLiveLaunch，写明要回放的剧本和签名到期时间。
 * - 核心起来以后放在 globalThis.legalLive，并发 { kind: 'ready' } 告诉外壳。录音识别（#85）时外壳经它
 *   把转写片段喂进核心管线（legalLive.core.pipeline.ingest），识别出错、恢复时报识别指示（legalLive.recognition）。
 * 快捷键绑定不发：iPad 上点副屏的大按钮，按钮上的键名照网页里写的默认值。
 */
import { parseScript, startCore, type Core, type Host } from '../core.ts';
import { isRecord } from '../json.ts';
import { errorOrOk } from '../pipeline/status.ts';
import type { ScreenEvent } from '../pipeline/types.ts';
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
  started = startCore(host, {
    emit,
    log,
    logError,
    onError: (error) => logError(`出错，副屏保持不动：${error instanceof Error ? error.message : String(error)}`),
  });
  void started.then(
    (core) => {
      globalThis.legalLive = { core, parseScript, recognition: recognitionIndicator(emit) };
      bridge?.ready();
      if (launch.script !== undefined) void replay(core, launch.script, launch.speed ?? 1, log, logError);
    },
    (error: unknown) => logError(`核心没起来：${error instanceof Error ? error.message : String(error)}`),
  );
};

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
  Reflect.set(globalThis, 'legalLiveBridge', { receive: bridge.receive });
  return bridge;
}

/** 按剧本里的时间把转写片段喂进核心管线，和电脑上的 npm run replay 一样。 */
async function replay(core: Core, script: string, speed: number, log: (line: string) => void, logError: (line: string) => void) {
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
    core.pipeline.ingest(segment);
  }
  await core.pipeline.idle();
  log('剧本回放完毕');
}

/** 识别指示：和电脑上 listen 一样，只在变了时发。 */
function recognitionIndicator(emit: (event: ScreenEvent) => void): Live['recognition'] {
  let shown: string | undefined;
  return (problem) => {
    const indicator = errorOrOk(problem);
    const key = JSON.stringify(indicator);
    if (key === shown) return;
    shown = key;
    emit({ type: 'status', at: Date.now(), stage: 'recognition', ...indicator });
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
