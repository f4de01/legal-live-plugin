/**
 * 采集工具送给 iPad 这一段的自测（#88）：不用 iPad、不用直播伴侣、不联网、不花钱。
 *
 *   npm run ipad-link:selftest [-- --speak] [--tool <live-capture.exe>]
 *
 * 做法：在本机起一个假的苹果设备服务，照 usbmux 协议回话，接通之后自己当 iPad 收帧；跑真的采集工具 --ipad 连它。查：
 * - 数据线上没有设备、iPad 上的 App 没开时，日志写明原因，之后自己接上；只用数据线上的设备，不用 Wi-Fi 上的；
 * - 接上后先收到两路的状态，声音按真实时间来；没有假开播软件时连麦者一路报「找不到开播软件」；
 * - 断开后自己重连，两路的状态重新报一遍；
 * - 收到「被顶替」后停下，不再重连。
 * --speak：再让假开播软件念两句话（有声音放出来），查连麦者一路收到了真的声音。要有播放设备和中文语音，只在 Windows 上。
 * 在 Windows 上先编译再跑；别的系统上装了 mono 也能跑（声音采不到，收到的是补的静音和出错状态），改连接时用。
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createFrameReader, SAMPLE_RATE, type CaptureFrame } from '../src/capture/capture.ts';
import { fakeLiveSoftware } from './fake-live-software.ts';

const { values } = parseArgs({ options: { speak: { type: 'boolean', default: false }, tool: { type: 'string' } } });
const windows = process.platform === 'win32';
const captureDir = fileURLToPath(new URL('../capture/windows/', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'ipad-link-selftest-'));
const tool = values.tool ?? build();
const fake = values.speak ? fakeLiveSoftware(dir, 'ipad-link-selftest') : undefined;

/** iPad 上的端口，和 LiveCapture.cs、CaptureReceiver.swift 是同一个数；usbmux 里高低字节对调。 */
const IPAD_PORT = 17655;
const SWAPPED_PORT = ((IPAD_PORT & 0xff) << 8) | (IPAD_PORT >> 8);
/** 数据线上的 iPad 的设备号；另一个号是走 Wi-Fi 的同一台，不许用。 */
const USB_DEVICE = 7;
const WIFI_DEVICE = 3;

/** 假 iPad 现在的样子：没插、插着但 App 没开、App 在等。 */
let ipad: 'unplugged' | 'app-closed' | 'waiting' = 'unplugged';
/** 每次接通后收到的帧，和接通的时刻。 */
const links: { socket: Socket; at: number; frames: CaptureFrame[] }[] = [];
const wrong: string[] = [];

const mux = createServer((socket) => {
  let pending = Buffer.alloc(0);
  let link: ((chunk: Buffer) => void) | undefined;
  socket.on('error', () => {});
  socket.on('data', (chunk) => {
    if (link) {
      link(chunk);
      return;
    }
    pending = Buffer.concat([pending, chunk]);
    if (pending.length < 16 || pending.length < pending.readUInt32LE(0)) return;
    const request = pending.subarray(16, pending.readUInt32LE(0)).toString('utf8');
    pending = Buffer.alloc(0);
    const value = (key: string) => new RegExp(`<key>${key}</key><(?:string|integer)>([^<]*)<`).exec(request)?.[1];
    if (value('MessageType') === 'ListDevices') {
      const device = (id: number, kind: string) =>
        `<dict><key>DeviceID</key><integer>${id}</integer><key>MessageType</key><string>Attached</string><key>Properties</key><dict><key>ConnectionType</key><string>${kind}</string><key>DeviceID</key><integer>${id}</integer></dict></dict>`;
      const devices = device(WIFI_DEVICE, 'Network') + (ipad === 'unplugged' ? '' : device(USB_DEVICE, 'USB'));
      socket.write(plist(`<key>DeviceList</key><array>${devices}</array>`));
      return;
    }
    if (value('MessageType') !== 'Connect') wrong.push(`不认识的请求：${request}`);
    if (value('DeviceID') !== String(USB_DEVICE)) wrong.push(`连了不该连的设备 ${value('DeviceID')}`);
    if (value('PortNumber') !== String(SWAPPED_PORT)) wrong.push(`端口不对：${value('PortNumber')}`);
    const accepted = ipad === 'waiting';
    socket.write(plist(`<key>MessageType</key><string>Result</string><key>Number</key><integer>${accepted ? 0 : 3}</integer>`));
    if (!accepted) return;
    const frames: CaptureFrame[] = [];
    links.push({ socket, at: Date.now(), frames });
    const read = createFrameReader();
    link = (bytes) => read(bytes, (frame) => frames.push(frame));
  });
});

