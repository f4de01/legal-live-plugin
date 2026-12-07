/**
 * 打给 iPad 用的核心包（ADR-0003）：核心（src/core.ts 和它引到的模块）打成一个浏览器里能跑的 ES 模块 core.js，
 * 副屏网页原样放进 screen/。iPad 的 WebView 装上它们，配 Swift 外壳实现的宿主（src/host.ts）。
 *
 *   npm run build:ipad            写进 dist/ipad/
 *
 * 按浏览器打包：核心里一旦引了 node:fs 这类 Node 独有的模块，这里就打不出来。
 */
import { copyFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build, type Metafile } from 'esbuild';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
/** iPadOS 16 是最低系统（#77），WebView 跟着系统的 Safari。 */
const TARGET = 'safari16';
/** 副屏网页：只要副屏本身，快捷键配置页是电脑上的事。 */
const SCREEN_FILES = ['index.html', 'screen.js', 'key-rules.js', 'transcript.js'];

export interface IpadBundle {
  /** core.js 的完整路径。 */
  core: string;
  /** 打进 core.js 的每个源文件，相对仓库根目录。 */
  inputs: string[];
}

export async function buildIpadCore(outDir: string): Promise<IpadBundle> {
  const core = join(outDir, 'core.js');
  const result = await build({
    entryPoints: [join(ROOT, 'src/core.ts')],
    outfile: core,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: TARGET,
    metafile: true,
    logLevel: 'silent',
    absWorkingDir: ROOT,
  });
  const screenDir = join(outDir, 'screen');
  mkdirSync(screenDir, { recursive: true });
  for (const name of SCREEN_FILES) copyFileSync(join(ROOT, 'src/screen', name), join(screenDir, name));
  return { core, inputs: inputsOf(result.metafile) };
}

function inputsOf(metafile: Metafile): string[] {
  return Object.keys(metafile.inputs);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const outDir = join(ROOT, 'dist/ipad');
  const { inputs } = await buildIpadCore(outDir);
  console.log(`核心包写进 ${outDir}（core.js 来自 ${inputs.length} 个源文件，副屏网页在 screen/）`);
}
