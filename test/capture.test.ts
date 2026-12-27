import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createFrameReader, startCapture, type Capture } from '../src/capture/capture.ts';
import { isRecord } from '../src/json.ts';
import type { Indicator, Speaker } from '../src/pipeline/types.ts';

const FAKE = fileURLToPath(new URL('./fixtures/fake-capture.mjs', import.meta.url));

type Action =
  | { audio: 'caller' | 'lawyer'; samples: number[] }
  | { status: unknown }
  | { raw: number[] }
  | { stderr: string }
  | { wait: number }
  | { exit: number };

const dirs: string[] = [];
const captures: Capture[] = [];
afterEach(async () => {
  await Promise.all(captures.splice(0).map((capture) => capture.stop()));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** 起一个照剧本跑的采集工具替身，记下交出来的音频和采集指示。 */
function run(runs: Action[][], { command = process.execPath, restartDelayMs = 50, lawyerQuietMs = undefined as number | undefined } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'capture-test-'));
  dirs.push(dir);
  const script = join(dir, 'script.json');
  writeFileSync(script, JSON.stringify(runs));
  const audio: { speaker: Speaker; samples: number[]; sampleRate: number }[] = [];
  /** 每次报的指示；statuses 是同一串的简写：正常记 null，提醒和出错记原因。 */
  const indicators: Indicator[] = [];
  const statuses: (string | null)[] = [];
  const capture = startCapture({
    command,
    args: [FAKE, script],
    restartDelayMs,
    lawyerQuietMs,
    buildHint: '先跑 npm run capture:build',
    onAudio(speaker, samples, sampleRate) {
      audio.push({ speaker, samples: [...samples], sampleRate });
    },
    onStatus(indicator) {
      indicators.push(indicator);
      statuses.push(indicator.level === 'ok' ? null : indicator.reason);
    },
  });
  captures.push(capture);
  return { audio, indicators, statuses, capture };
}

