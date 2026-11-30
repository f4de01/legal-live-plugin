/**
 * 采集小工具的替身：照 src/capture/capture.ts 写明的帧格式往标准输出写两路音频和状态。
 *
 *   node fake-capture.mjs <剧本 JSON 文件>
 *
 * 剧本是一个数组，第 n 次启动照第 n 项跑（启动次数记在剧本旁边的 .runs 文件里，测采集中断后重启用）；
 * 每项是一串动作：{ audio: 'caller'|'lawyer', samples: number[] }、{ status: {...} }、{ raw: number[] }（原样写字节）、
 * { stderr: string }、{ wait: 毫秒 }、{ exit: 退出码 }。跑完没有 exit 的，一直挂着等被关掉。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const scriptPath = process.argv[2];
const runsPath = `${scriptPath}.runs`;
const run = existsSync(runsPath) ? Number(readFileSync(runsPath, 'utf8')) : 0;
writeFileSync(runsPath, String(run + 1));
const runs = JSON.parse(readFileSync(scriptPath, 'utf8'));
const actions = runs[Math.min(run, runs.length - 1)];

function frame(kind, payload) {
  const header = Buffer.alloc(5);
  header.writeUInt8(kind, 0);
  header.writeUInt32LE(payload.length, 1);
  return Buffer.concat([header, payload]);
}

for (const action of actions) {
  if (action.audio) {
    const pcm = Buffer.alloc(action.samples.length * 2);
    action.samples.forEach((s, i) => pcm.writeInt16LE(s, i * 2));
    process.stdout.write(frame(action.audio === 'caller' ? 1 : 2, pcm));
  } else if (action.status) {
    process.stdout.write(frame(3, Buffer.from(JSON.stringify(action.status), 'utf8')));
  } else if (action.raw) {
    process.stdout.write(Buffer.from(action.raw));
  } else if (action.stderr) {
    process.stderr.write(`${action.stderr}\n`);
  } else if (action.wait) {
    await new Promise((resolve) => setTimeout(resolve, action.wait));
  } else if (action.exit !== undefined) {
    process.stdout.end(() => process.exit(action.exit));
    await new Promise(() => {});
  }
}
setInterval(() => {}, 1 << 30);
