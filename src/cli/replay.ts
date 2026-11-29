/**
 * 回放一段文字剧本：按剧本里的时间把转写片段喂进核心管线，在浏览器副屏上看结果。
 *
 *   npm run replay -- scenarios/劳动-口头辞退.txt [--speed 2] [--no-open] [--port 0]
 *
 * 带 --no-open 时跑完就退出；不带时副屏保持打开，等 Ctrl+C。
 * 副屏上的「切到下一位」「重新查」照直播时一样生效；每一次连麦的文字记录写进配置里的 records.dir。
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { parseScript } from '../script/parse.ts';
import { endSession, startSession } from './session.ts';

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
const open = !values['no-open'];
const session = await startSession({ port: values.port, open });

const replayStart = Date.now();
for (const segment of segments) {
  const due = replayStart + segment.atMs / speed;
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, due - Date.now())));
  session.pipeline.ingest(segment);
}
await endSession(session, { open, what: '剧本回放' });
