/**
 * 实时采集：把采集工具当子进程跑，从它的标准输出读两路声音（连麦者、律师）和它报的状态，交给语音识别和采集指示。
 * 小工具退出或起不来时，采集指示写明原因，过一会儿自己重启。
 *
 * 采集工具在 Windows 上是 capture/windows/ 的 C# 程序，在 Mac 上是 Swift 程序（#60）；核心程序只认下面的输出格式，
 * 换平台只换子进程。标准输出是一串帧，每帧：1 字节类型、4 字节小端的长度、正文。
 *   - 类型 1：连麦者一路的音频；类型 2：律师一路的音频。正文是 16kHz、单声道、16 位小端的 PCM。
 *   - 类型 3：状态，正文是 UTF-8 的 JSON：{ "channel": "caller" | "lawyer", "ok": 布尔, "level": "ok" | "warning" | "error", "message": 字符串, "device": 字符串 }。
 *     device 可选：律师一路在采的麦克风名（#48），律师一路「长时间没出字」的提醒里用；没有时从 message「在采麦克风：<设备名>」里取。
 *     level 是这一路的状态指示级别：warning 是提醒（不算故障，如连麦者一路长时间没声音），error 是出错；ok 为 level 是不是 "ok"。
 *     提醒和出错时 message 写明原因和处理办法，原样上副屏；正常时 message 说在采什么，只打印。
 *     没有 level 的（旧版小工具）照 ok 理解：false 是出错；ok 写成字符串 "true"/"false" 也认。
 *   - 类型 4、5 只在送给 iPad 的连接上有（#88，正文都是空的）：4 是 iPad 告诉采集工具「被另一个采集工具顶替了」，
 *     5 是采集工具每秒一次的心跳，iPad 5 秒什么都没收到就当断了。
 *   - 认不出的类型跳过这一帧；长度超过 1MB 的算输出乱了，重启小工具。
 * 标准错误是给人看的日志（含每次报的状态，提醒也在内），逐行交给 onLog；没给 onLog 时打到本程序的标准错误。
 * 参数：`--process <进程名>`，连麦者一路采哪个开播软件（配置 capture.processName）。
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { isRecord } from '../json.ts';
import type { Indicator, Speaker } from '../pipeline/types.ts';

export const SAMPLE_RATE = 16000;

export interface CaptureOptions {
  command: string;
  args: string[];
  onAudio(speaker: Speaker, samples: Float32Array, sampleRate: number): void;
  /** 采集指示：两路合起来的级别和原因。只在变化时给。 */
  onStatus(indicator: Indicator): void;
  /** 小工具报的状态和日志，给工程师在终端里看。 */
  onLog?(line: string): void;
  /** 小工具退出后等多久重启。 */
  restartDelayMs?: number;
  /** 小工具起不来时告诉工程师怎么办，如怎么编译。 */
  buildHint?: string;
  /** 律师一路正常、却这么久没有一个定稿片段（见 Capture.heard）时报提醒，多半是默认麦克风选错了（#46）。默认 2 分钟。 */
  lawyerQuietMs?: number;
}

export interface Capture {
  /** 停下小工具，不再重启。 */
  stop(): Promise<void>;
  /** 这一路出了一个定稿片段：律师一路「长时间没有定稿片段」的提醒消失，从头计时。停下以后不起作用。 */
  heard(speaker: Speaker): void;
}

const KIND_CALLER = 1;
const KIND_LAWYER = 2;
const KIND_STATUS = 3;
const HEADER = 5;
/** 一帧最长多少字节：超过的不是小工具写的帧，输出乱了。 */
const MAX_FRAME = 1 << 20;
/** 小工具停下时每路补的静音（秒）：长过识别器判断一句说完要的尾静音，说到一半的那句就会定稿，不在副屏上一直是临时的。 */
const FLUSH_SECONDS = 1.5;
const CHANNELS = { caller: '连麦者', lawyer: '律师' } as const satisfies Record<string, Speaker>;
type Channel = keyof typeof CHANNELS;