function plist(content: string): Buffer {
  const body = Buffer.from(
    `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>${content}</dict></plist>\n`,
  );
  const header = Buffer.alloc(16);
  header.writeUInt32LE(16 + body.length, 0);
  header.writeUInt32LE(1, 4);
  header.writeUInt32LE(8, 8);
  header.writeUInt32LE(1, 12);
  return Buffer.concat([header, body]);
}

await new Promise<void>((resolve) => mux.listen(0, '127.0.0.1', resolve));
const address = mux.address();
if (address === null || typeof address === 'string') throw new Error('假的苹果设备服务没起来');
const args = ['--ipad', '--usbmux', `127.0.0.1:${address.port}`, '--process', fake?.processName ?? 'no-such-live-software.exe'];
const capture = windows ? spawn(tool, args, { stdio: ['pipe', 'ignore', 'pipe'] }) : spawn('mono', [tool, ...args], { stdio: ['pipe', 'ignore', 'pipe'] });
const log: string[] = [];
capture.stderr.setEncoding('utf8');
capture.stderr.on('data', (text: string) => {
  for (const line of text.split(/\r?\n/).filter(Boolean)) {
    log.push(line);
    console.log(`  │ ${line}`);
  }
});

const results: [string, boolean][] = [];
try {
  // 停不下来就是当没看见、开始采集了，由 timeout 结束它
  const mistyped = windows
    ? spawnSync(tool, ['--no-such-option'], { encoding: 'utf8', timeout: 5000 })
    : spawnSync('mono', [tool, '--no-such-option'], { encoding: 'utf8', timeout: 5000 });
  results.push(['参数写错时停下说明，不开始采集', mistyped.status === 2 && mistyped.stdout === '' && mistyped.stderr.includes('不认识的参数')]);

  await until('日志写明没找到 iPad', () => log.some((line) => line.includes('没找到 iPad')));
  ipad = 'app-closed';
  await until('日志写明 iPad 上的 App 没开', () => log.some((line) => line.includes('还没在等声音')));
  results.push(['没插数据线、App 没开时写明原因，继续等', true]);

  ipad = 'waiting';
  const first = await linked(1);
  await until('两路的状态都到了', () => statuses(first.frames).size === 2);
  results.push(['App 打开后自己接上，两路的状态都到了', true]);
  if (!fake) {
    await until('连麦者一路报出错', () => statuses(first.frames).get('caller')?.level === 'error');
    results.push(['没有开播软件时连麦者一路报出错', true]);
  }
  if (fake) {
    fake.speak();
    await until('连麦者一路有真的声音', () => loudest(first.frames) > 0.03);
    results.push([`假开播软件念话时，连麦者一路收到了声音（峰值 ${loudest(first.frames).toFixed(2)}）`, true]);
  }
  if (windows) {
    // 没有声卡的构建机上列不出程序，只查它不出错
    const list = spawnSync(tool, ['--list'], { encoding: 'utf8' });
    if (list.stdout) console.log(`  正在用声音的程序：\n${list.stdout}`);
    if (list.status !== 0) console.error(list.stderr);
    results.push(['列得出正在用声音的程序（--list）', list.status === 0 && (!fake || list.stdout.includes(fake.processName))]);
  }
  await sleep(4000);
  const elapsed = (Date.now() - first.at) / 1000;
  for (const speaker of ['连麦者', '律师'] as const) {
    const got = seconds(first.frames, speaker);
    results.push([`${speaker}一路的声音跟得上真实时间（${elapsed.toFixed(1)} 秒里收到 ${got.toFixed(1)} 秒）`, Math.abs(got - elapsed) < 1.5]);
  }

  first.socket.destroy();
  const second = await linked(2);
  await until('重连后两路的状态重新报了', () => statuses(second.frames).size === 2);
  results.push(['断开后自己重连，两路的状态重新报', true]);

  second.socket.write(Buffer.from([4, 0, 0, 0, 0]));
  await until('日志写明被顶替', () => log.some((line) => line.includes('另一个采集工具接上了')));
  // 比重连间隔（1 秒）长
  await sleep(2500);
  results.push(['被顶替后停下，不再重连', links.length === 2]);
} catch (error) {
  results.push([error instanceof Error ? error.message : String(error), false]);
}
results.push([wrong.length ? wrong.join('；') : '只连数据线上的 iPad，端口对', wrong.length === 0]);

