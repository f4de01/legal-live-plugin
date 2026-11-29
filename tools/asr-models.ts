/**
 * 下载语音识别模型到仓库根目录的 models/（不进仓库）：config.example.json 里 asr 用的两个模型。
 * 已经下好的跳过。模型来自 sherpa-onnx 的发布页，选型理由见 docs/语音识别.md。
 *
 *   npm run asr:models
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MODELS = [
  'sherpa-onnx-streaming-zipformer-zh-int8-2025-06-30',
  'sherpa-onnx-x-asr-zipformer-transducer-zh-en-punct-int8-2026-06-03',
];
const RELEASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models';
const dir = fileURLToPath(new URL('../models/', import.meta.url));
mkdirSync(dir, { recursive: true });

for (const name of MODELS) {
  if (existsSync(join(dir, name))) {
    console.log(`已有 ${name}，跳过`);
    continue;
  }
  const archive = `${name}.tar.bz2`;
  console.log(`下载 ${name} …`);
  const response = await fetch(`${RELEASE}/${archive}`);
  if (!response.ok) throw new Error(`下载 ${name} 失败：HTTP ${response.status}`);
  writeFileSync(join(dir, archive), Buffer.from(await response.arrayBuffer()));
  try {
    // Windows 10 以上和 macOS 都自带 tar，认得 bz2。在模型目录里用相对文件名解压：
    // Git Bash 里的 tar 是 GNU tar，会把「D:\…」这样的路径当成远程主机（实测）
    execFileSync('tar', ['xjf', archive], { cwd: dir, stdio: 'inherit' });
  } finally {
    rmSync(join(dir, archive));
  }
  console.log(`  解压到 ${join(dir, name)}`);
}
