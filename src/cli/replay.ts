/**
 * 回放一段文字剧本：按剧本里的时间把转写片段喂进核心管线，在浏览器副屏上看结果。
 *
 *   npm run replay -- scenarios/劳动-口头辞退.txt [--speed 2] [--no-open] [--port 0]
 *
 * 带 --no-open 时跑完就退出；不带时副屏保持打开，等 Ctrl+C。
 * 副屏上的「切到下一位」「重新查」照直播时一样生效；每一次连麦的文字记录写进配置里的 records.dir。
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { dirname, join } from 'node:path';
import { configPath, loadConfig } from '../config.ts';
import { createGovSearch } from '../gov/create.ts';
import { createLawSearch } from '../law/create.ts';
import { createLlmBackend } from '../llm/create.ts';
import { createPipeline } from '../pipeline/pipeline.ts';
import { startScreenServer } from '../screen/server.ts';
import { createRecordStore } from '../record/store.ts';
import { parseScript } from '../script/parse.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    speed: { type: 'string', default: '1' },
    'no-open': { type: 'boolean', default: false },
    port: { type: 'string' },
  },
});

const scriptPath = positionals[0];
const speed = Number(values.speed);
if (!scriptPath || !(speed > 0)) {
  console.error('用法：npm run replay -- <剧本文件> [--speed 倍速] [--no-open]');
  process.exit(1);
}

const segments = parseScript(readFileSync(scriptPath, 'utf8'), scriptPath);
const config = loadConfig();
const llm = createLlmBackend(config);
const law = createLawSearch(config);
let lawCalls = 0;
// 打印每次法规检索的检索词，方便对照查到的法条；积分按次扣，结束时报总次数
const loggedLaw: typeof law = {
  search(request) {
    lawCalls += 1;
    console.log(`[${elapsed()}s] 法规检索（第 ${lawCalls} 次）：${request.query}`);
    return law.search(request);
  },
};
const gov = createGovSearch(config);
const startedAt = Date.now();
const records = createRecordStore(config.records.dir, startedAt);
// --port 0 让系统挑一个空闲端口，上一次回放的副屏还开着时用
const screen = await startScreenServer(values.port === undefined ? config.screen?.port : Number(values.port), {
  nextCaller() {
    console.log(`[${elapsed()}s] 律师切到下一位`);
    pipeline.nextCaller();
  },
  recheck() {
    console.log(`[${elapsed()}s] 律师要求重新查`);
    pipeline.recheck();
  },
}, { keysFile: join(dirname(configPath()), 'keybindings.local.json') });

const elapsed = () => ((Date.now() - startedAt) / 1000).toFixed(1).padStart(5);
const pipeline = createPipeline({
  llm,
  law: loggedLaw,
  gov,
  clock: { now: () => Date.now() },
  emit: (event) => {
    screen.publish(event);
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
      console.log(`[${elapsed()}s] 检索指示：${event.ok ? '恢复正常' : event.reason}`);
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
// 直播结束（Ctrl+C）时，最后一位的记录也写下来
process.once('SIGINT', () => {
  pipeline.close();
  process.exit(0);
});

console.log(`副屏：${screen.url}`);
console.log(`快捷键配置页：${screen.url}settings`);
if (!values['no-open']) openBrowser(screen.url);
await screen.firstViewer(10_000);

const replayStart = Date.now();
for (const segment of segments) {
  const due = replayStart + segment.atMs / speed;
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, due - Date.now())));
  console.log(`[${elapsed()}s] ${segment.speaker}：${segment.text}`);
  pipeline.ingest(segment);
}
await pipeline.idle();
if (values['no-open']) {
  // 没开浏览器就是没人看副屏（智能体、冒烟检查）：发完事件就归档、关掉退出，不留进程占着端口
  pipeline.close();
  await screen.close();
  console.log(`剧本回放完毕，法规检索共 ${lawCalls} 次。`);
  process.exit(0);
}
console.log(`剧本回放完毕，法规检索共 ${lawCalls} 次。副屏保持打开，可以在副屏上切到下一位、重新查；按 Ctrl+C 退出并写下文字记录。`);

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