export function startCapture(options: CaptureOptions): Capture {
  const restartDelayMs = options.restartDelayMs ?? 2000;
  const lawyerQuietMs = options.lawyerQuietMs ?? 120_000;
  const log = options.onLog ?? ((line: string) => console.error(line));
  /** 每一路最近一次报的状态，还没报过的是 undefined（算出错：正在启动）。 */
  const channels: Record<Channel, Indicator | undefined> = { caller: undefined, lawyer: undefined };
  let shown: string | undefined;
  const report = (indicator: Indicator) => {
    const key = JSON.stringify(indicator);
    if (key === shown) return;
    shown = key;
    options.onStatus(indicator);
  };
  const lawyerQuiet = watchLawyerQuiet(lawyerQuietMs, () => reportChannels());

  /** 两路合起来：有一路出错就是出错，否则有提醒就是提醒；不正常的每一路都写上。 */
  const reportChannels = () => {
    const problems = (['caller', 'lawyer'] as const).flatMap((channel) => {
      const reported = channels[channel];
      if (reported === undefined) return [{ level: 'error' as const, reason: `${CHANNELS[channel]}一路正在启动` }];
      const state = channel === 'lawyer' ? lawyerQuiet.apply(reported) : reported;
      if (state.level === 'ok') return [];
      return [{ level: state.level, reason: `${CHANNELS[channel]}一路：${state.reason}` }];
    });
    if (!problems.length) return report({ level: 'ok' });
    const level = problems.some((p) => p.level === 'error') ? 'error' : 'warning';
    report({ level, reason: problems.map((p) => p.reason).join('；') });
  };

  let stopped = false;
  let child: ChildProcess | null = null;
  let restartTimer: NodeJS.Timeout | undefined;
  /** 小工具停了：两路都补一段静音，说到一半的那句话定稿。 */
  const flush = () => {
    const silence = new Float32Array(Math.round(SAMPLE_RATE * FLUSH_SECONDS));
    for (const speaker of Object.values(CHANNELS)) options.onAudio(speaker, silence, SAMPLE_RATE);
  };

  function launch() {
    channels.caller = undefined;
    channels.lawyer = undefined;
    // 律师一路要等新的小工具再报一次正常才重新计时：不然计时到点会把指示上的退出原因盖成「正在启动」
    lawyerQuiet.reset();
    // 重启时指示上留着上次的退出原因，等小工具报了状态再换；一直起不来、反复崩时原因不会被「正在启动」盖掉
    if (shown === undefined) reportChannels();
    let lastWords = '';
    const readFrames = createFrameReader();
    let ended = false;
    const current = spawn(options.command, options.args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    child = current;

    /** 这一次运行结束了（退出、起不来或输出乱了）：报出来，补静音，过一会儿重启。 */
    const end = (problem: string) => {
      if (ended) return;
      ended = true;
      if (child === current) child = null;
      if (current.exitCode === null) current.kill();
      if (stopped) return;
      flush();
      report({ level: 'error', reason: `${problem}，${Math.round(restartDelayMs / 1000)} 秒后重启` });
      restartTimer = setTimeout(launch, restartDelayMs);
    };

    current.on('error', (error) => {
      end(`起不了采集工具 ${options.command}：${error.message}${options.buildHint ? `。${options.buildHint}` : ''}`);
    });
    // 用 close 不用 exit：等标准错误读完，最后那句话才拿得到
    current.on('close', (code, signal) => {
      const how = code === null ? `被信号 ${signal ?? ''} 终止` : `退出码 ${code}`;
      end(`采集工具退出了（${how}）${lastWords ? `：${lastWords}` : ''}`);
    });
    current.stderr?.setEncoding('utf8');
    current.stderr?.on('data', (text: string) => {
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        lastWords = line.trim();
        log(`采集工具：${lastWords}`);
      }
    });
    current.stdout?.on('data', (chunk: Buffer) => {
      if (ended) return;
      try {
        readFrames(chunk, (frame) => {
          if (frame.kind === 'audio') {
            options.onAudio(frame.speaker, frame.samples, SAMPLE_RATE);
            return;
          }
          // 不打印：小工具在标准错误里已经说过一遍
          channels[frame.channel] = frame.indicator;
          if (frame.channel === 'lawyer') {
            if (frame.indicator.level === 'ok') lawyerQuiet.capturing(frame.device);
            else lawyerQuiet.reset();
          }
          reportChannels();
        });
      } catch (error) {
        if (!(error instanceof BrokenFrames)) throw error;
        end(`${error.message}，小工具和核心程序的版本可能对不上`);
      }
    });
  }

  launch();
  return {
    heard(speaker) {
      if (speaker === CHANNELS.lawyer && !stopped) lawyerQuiet.heard();
    },
    async stop() {
      stopped = true;
      clearTimeout(restartTimer);
      lawyerQuiet.reset();
      const running = child;
      if (!running || running.exitCode !== null) return;
      await new Promise<void>((resolve) => {
        running.once('exit', () => resolve());
        running.kill();
      });
    },
  };
}

/** 采集工具送来的一帧：一路的一段声音，或一路的状态。 */
export type CaptureFrame =
  | { kind: 'audio'; speaker: Speaker; samples: Float32Array }
  | { kind: 'status'; channel: Channel; indicator: Indicator; device: string };

/** 收到的不是采集工具写的帧（长度离谱），后面的都读不了了。 */
export class BrokenFrames extends Error {}

/**
 * 从字节流里读帧：字节分几次到都行，读全一帧交一帧。认不出的类型（新版采集工具多报的东西）、认不出的状态跳过。
 * iPad 上照同样的规矩读（ios/Listen/CaptureFrames.swift），两边都拿 test/fixtures/capture-frames.json 对。
 */
