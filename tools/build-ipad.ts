/**
 * 打给 iPad 用的核心包（ADR-0003）：核心（src/core.ts 和它引到的模块）打成一个浏览器里能跑的 ES 模块 core.js，
 * 副屏网页放进 screen/，其中收事件、发动作的通道换成页内直连核心的版本（src/ipad/transport.ts）。
 * iPad 的 WebView 装上它们，配 Swift 外壳实现的宿主（src/host.ts）。
 *
 *   npm run build:ipad            写进 dist/ipad/
 *
 * 按浏览器打包：核心里一旦引了 node:fs 这类 Node 独有的模块，这里就打不出来。
 */
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build, type BuildOptions, type Plugin } from 'esbuild';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
/** iPadOS 16 是最低系统（#77），WebView 跟着系统的 Safari。 */
const TARGET = 'safari16';
/** 原样放进去的副屏网页：只要副屏本身，快捷键配置页是电脑上的事；transport.js 另打。 */
const SCREEN_FILES = ['index.html', 'screen.js', 'key-rules.js', 'transcript.js'];

/** 副屏通道引的核心不再打一遍，从 ../core.js 取，WebView 里只有一份核心。 */
const coreFromBundle: Plugin = {
  name: 'core-from-bundle',
  setup(plugin) {
    plugin.onResolve({ filter: /\/core\.ts$/ }, () => ({ path: '../core.js', external: true }));
  },
};

/**
 * iPad 上回放用的剧本：scenarios/ 里的每一段合进一个 scenarios.json（[{ name, text }]，name 是不带 .txt 的文件名）。
 * 不原样放文件：剧本的文件名是中文，AltStore 解包写盘时报 NSCocoaErrorDomain 512（#80），包里的文件名只用 ASCII。
 */
function bundledScenarios(): { name: string; text: string }[] {
  const dir = join(ROOT, 'scenarios');
  return readdirSync(dir)
    .filter((file) => file.endsWith('.txt'))
    .sort()
    .map((file) => ({ name: file.slice(0, -'.txt'.length), text: readFileSync(join(dir, file), 'utf8') }));
}

/** 打出来的包，返回打进 .js 的每个源文件（相对仓库根目录）。 */
export async function buildIpadCore(outDir: string): Promise<{ inputs: string[] }> {
  const common: BuildOptions = { bundle: true, format: 'esm', platform: 'browser', target: TARGET, metafile: true, logLevel: 'silent', absWorkingDir: ROOT };
  const screenDir = join(outDir, 'screen');
  const results = await Promise.all([
    build({ ...common, entryPoints: [join(ROOT, 'src/core.ts')], outfile: join(outDir, 'core.js') }),
    build({ ...common, entryPoints: [join(ROOT, 'src/ipad/transport.ts')], outfile: join(screenDir, 'transport.js'), plugins: [coreFromBundle] }),
  ]);
  mkdirSync(screenDir, { recursive: true });
  for (const name of SCREEN_FILES) copyFileSync(join(ROOT, 'src/screen', name), join(screenDir, name));
  writeFileSync(join(outDir, 'scenarios.json'), JSON.stringify(bundledScenarios()));
  return { inputs: [...new Set(results.flatMap((result) => Object.keys(result.metafile?.inputs ?? {})))] };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const outDir = join(ROOT, 'dist/ipad');
  const { inputs } = await buildIpadCore(outDir);
  console.log(`核心包写进 ${outDir}（来自 ${inputs.length} 个源文件，副屏网页在 screen/）`);
}
