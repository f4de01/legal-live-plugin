/**
 * 回放一段文字剧本：按剧本里的时间把转写片段喂进核心管线，在浏览器副屏上看结果。
 *
 *   npm run replay -- scenarios/劳动-口头辞退.txt [--speed 2] [--no-open]
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { loadConfig } from '../config.ts';
import { createLlmBackend } from '../llm/create.ts';
import { createPipeline } from '../pipeline/pipeline.ts';
import { startScreenServer } from '../screen/server.ts';
import { parseScript } from '../script/parse.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    speed: { type: 'string', default: '1' },
    'no-open': { type: 'boolean', default: false },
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
const screen = await startScreenServer(config.screen?.port);

const startedAt = Date.now();
const elapsed = () => ((Date.now() - startedAt) / 1000).toFixed(1).padStart(5);
const pipeline = createPipeline({
  llm,
  clock: { now: () => Date.now() },
  emit: (event) => {
    screen.publish(event);
    if (event.type === 'summary') console.log(`[${elapsed()}s] 副屏更新问题总结：${event.summary.gist}`);
  },
  onError: (error) => console.error(`[${elapsed()}s] 出错，副屏保持不动：`, error instanceof Error ? error.message : error),
});

console.log(`副屏：${screen.url}`);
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
console.log('剧本回放完毕。副屏保持打开，按 Ctrl+C 退出。');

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