fake?.stop();
capture.kill();
await new Promise((resolve) => (capture.exitCode !== null || capture.signalCode !== null ? resolve(null) : capture.once('exit', resolve)));
for (const { socket } of links) socket.destroy();
mux.close();
rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

console.log('\n采集工具送给 iPad 的自测：');
for (const [what, ok] of results) console.log(`  ${ok ? '✓' : '✗'} ${what}`);
const passed = results.every(([, ok]) => ok);
console.log(passed ? '通过' : '没通过，看上面 │ 开头的采集工具日志');
process.exit(passed ? 0 : 1);

function build(): string {
  if (windows) {
    const result = spawnSync('cmd', ['/c', `${captureDir}build.cmd`], { stdio: 'inherit' });
    if (result.status !== 0) process.exit(1);
    return `${captureDir}bin\\live-capture.exe`;
  }
  const out = join(dir, 'live-capture.exe');
  const sources = ['LiveCapture.cs', 'SoundingPrograms.cs', 'UsbLink.cs', 'WindowsAudio.cs'].map((name) => join(captureDir, name));
  const result = spawnSync('mcs', ['-langversion:5', `-out:${out}`, '-r:System.Management.dll', ...sources], { stdio: 'inherit' });
  if (result.status !== 0) {
    console.error('编不出采集工具：不在 Windows 上时要装 mono（mcs）。');
    process.exit(1);
  }
  return out;
}

async function linked(count: number) {
  await until(`第 ${count} 次接上`, () => links.length >= count);
  const link = links[count - 1];
  if (!link) throw new Error(`第 ${count} 次没接上`);
  return link;
}

/** 每一路最近一次的状态。 */
function statuses(frames: CaptureFrame[]) {
  return new Map(frames.flatMap((frame) => (frame.kind === 'status' ? [[frame.channel, frame.indicator] as const] : [])));
}

function seconds(frames: CaptureFrame[], speaker: string): number {
  return frames.reduce((sum, frame) => sum + (frame.kind === 'audio' && frame.speaker === speaker ? frame.samples.length : 0), 0) / SAMPLE_RATE;
}

function loudest(frames: CaptureFrame[]): number {
  let peak = 0;
  for (const frame of frames) {
    if (frame.kind !== 'audio' || frame.speaker !== '连麦者') continue;
    for (const sample of frame.samples) peak = Math.max(peak, Math.abs(sample));
  }
  return peak;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function until(what: string, check: () => boolean, waitSeconds = 20) {
  const deadline = Date.now() + waitSeconds * 1000;
  while (!check()) {
    if (capture.exitCode !== null) throw new Error(`采集工具提前退出了（退出码 ${capture.exitCode}），等的是：${what}`);
    if (Date.now() > deadline) throw new Error(`${waitSeconds} 秒内没等到：${what}`);
    await sleep(50);
  }
}