export function createFrameReader(): (chunk: Buffer, onFrame: (frame: CaptureFrame) => void) => void {
  let pending = Buffer.alloc(0);
  return (chunk, onFrame) => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= HEADER) {
      const kind = pending.readUInt8(0);
      const length = pending.readUInt32LE(1);
      if (length > MAX_FRAME) throw new BrokenFrames(`采集工具的输出格式不对（类型 ${kind}、长度 ${length}）`);
      if (pending.length < HEADER + length) break;
      const body = pending.subarray(HEADER, HEADER + length);
      pending = pending.subarray(HEADER + length);
      if (kind === KIND_STATUS) {
        const status = readStatus(body);
        if (status) onFrame({ kind: 'status', ...status });
      } else if (kind === KIND_CALLER || kind === KIND_LAWYER) {
        const samples = new Float32Array(body.length >> 1);
        for (let i = 0; i < samples.length; i++) samples[i] = body.readInt16LE(i * 2) / 32768;
        onFrame({ kind: 'audio', speaker: kind === KIND_CALLER ? CHANNELS.caller : CHANNELS.lawyer, samples });
      }
    }
  };
}

/**
 * 状态帧：认不出的整帧丢掉（小工具的日志在标准错误里，丢一帧状态最多让指示晚一次变）。
 * level 认得出就用 level，不看 ok；没有 level 或 level 认不出的（旧版小工具）照 ok 理解：true 是正常，false 是出错。
 * ok 写成字符串 "true"/"false"（不分大小写、去掉首尾空白）也认。
 */
function readStatus(body: Buffer): { channel: Channel; indicator: Indicator; device: string } | null {
  let value: unknown;
  try {
    value = JSON.parse(body.toString('utf8'));
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  const channel = value.channel === 'caller' || value.channel === 'lawyer' ? value.channel : null;
  if (!channel) return null;
  const level = readLevel(value.level) ?? readLevelFromOk(value.ok);
  if (!level) return null;
  const message = typeof value.message === 'string' ? value.message.trim() : '';
  // 设备名：新版小工具单独给 device（#48）；旧版只在提示文字「在采麦克风：<设备名>」里有，退回去从那里取
  const device = (typeof value.device === 'string' ? value.device.trim() : '') || (/^在采麦克风[：:]\s*(.+)$/.exec(message)?.[1]?.trim() ?? '');
  if (level === 'ok') return { channel, indicator: { level }, device };
  return { channel, indicator: { level, reason: message || '出错了，小工具没写原因' }, device };
}

/**
 * 律师一路「采得好好的却一直没有定稿片段」（#46）：小工具只看得出麦克风在不在、打不打得开，看不出选的是不是律师在用的那支
 * （如远程桌面装的虚拟麦克风，一直无声却不报错）。按有没有定稿片段算，不按音量：底噪不会被认成字。
 * 律师一路报正常时开始计时，quietMs 内没有定稿片段就把这一路当提醒；有了就变回正常、从头计时。
 */
function watchLawyerQuiet(quietMs: number, onChange: () => void) {
  let microphone = '';
  let quiet = false;
  let timer: NodeJS.Timeout | undefined;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      quiet = true;
      onChange();
    }, quietMs);
  };
  return {
    /** 小工具报律师一路正常，device 是在采的麦克风（不知道时为空）；已经在计时的不重新计时。 */
    capturing(device: string) {
      microphone = device;
      if (timer === undefined) arm();
    },
    /** 律师一路不正常、小工具重启或采集停下：不计时，不提醒。 */
    reset() {
      clearTimeout(timer);
      timer = undefined;
      quiet = false;
    },
    /** 律师一路出了一句定稿片段。 */
    heard() {
      if (timer === undefined) return;
      arm();
      if (!quiet) return;
      quiet = false;
      onChange();
    },
    /** 小工具报的律师一路状态，叠上「一直没有定稿片段」的提醒。 */
    apply(reported: Indicator): Indicator {
      if (reported.level !== 'ok' || !quiet) return reported;
      return {
        level: 'warning',
        reason: `连续 ${duration(quietMs)}没出字，在采「${microphone || '默认麦克风'}」：选错了就在系统声音设置的输入里换一支，没在说话可不管`,
      };
    },
  };
}

/** 120000 → 「2 分钟」，90000 → 「90 秒」，100 → 「0.1 秒」。 */
function duration(ms: number): string {
  if (ms >= 60_000 && ms % 60_000 === 0) return `${ms / 60_000} 分钟`;
  return `${ms / 1000} 秒`;
}

function readLevel(level: unknown): Indicator['level'] | null {
  return level === 'ok' || level === 'warning' || level === 'error' ? level : null;
}

function readLevelFromOk(ok: unknown): Extract<Indicator['level'], 'ok' | 'error'> | null {
  const flag = typeof ok === 'string' ? ok.trim().toLowerCase() : ok;
  if (flag === true || flag === 'true') return 'ok';
  if (flag === false || flag === 'false') return 'error';
  return null;
}
