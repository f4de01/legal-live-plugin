/**
 * 一场直播的接线：读配置、建各后端、起副屏和核心管线、写文字记录，并把副屏上的变化打印出来。
 * 剧本回放（replay）和录音进识别（listen）共用；它们只管把转写片段喂进 pipeline。
 */
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { configPath, loadConfig, type Config } from '../config.ts';
import { createGovSearch } from '../gov/create.ts';
import { createLawSearch } from '../law/create.ts';
import { createLlmBackend } from '../llm/create.ts';
import { createPipeline, type Pipeline } from '../pipeline/pipeline.ts';
import type { Indicator, RoundInfo, ScreenEvent, Stage } from '../pipeline/types.ts';
import { startScreenServer, type ScreenServer } from '../screen/server.ts';
import { createRecordStore } from '../record/store.ts';

export interface Session {
  config: Config;
  pipeline: Pipeline;
  screen: ScreenServer;
  /** 从启动起过了几秒，打印用。 */
  elapsed(): string;
  /** 法规检索到目前为止的次数。 */
  lawCalls(): number;
}

export async function startSession({ port, open, observe }: {
  port: string | undefined;
  open: boolean;
  /** 核心管线发给副屏的每个事件，和它所属的那一轮（live 用来算耗时）。 */
  observe?: (event: ScreenEvent, round?: RoundInfo) => void;
}): Promise<Session> {
  const config = loadConfig();
  const llm = createLlmBackend(config);
  const law = createLawSearch(config);
  let lawCalls = 0;
  // 打印每次法规检索的检索词，方便对照查到的法条；积分按次扣，结束时报总次数
  const loggedLaw: typeof law = {
    search(request, signal) {
      lawCalls += 1;
      console.log(`[${elapsed()}s] 法规检索（第 ${lawCalls} 次）：${request.query}`);
      return law.search(request, signal);
    },
  };
  const gov = createGovSearch(config);
  const startedAt = Date.now();
  const elapsed = () => ((Date.now() - startedAt) / 1000).toFixed(1).padStart(5);
  const records = createRecordStore(config.records.dir, startedAt);
  // --port 0 让系统挑一个空闲端口，上一次的副屏还开着时用
  const screen = await startScreenServer(port === undefined ? config.screen?.port : Number(port), {
    nextCaller() {
      console.log(`[${elapsed()}s] 律师切到下一位`);
      pipeline.nextCaller();
    },
    recheck() {
      console.log(`[${elapsed()}s] 律师要求重新查`);
      pipeline.recheck();
    },
  }, { keysFile: join(dirname(configPath()), 'keybindings.local.json') });

  const pipeline = createPipeline({
    llm,
    law: loggedLaw,
    gov,
    clock: { now: () => Date.now() },
    emit: (event, round) => {
      screen.publish(event);
      observe?.(event, round);
      if (event.type === 'transcript' && event.segment.final) {
        console.log(`[${elapsed()}s] ${event.segment.speaker}：${event.segment.text}`);
      }
      if (event.type === 'summary') {
        console.log(`[${elapsed()}s] 副屏更新问题总结：${event.summary.gist}（地域：${event.regionLabel}）`);
      }
      if (event.type === 'gov') {
        // 标题截短：实测有的「标题」是整部司法解释的全文，一行就几千字
        const lines = event.pages.map((page) => `${short(page.title, 40)} ${page.url}`);
        console.log(`[${elapsed()}s] 副屏更新政府网站：${lines.length ? lines.join('；') : '没搜到'}`);
      }
      if (event.type === 'statutes') {
        const lines = event.statutes.map((s) => `${s.lawName}${s.article}（${s.validity}）`);
        console.log(`[${elapsed()}s] 副屏更新法规原文：${lines.length ? lines.join('；') : '未查到权威依据'}`);
      }
      if (event.type === 'status') {
        const shown = event.level === 'ok' ? '恢复正常' : event.level === 'warning' ? `提醒：${event.reason}` : event.reason;
        console.log(`[${elapsed()}s] 检索指示：${shown}`);
      }
      if (event.type === 'conclusion' && event.done) {
        const label = { verified: '核对通过', 'not-in-force': '已失效', unverified: '未核实' };
        const checks = event.citations.map((c) => `${c.cited}（${label[c.check]}）`);
        console.log(`[${elapsed()}s] 副屏结论写完：${event.text}`);
        console.log(`[${elapsed()}s] 引用核对：${checks.length ? checks.join('；') : '结论里没有法条引用'}`);
      }
    },
    onError: (error) => console.error(`[${elapsed()}s] 出错，副屏保持不动：`, error instanceof Error ? error.message : error),
    archive(record) {
      // 记录写不进去不该打断直播，只报出来
      try {
        console.log(`[${elapsed()}s] 文字记录：${records.save(record)}`);
      } catch (error) {
        console.error(`[${elapsed()}s] 文字记录没写进去：`, error instanceof Error ? error.message : error);
      }
    },
  });
  // 直播结束（Ctrl+C，或标准输入上的一行 q）时，最后一位的记录也写下来。
  // q 是给代理和自测用的：Git Bash 发的 SIGINT 到不了 Windows 上的 node，直接杀进程又不走 exit 里的收尾（#47）
  const quit = () => {
    pipeline.close();
    process.exit(0);
  };
  process.once('SIGINT', quit);
  let typed = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (text: string) => {
    typed += text;
    const lines = typed.split(/\r?\n/);
    typed = lines.pop() ?? '';
    if (lines.some((line) => line.trim() === 'q')) quit();
  });

  console.log(`副屏：${screen.url}`);
  console.log(`快捷键配置页：${screen.url}settings`);
  if (open) openBrowser(screen.url);
  await screen.firstViewer(10_000);
  return { config, pipeline, screen, elapsed, lawCalls: () => lawCalls };
}