async function until(check: () => boolean, ms = 5000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('等超时了');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('采集：读采集工具的两路声音（回归保护）', () => {
  it('连麦者和律师两路的音频分开交出，16 位样本换成 [-1, 1]', async () => {
    const { audio } = run([[
      { audio: 'caller', samples: [16384, -32768] },
      { audio: 'lawyer', samples: [8192] },
    ]]);
    await until(() => audio.length === 2);
    expect(audio).toEqual([
      { speaker: '连麦者', samples: [0.5, -1], sampleRate: 16000 },
      { speaker: '律师', samples: [0.25], sampleRate: 16000 },
    ]);
  });

  it('一帧分几次到达也能拼回来', async () => {
    // 类型 1、长度 4（两个样本：16384、8192），拆在头部中间和正文中间
    const { audio } = run([[
      { raw: [1, 4, 0] },
      { wait: 30 },
      { raw: [0, 0, 0, 0x40] },
      { wait: 30 },
      { raw: [0, 0x20] },
    ]]);
    await until(() => audio.length === 1);
    expect(audio[0]?.samples).toEqual([0.5, 0.25]);
  });
});

describe('采集：固定的样例帧（#88，iPad 的解析拿同一份对）', () => {
  const sample: unknown = JSON.parse(readFileSync(new URL('./fixtures/capture-frames.json', import.meta.url), 'utf8'));
  if (!isRecord(sample) || typeof sample.base64 !== 'string') throw new Error('样例帧读不了');
  const bytes = Buffer.from(sample.base64, 'base64');

  it.each([1, 7, bytes.length])('每次到 %i 字节，读出的声音和状态都对得上', (size) => {
    const read = createFrameReader();
    const frames: unknown[] = [];
    for (let at = 0; at < bytes.length; at += size) {
      read(bytes.subarray(at, at + size), (frame) => {
        if (frame.kind === 'audio') frames.push({ speaker: frame.speaker, samples: [...frame.samples] });
        else {
          const { channel, indicator, device } = frame;
          frames.push({
            speaker: channel === 'caller' ? '连麦者' : '律师',
            level: indicator.level,
            reason: indicator.level === 'ok' ? '' : indicator.reason,
            device,
          });
        }
      });
    }
    expect(frames).toEqual(sample.expected);
  });
});

describe('采集：状态指示', () => {
  it('两路都报正常之前，指示写着在启动；都正常后恢复正常', async () => {
    const { statuses } = run([[
      { wait: 50 },
      { status: { channel: 'caller', ok: true, message: '在采 直播伴侣.exe' } },
      { status: { channel: 'lawyer', ok: true, message: '在采麦克风' } },
    ]]);
    await until(() => statuses.at(-1) === null);
    expect(statuses[0]).toContain('启动');
  });

  it('一路出错时指示写明是哪一路、小工具给的原因和处理办法', async () => {
    const { statuses } = run([[
      { status: { channel: 'caller', ok: false, message: '找不到直播伴侣进程：先打开直播伴侣' } },
      { status: { channel: 'lawyer', ok: true, message: '在采麦克风' } },
    ]]);
    // 律师一路的正常报上来以后，指示里只剩连麦者一路
    await until(() => statuses.length > 0 && !statuses.at(-1)?.includes('律师'));
    const problem = statuses.at(-1) ?? '';
    expect(problem).toContain('连麦者');
    expect(problem).toContain('找不到直播伴侣进程：先打开直播伴侣');
  });

  it('出错的那一路恢复后指示变回正常', async () => {
    const { statuses } = run([[
      { status: { channel: 'lawyer', ok: true, message: '在采麦克风' } },
      { status: { channel: 'caller', ok: false, message: '直播伴侣退出了' } },
      { wait: 50 },
      { status: { channel: 'caller', ok: true, message: '在采 直播伴侣.exe' } },
    ]]);
    await until(() => statuses.at(-1) === null);
    expect(statuses.some((s) => s?.includes('直播伴侣退出了'))).toBe(true);
  });

  it('旧格式的状态帧（没有级别，只有 ok）照 ok 理解：false 是出错', async () => {
    const { indicators } = run([[
      { status: { channel: 'lawyer', ok: true, message: '在采麦克风' } },
      { status: { channel: 'caller', ok: false, message: '找不到直播伴侣进程' } },
    ]]);
    await until(() => indicators.at(-1)?.level === 'error' && !JSON.stringify(indicators.at(-1)).includes('启动'));
    expect(indicators.at(-1)).toEqual({ level: 'error', reason: '连麦者一路：找不到直播伴侣进程' });
  });

  it('一路报提醒级时指示是提醒，写明哪一路和原因；这一路恢复后变回正常', async () => {
    const { indicators } = run([[
      { status: { channel: 'lawyer', ok: true, level: 'ok', message: '在采麦克风' } },
      { status: { channel: 'caller', ok: false, level: 'warning', message: '连续 60 秒没有一点声音' } },
      { wait: 50 },
      { status: { channel: 'caller', ok: true, level: 'ok', message: '在采 直播伴侣.exe' } },
    ]]);
    await until(() => indicators.at(-1)?.level === 'ok');
    expect(indicators).toContainEqual({ level: 'warning', reason: '连麦者一路：连续 60 秒没有一点声音' });
  });

  it('一路提醒、另一路出错时，指示是出错，两路的原因都写上', async () => {
    const { indicators } = run([[
      { status: { channel: 'caller', ok: false, level: 'warning', message: '连续 60 秒没有一点声音' } },
      { status: { channel: 'lawyer', ok: false, level: 'error', message: '麦克风断开了' } },
    ]]);
    await until(() => indicators.at(-1)?.level === 'error' && JSON.stringify(indicators.at(-1)).includes('麦克风'));
    expect(indicators.at(-1)).toEqual({ level: 'error', reason: '连麦者一路：连续 60 秒没有一点声音；律师一路：麦克风断开了' });
  });

  it('级别认得出时不看 ok：ok 写成字符串的提醒帧照样是提醒', async () => {
    const { indicators } = run([[
      { status: { channel: 'lawyer', ok: 'true', level: 'ok', message: '在采麦克风' } },
      { status: { channel: 'caller', ok: 'false', level: 'warning', message: '连续 60 秒没有一点声音' } },
    ]]);
    await until(() => indicators.at(-1)?.level === 'warning');
    expect(indicators.at(-1)).toEqual({ level: 'warning', reason: '连麦者一路：连续 60 秒没有一点声音' });
  });

  it('没有级别时 ok 写成字符串也认："false" 是出错，"true" 是正常（不分大小写、去掉首尾空白）', async () => {
    const { indicators } = run([[
      { status: { channel: 'lawyer', ok: ' TRUE ', message: '在采麦克风' } },
      { status: { channel: 'caller', ok: 'False', message: '找不到直播伴侣进程' } },
      { wait: 50 },
      { status: { channel: 'caller', ok: 'true', message: '在采 直播伴侣.exe' } },
    ]]);
    await until(() => indicators.at(-1)?.level === 'ok');
    expect(indicators).toContainEqual({ level: 'error', reason: '连麦者一路：找不到直播伴侣进程' });
  });

  it('级别和 ok 都认不出的状态帧丢掉，指示不变（回归保护）', async () => {
    const { indicators } = run([[
      { status: { channel: 'lawyer', ok: true, message: '在采麦克风' } },
      { status: { channel: 'caller', ok: true, message: '在采 直播伴侣.exe' } },
      { status: { channel: 'caller', ok: 'maybe', message: '不知道' } },
      { status: { channel: 'lawyer', message: '也不知道' } },
      { wait: 100 },
    ]]);
    await until(() => indicators.at(-1)?.level === 'ok');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(indicators.at(-1)).toEqual({ level: 'ok' });
    expect(JSON.stringify(indicators)).not.toContain('不知道');
  });

  it('级别认不出的状态帧照 ok 理解', async () => {
    const { indicators } = run([[
      { status: { channel: 'lawyer', ok: true, message: '在采麦克风' } },
      { status: { channel: 'caller', ok: false, level: 'panic', message: '直播伴侣退出了' } },
    ]]);
    await until(() => JSON.stringify(indicators.at(-1)).includes('直播伴侣退出了'));
    expect(indicators.at(-1)?.level).toBe('error');
  });
});

describe('采集：律师一路长时间没出字（#46）', () => {
  const bothOk: Action[] = [
    { status: { channel: 'caller', ok: true, level: 'ok', message: '在采 直播伴侣.exe（PID 1）连子进程树' } },
    { status: { channel: 'lawyer', ok: true, level: 'ok', message: '在采麦克风：麦克风 (ToDesk Virtual Audio)' } },
  ];

  it('律师一路正常以后一直没有定稿转写，指示变成提醒，写明在采哪支麦克风', async () => {
    const { indicators } = run([bothOk], { lawyerQuietMs: 100 });
    await until(() => indicators.at(-1)?.level === 'warning');
    const last = indicators.at(-1);
    expect(last?.level === 'warning' && last.reason).toContain('律师一路');
    expect(last?.level === 'warning' && last.reason).toContain('麦克风 (ToDesk Virtual Audio)');
  });

  it('律师一路出了一句定稿，提醒消失、指示变回正常；之后又一直没出字，再报提醒', async () => {
    const { indicators, capture } = run([bothOk], { lawyerQuietMs: 150 });
    await until(() => indicators.at(-1)?.level === 'warning');
    capture.heard('律师');
    expect(indicators.at(-1)).toEqual({ level: 'ok' });
    await until(() => indicators.at(-1)?.level === 'warning');
    expect(indicators.map((i) => i.level).slice(-3)).toEqual(['warning', 'ok', 'warning']);
  });

  it('小工具退出后、重启起来还没报状态时，没出字的计时不把退出原因盖成「正在启动」（回归保护）', async () => {
    const { indicators } = run([[...bothOk, { wait: 20 }, { exit: 3 }], [{ wait: 5000 }]], { lawyerQuietMs: 150 });
    await until(() => JSON.stringify(indicators).includes('退出了'));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(JSON.stringify(indicators.at(-1))).toContain('退出了');
  });

  it('小工具报的「在采麦克风」没带设备名时，提醒里写「默认麦克风」', async () => {
    const { indicators } = run([[
      { status: { channel: 'caller', ok: true, level: 'ok', message: '在采 直播伴侣.exe' } },
      { status: { channel: 'lawyer', ok: true, level: 'ok', message: '在采麦克风' } },
    ]], { lawyerQuietMs: 100 });
    await until(() => indicators.at(-1)?.level === 'warning');
    expect(JSON.stringify(indicators.at(-1))).toContain('「默认麦克风」');
  });

  it('状态帧带了 device 字段时，提醒里的麦克风名用它，不从提示文字里抠（#48）', async () => {
    const { indicators } = run([[
      { status: { channel: 'caller', ok: true, level: 'ok', message: '在采 直播伴侣.exe' } },
      { status: { channel: 'lawyer', ok: true, level: 'ok', message: 'Recording from the microphone', device: '麦克风阵列 (Realtek(R) Audio)' } },
    ]], { lawyerQuietMs: 100 });
    await until(() => indicators.at(-1)?.level === 'warning');
    expect(JSON.stringify(indicators.at(-1))).toContain('「麦克风阵列 (Realtek(R) Audio)」');
  });
});

describe('采集：小工具退出或起不来', () => {
  it('小工具退出时指示写明退出了和它最后说的话，过一会儿自己重启，恢复后指示变回正常', async () => {
    const { statuses } = run([
      [
        { status: { channel: 'caller', ok: true, message: '在采' } },
        { status: { channel: 'lawyer', ok: true, message: '在采' } },
        { stderr: '采集线程崩了：0x88890004' },
        { exit: 3 },
      ],
      [
        { status: { channel: 'caller', ok: true, message: '在采' } },
        { status: { channel: 'lawyer', ok: true, message: '在采' } },
      ],
    ]);
    await until(() => statuses.filter((s) => s === null).length === 2);
    const exited = statuses.find((s) => s?.includes('退出')) ?? '';
    expect(exited).toContain('3');
    expect(exited).toContain('0x88890004');
    expect(exited).toContain('重启');
  });

  it('小工具退出时两路各补一段静音，让说到一半的那句话定稿', async () => {
    const { audio } = run([[{ audio: 'caller', samples: [16384] }, { exit: 1 }], []]);
    await until(() => audio.length >= 3);
    const silence = audio.slice(1);
    expect(silence.map((a) => a.speaker).sort()).toEqual(['律师', '连麦者']);
    for (const { samples } of silence) {
      expect(samples.length).toBeGreaterThanOrEqual(16000);
      expect(samples.every((s) => s === 0)).toBe(true);
    }
  });

  it('小工具起不来时指示写明原因和怎么编译，过一会儿再试', async () => {
    const { statuses } = run([[]], { command: join(tmpdir(), 'no-such-capture-tool.exe') });
    await until(() => statuses.some((s) => s?.includes('npm run capture:build')));
    expect(statuses.at(-1)).toContain('no-such-capture-tool.exe');
  });

  it('小工具反复退出时，重启期间指示上留着退出原因，不被「正在启动」盖掉', async () => {
    const { statuses } = run([[{ stderr: '激活按进程采集失败' }, { exit: 2 }]]);
    await until(() => statuses.some((s) => s?.includes('退出')));
    // 重启间隔 50 毫秒，再等几轮重启
    await new Promise((resolve) => setTimeout(resolve, 500));
    const afterFirstExit = statuses.slice(statuses.findIndex((s) => s?.includes('退出')));
    expect(afterFirstExit.every((s) => s?.includes('激活按进程采集失败'))).toBe(true);
  });

  it('认不出类型的帧跳过，后面的照常读', async () => {
    const { audio, statuses } = run([[{ raw: [9, 2, 0, 0, 0, 7, 7] }, { audio: 'caller', samples: [16384] }]]);
    await until(() => audio.length === 1);
    expect(audio[0]?.samples).toEqual([0.5]);
    expect(statuses.some((s) => s?.includes('输出格式不对'))).toBe(false);
  });

  it('小工具的输出乱了时指示写明，重启它', async () => {
    const { statuses } = run([
      // 长度大得离谱：不是小工具写的帧
      [{ raw: [1, 0xff, 0xff, 0xff, 0x7f] }],
      [
        { status: { channel: 'caller', ok: true, message: '在采' } },
        { status: { channel: 'lawyer', ok: true, message: '在采' } },
      ],
    ]);
    await until(() => statuses.at(-1) === null);
    expect(statuses.some((s) => s?.includes('输出格式不对'))).toBe(true);
  });

  it('停下以后不再重启', async () => {
    const { statuses, capture } = run([[{ wait: 20 }, { exit: 1 }]], { restartDelayMs: 100 });
    await capture.stop();
    const seen = statuses.length;
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(statuses).toHaveLength(seen);
  });

  it('停下以后小工具随之退出，不补静音、不报状态（回归保护）', async () => {
    const { audio, statuses, capture } = run([[{ audio: 'caller', samples: [16384] }, { wait: 10000 }]], {
      restartDelayMs: 50,
    });
    await until(() => audio.length === 1);
    const seenAudio = audio.length;
    const seenStatuses = statuses.length;
    await capture.stop();
    // 多于重启间隔
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(audio).toHaveLength(seenAudio);
    expect(statuses).toHaveLength(seenStatuses);
  });
});
