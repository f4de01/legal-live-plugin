/**
 * C# 编译检查：把 Windows 采集工具（capture/windows/）和检查点 1W 的验证工具编到临时目录，编不过就退出码 1。
 * 两个工具共用 capture/windows/WindowsAudio.cs，改一边容易把另一边改坏；npm run check 里跑。
 * 用 Windows 自带的 .NET Framework C# 编译器，和 build.cmd、verify-capture.cmd 的编法一致。不在 Windows 上时跳过。
 *
 *   npm run csharp:check
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32') {
  console.log('C# 编译检查：不在 Windows 上，跳过（采集工具和检查点 1W 的验证工具只在 Windows 上编）。');
  process.exit(0);
}

const root = fileURLToPath(new URL('../', import.meta.url));
const shared = join(root, 'capture/windows/WindowsAudio.cs');
const tools = [
  { name: 'live-capture', sources: [...['LiveCapture.cs', 'SoundingPrograms.cs', 'UsbLink.cs'].map((name) => join(root, 'capture/windows', name)), shared] },
  { name: 'verify-capture', sources: [join(root, 'checkpoints/01W-采集验证/VerifyCapture.cs'), shared] },
];

const windir = process.env.WINDIR ?? 'C:\\Windows';
const csc = ['Framework64', 'Framework'].map((dir) => join(windir, 'Microsoft.NET', dir, 'v4.0.30319', 'csc.exe')).find(existsSync);
if (!csc) {
  console.error(`C# 编译检查：找不到 .NET Framework 4.x 的 C# 编译器（${windir}\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe）。`);
  process.exit(1);
}

const out = mkdtempSync(join(tmpdir(), 'csharp-check-'));
let failed = false;
try {
  for (const tool of tools) {
    // 参数直接交给 csc，不经过 shell：中文路径经 Git Bash 会被弄乱
    const result = spawnSync(
      csc,
      ['/nologo', '/codepage:65001', '/utf8output', '/warnaserror+', `/out:${join(out, `${tool.name}.exe`)}`, '/r:System.Management.dll', ...tool.sources],
      { encoding: 'utf8' },
    );
    if (result.status !== 0) {
      failed = true;
      console.error(`C# 编译检查：${tool.name} 编不过：\n${result.stdout}${result.stderr}`);
    }
  }
} finally {
  rmSync(out, { recursive: true, force: true });
}
if (failed) process.exit(1);
console.log(`C# 编译检查通过：${tools.map((tool) => tool.name).join('、')}`);