/**
 * 喂完了：没开浏览器就是没人看副屏（智能体、冒烟检查），等手上的处理做完、归档、关掉退出，不留进程占着端口；
 * 开着浏览器时副屏保持打开，等 Ctrl+C。
 */
export async function endSession(session: Session, { open, what }: { open: boolean; what: string }): Promise<void> {
  await session.pipeline.idle();
  if (!open) {
    session.pipeline.close();
    await session.screen.close();
    console.log(`${what}完毕，法规检索共 ${session.lawCalls()} 次。`);
    process.exit(0);
  }
  console.log(`${what}完毕，法规检索共 ${session.lawCalls()} 次。副屏保持打开，可以在副屏上切到下一位、重新查；按 Ctrl+C（或输入 q 回车）退出并写下文字记录。`);
}

/**
 * 一个状态指示（采集、识别）：只在变化时发给副屏并打印；出错打到标准错误，正常和提醒打普通日志。
 * 检索指示由核心管线自己报。
 */
export function statusIndicator(session: Session, stage: Exclude<Stage, 'search'>, label: string): (indicator: Indicator) => void {
  let shown: string | undefined;
  return (indicator) => {
    const key = JSON.stringify(indicator);
    if (key === shown) return;
    shown = key;
    session.screen.publish({ type: 'status', at: Date.now(), stage, ...indicator });
    const prefix = `[${session.elapsed()}s] ${label}指示：`;
    if (indicator.level === 'ok') console.log(`${prefix}正常`);
    else if (indicator.level === 'warning') console.log(`${prefix}提醒：${indicator.reason}`);
    else console.error(`${prefix}${indicator.reason}`);
  };
}

/** 按字（不按 UTF-16 码元）截到 max 个，超出的加省略号。 */
function short(text: string, max: number): string {
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : text;
}

function openBrowser(url: string) {
  const [command, args] =
    process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  spawn(command, args, { stdio: 'ignore', detached: true }).on('error', () => {
    console.log(`没能自动打开浏览器，请手动打开 ${url}`);
  }).unref();
}
