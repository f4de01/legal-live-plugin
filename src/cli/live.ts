/**
 * 实时两路进识别：一条命令起采集工具、本机语音识别、核心管线和副屏。连麦者一路是开播软件（配置 capture.processName，
 * 默认直播伴侣）连同子进程树播放的声音，律师一路是默认麦克风；转写片段送进核心管线，副屏上看结果，「采集」指示反映小工具的状态。
 *
 *   npm run live [-- --no-open] [--port 0] [--out 识别结果.txt]
 *
 * --out 退出时把定稿片段按剧本格式写下来：连麦双方照剧本念，拿去 npm run asr:score 对照剧本打分（不存音频）。
 * 退出时还打印三段耗时和两路语音识别的定稿延迟（#49）；带 --out 时另写进它旁边的「<名字>.耗时.md」。
 *
 * 只供工程师在 Windows 上开发测试（#26），律师的 Mac 上换成 Swift 写的同形态小工具（#60）。
 * 采集工具（capture/windows/）还没编译、或源码比编出来的程序新时，先自动编译。按 Ctrl+C 退出并写下文字记录。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { join, parse } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createRecognizer } from '../asr/recognizer.ts';
import { startCapture } from '../capture/capture.ts';
import { loadConfig } from '../config.ts';
import { createLiveLatency } from '../eval/live-latency.ts';
import type { Speaker, TranscriptSegment } from '../pipeline/types.ts';
import { errorOrOk } from '../pipeline/status.ts';
import { formatScript } from '../script/parse.ts';
import { selfCheck } from '../self-check.ts';
import { startSession, statusIndicator } from './session.ts';

const { values } = parseArgs({
  options: {
    'no-open': { type: 'boolean', default: false },
    port: { type: 'string' },
    out: { type: 'string' },
  },
});

if (process.platform !== 'win32') {
  console.error('实时采集目前只有 Windows 版（capture/windows/），Mac 版见 #60。不采集时可以用 npm run listen 喂录音、npm run replay 回放剧本。');
  process.exit(1);
}

const captureDir = fileURLToPath(new URL('../../capture/windows/', import.meta.url));
const tool = `${captureDir}bin\\live-capture.exe`;
buildIfStale();

const config = loadConfig();
if (!config.asr) {
  console.error('配置文件里没有 asr，照 config.example.json 补上，模型用 npm run asr:models 下载。');
  process.exit(1);
}
const recognizer = createRecognizer(config.asr);
const open = !values['no-open'];
const latency = createLiveLatency();
const session = await startSession({ port: values.port, open, observe: latency.observe });
const { pipeline, elapsed } = session;

const recognitionIndicator = statusIndicator(session, 'recognition', '识别');
const reportRecognition = (problem: string | null) => recognitionIndicator(errorOrOk(problem));
reportRecognition(null);
// --out：定稿片段按到达的先后记下，时间取从开播起的时刻（两路的音频时钟各算各的，采集重启后也对不齐，剧本格式要求时间不倒退）
const finals: TranscriptSegment[] = [];
const liveStartedAt = Date.now();
// 每一路已交给识别的音频有多长（毫秒），和片段的 atMs 同一个时钟：都从这一路第一次收到音频算起。
// 采集工具重启不换识别的那一路，两者照旧对得上。定稿送出时减去最后一个字的时刻，就是这一句的定稿延迟
const heardMs: Record<Speaker, number> = { 连麦者: 0, 律师: 0 };
const onSegment = (segment: TranscriptSegment) => {
  if (segment.final) {
    latency.finalized(segment.speaker, heardMs[segment.speaker] - segment.atMs);
    finals.push({ ...segment, atMs: Date.now() - liveStartedAt });
    // 律师一路长时间没有定稿片段时采集指示报提醒（#46）。capture 在下面创建：识别器只在收到音频后给片段，音频只来自 capture
    capture.heard(segment.speaker);
  }
  pipeline.ingest(segment);
};
const channels: Record<Speaker, ReturnType<typeof recognizer.channel>> = {
  连麦者: recognizer.channel('连麦者', { onSegment, onFinalized: reportRecognition }),
  律师: recognizer.channel('律师', { onSegment, onFinalized: reportRecognition }),
};
const out = values.out;
// Ctrl+C 或 q 时 session 写完文字记录就 process.exit，这里的收尾只有 exit 事件里还能同步写
process.on('exit', () => {
  const report = latency.report();
  console.log(`\n${report}\n`);
  if (!out) return;
  writeFileSync(out, formatScript(finals));
  console.log(`定稿片段 ${finals.length} 段写进 ${out}，打分：npm run asr:score -- <剧本> ${out}`);
  const { dir, name } = parse(out);
  const latencyFile = join(dir, `${name}.耗时.md`);
  writeFileSync(latencyFile, `${report}\n`);
  console.log(`耗时写进 ${latencyFile}`);
});

const capture = startCapture({
  command: tool,
  args: ['--process', config.capture.processName],
  buildHint: '先跑 npm run capture:build 编译采集工具',
  onAudio: (speaker, samples, sampleRate) => {
    heardMs[speaker] += (samples.length / sampleRate) * 1000;
    channels[speaker].accept(samples, sampleRate);
  },
  onStatus: statusIndicator(session, 'capture', '采集'),
  onLog: (line) => console.log(`[${elapsed()}s] ${line}`),
});
// 退出（Ctrl+C）时带走采集工具
process.on('exit', () => void capture.stop());
console.log(`实时采集中：连麦者一路采 ${config.capture.processName} 连子进程树，律师一路采默认麦克风。按 Ctrl+C（或输入 q 回车）退出并写下文字记录。`);
// 开播前自检（#52）：采集、识别已经起来了，不等它；失败或太慢只在检索指示上报提醒
void selfCheck(config, { fetch: session.host.fetch, warn: pipeline.beginSelfCheck(), log: (line) => console.log(`[${elapsed()}s] ${line}`) });

/** 采集工具没编译、或源码改过了：用 Windows 自带的 C# 编译器重新编一遍。 */
function buildIfStale() {
  const sources = ['LiveCapture.cs', 'SoundingPrograms.cs', 'UsbLink.cs', 'WindowsAudio.cs', 'build.cmd'].map((name) => `${captureDir}${name}`);
  const builtAt = existsSync(tool) ? statSync(tool).mtimeMs : 0;
  if (sources.every((source) => statSync(source).mtimeMs <= builtAt)) return;
  console.log('采集工具要（重新）编译 …');
  const result = spawnSync('cmd', ['/c', `${captureDir}build.cmd`], { stdio: 'inherit' });
  if (result.status !== 0) {
    console.error('采集工具编译失败，看上面的错误；也可以单独跑 npm run capture:build。');
    process.exit(1);
  }
}
