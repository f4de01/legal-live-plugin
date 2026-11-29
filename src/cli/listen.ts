/**
 * 录音文件进识别：把两路录音（一路连麦者、一路律师）按真实速度喂给本机语音识别，转写片段送进核心管线，在浏览器副屏上看结果。
 * 除了实时采集，整条链路都能在 Windows 上这样验证。
 *
 *   npm run listen -- --caller 连麦者.wav --lawyer 律师.wav [--out 识别结果.txt] [--no-open] [--port 0]
 *
 * 录音是单声道 WAV，两个文件要从同一时刻开始录（采样率不限）。只给一路也行。
 * --out 把定稿片段按剧本格式写下来，拿去 npm run asr:score 对照剧本打分。
 * 结束时打印识别延迟和处理器占用。
 */
import { writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { parseArgs } from 'node:util';
import sherpa, { type Waveform } from 'sherpa-onnx-node';
import { createRecognizer } from '../asr/recognizer.ts';
import { loadConfig } from '../config.ts';
import type { Speaker, TranscriptSegment } from '../pipeline/types.ts';
import { formatScript } from '../script/parse.ts';
import { endSession, startSession } from './session.ts';

const { values } = parseArgs({
  options: {
    caller: { type: 'string' },
    lawyer: { type: 'string' },
    out: { type: 'string' },
    'no-open': { type: 'boolean', default: false },
    port: { type: 'string' },
  },
});

const files: [Speaker, string][] = [];
if (values.caller) files.push(['连麦者', values.caller]);
if (values.lawyer) files.push(['律师', values.lawyer]);
if (!files.length) {
  console.error('用法：npm run listen -- --caller <连麦者录音.wav> --lawyer <律师录音.wav> [--out 识别结果.txt] [--no-open]');
  process.exit(1);
}
const waves = files.map(([speaker, path]) => ({ speaker, wave: readMono(path) }));

// 先查配置、加载模型，再起副屏：缺了 asr 或模型时不白开一次副屏
const { asr } = loadConfig();
if (!asr) {
  console.error('配置文件里没有 asr，照 config.example.json 补上，模型用 npm run asr:models 下载。');
  process.exit(1);
}
const recognizer = createRecognizer(asr);
const open = !values['no-open'];
const session = await startSession({ port: values.port, open });
const { pipeline, screen, elapsed } = session;
for (const [model, skipped] of [['流式模型', recognizer.skippedHotwords.streaming], ['定稿模型', recognizer.skippedHotwords.offline]] as const) {
  // 没挂上的术语照样认得出来，只是没有热词加分
  if (skipped.length) console.warn(`热词表里 ${skipped.length} 个术语${model}的词表拼不出来，没挂上：${skipped.join('、')}`);
}

/** 识别指示：只在变化时发。 */
let recognitionProblem: string | null | undefined;
function reportRecognition(problem: string | null) {
  if (problem === recognitionProblem) return;
  recognitionProblem = problem;
  screen.publish(problem === null
    ? { type: 'status', at: Date.now(), stage: 'recognition', ok: true }
    : { type: 'status', at: Date.now(), stage: 'recognition', ok: false, reason: problem });
  if (problem !== null) console.error(`[${elapsed()}s] 识别指示：${problem}`);
}
reportRecognition(null);

/** 延迟：片段给出的时刻减去它在录音里对应的时刻（按真实速度喂，录音第 atMs 毫秒在 feedStart + atMs 时喂进去）。 */
const tempLag: number[] = [];
const finalLag: number[] = [];
const finals: TranscriptSegment[] = [];
const CHUNK_SECONDS = 0.1;
const feedStart = Date.now();
const cpuStart = process.cpuUsage();
const cpuSamples: number[] = [];
let lastCpu = { usage: process.cpuUsage(), at: performance.now() };
const cpuTimer = setInterval(() => {
  const usage = process.cpuUsage(lastCpu.usage);
  const now = performance.now();
  cpuSamples.push((usage.user + usage.system) / 1000 / (now - lastCpu.at));
  lastCpu = { usage: process.cpuUsage(), at: now };
}, 1000);

const channels = waves.map(({ speaker, wave }) => ({
  wave,
  channel: recognizer.channel(speaker, {
    onSegment(segment) {
      (segment.final ? finalLag : tempLag).push(Date.now() - (feedStart + segment.atMs));
      if (segment.final) finals.push(segment);
      pipeline.ingest(segment);
    },
    onFinalized: reportRecognition,
  }),
}));

const longest = Math.max(...waves.map(({ wave }) => wave.samples.length / wave.sampleRate));
for (let t = 0; t < longest; t += CHUNK_SECONDS) {
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, feedStart + (t + CHUNK_SECONDS) * 1000 - Date.now())));
  for (const { wave, channel } of channels) {
    const from = Math.round(t * wave.sampleRate);
    if (from < wave.samples.length) channel.accept(wave.samples.subarray(from, Math.round((t + CHUNK_SECONDS) * wave.sampleRate)), wave.sampleRate);
  }
}
await Promise.all(channels.map(({ channel }) => channel.finish()));
clearInterval(cpuTimer);

const cpu = process.cpuUsage(cpuStart);
const wallMs = Date.now() - feedStart;
const cores = availableParallelism();
const busy = (cpu.user + cpu.system) / 1000 / wallMs;
console.log(`[${elapsed()}s] 录音喂完：${files.map(([speaker, path]) => `${speaker} ${path}`).join('，')}，共 ${longest.toFixed(1)} 秒`);
console.log(`识别延迟（片段给出时刻 − 录音里对应时刻）：临时片段 ${stats(tempLag)}；定稿片段 ${stats(finalLag)}（含判断说完要等的 0.8 秒尾静音）`);
console.log(
  `处理器占用（整个进程，100% = 一个逻辑核，本机 ${cores} 个）：平均 ${pct(busy)}，最高 ${pct(Math.max(0, ...cpuSamples))}，` +
    `折合全机平均 ${pct(busy / cores)}`,
);
if (values.out) {
  writeFileSync(values.out, formatScript([...finals].sort((a, b) => a.atMs - b.atMs)));
  console.log(`定稿片段写进 ${values.out}，打分：npm run asr:score -- <剧本> ${values.out}`);
}
await endSession(session, { open, what: '录音识别' });

function readMono(path: string): Waveform {
  try {
    return sherpa.readWave(path);
  } catch (error) {
    console.error(`读不了录音 ${path}：要单声道 WAV。${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

function stats(lags: number[]): string {
  if (!lags.length) return '没有';
  const sorted = [...lags].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
  const avg = lags.reduce((sum, lag) => sum + lag, 0) / lags.length;
  return `${lags.length} 个，平均 ${ms(avg)}，中位 ${ms(at(0.5))}，九成在 ${ms(at(0.9))} 以内，最慢 ${ms(sorted.at(-1) ?? 0)}`;
}

function ms(value: number): string {
  return `${(value / 1000).toFixed(2)} 秒`;
}

function pct(value: number): string {
  return `${Math.round(value * 100)}%`;
}
