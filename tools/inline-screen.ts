import { readFileSync } from 'node:fs';

const screenFile = (name: string) => readFileSync(new URL(`../src/screen/${name}`, import.meta.url), 'utf8');

/**
 * 副屏网页连同脚本拼成一份单独的 HTML（预览和演示用）。file:// 下的网页不能 import 别的模块，
 * 所以把 screen.js 和它 import 的本地模块拼成一段内嵌脚本。standIn 是先跑的脚本，在里面放替身 EventSource。
 */
export function inlineScreen(standIn: string): string {
  const page = screenFile('index.html');
  const tag = '<script type="module" src="./screen.js"></script>';
  if (!page.includes(tag)) throw new Error('副屏网页里找不到 screen.js 的 script 标签，拼网页的脚本要跟着改');
  const imports = /^import \{[^}]*\} from '\.\/([^']+)';\n/gm;
  const screenScript = screenFile('screen.js');
  const inlined = [
    ...[...screenScript.matchAll(imports)].map((m) => screenFile(m[1] ?? '').replace(/^export /gm, '')),
    screenScript.replace(imports, ''),
  ].join('\n');
  // 用函数当替换值：脚本里的 $& 之类不当成替换记号
  return page.replace(tag, () => `<script>\n${standIn}\n</script>\n<script type="module">\n${inlined}\n</script>`);
}
