/**
 * 核心包里的副屏通道，替换电脑上的 src/screen/transport.js（npm run build:ipad 打成 screen/transport.js）。
 * iPad 上副屏网页和核心在同一个 WebView 里：核心发的事件直接交给副屏，律师的动作直接交给核心管线，不经本机服务。
 *
 * 和外壳的约定：加载副屏网页之前把宿主放在 globalThis.legalLiveHost；核心起来以后放在 globalThis.legalLive，
 * 外壳经它把转写片段喂进核心管线（回放剧本时先用 parseScript 解析）。
 * 快捷键绑定不发：iPad 上点副屏的大按钮，按钮上的键名照网页里写的默认值。
 */
import { parseScript, startCore, type Core, type Host } from '../core.ts';
import type * as Desktop from '../screen/transport.js';

declare global {
  /** 外壳放的宿主。 */
  var legalLiveHost: Host | undefined;
  /** 核心起来以后由这里放上。 */
  var legalLive: { core: Core; parseScript: typeof parseScript } | undefined;
}

let started: Promise<Core> | undefined;

export const connect: typeof Desktop.connect = ({ onEvent }) => {
  const host = globalThis.legalLiveHost;
  if (!host) throw new Error('外壳没有放宿主：加载副屏网页之前要设好 globalThis.legalLiveHost');
  started = startCore(host, {
    emit: (event) => onEvent(event),
    log: (line) => console.log(line),
    onError: (error) => console.error('出错，副屏保持不动：', error instanceof Error ? error.message : error),
  });
  void started.then(
    (core) => (globalThis.legalLive = { core, parseScript }),
    (error: unknown) => console.error('核心没起来：', error instanceof Error ? error.message : error),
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
