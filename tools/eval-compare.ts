/**
 * 两次评测结果并排比较，换模型、换后端、改提示词之后用。输出 Markdown，整套和每段剧本各一张表。
 * 两次的剧本不同（如只重跑了几段）时只比两边都有的剧本，整套按这几段重算，只有一边有的在开头列名字。
 *
 *   npm run eval:compare -- <前一次的结果.json> <后一次的结果.json> [--out 对比.md]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { compareRuns } from '../src/eval/compare.ts';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: 'string' } } });
const [before, after] = positionals;
if (!before || !after) {
  console.error('用法：npm run eval:compare -- <前一次的结果.json> <后一次的结果.json> [--out 对比.md]');
  process.exit(1);
}
const read = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));
const table = compareRuns(read(before), read(after));
if (values.out) {
  writeFileSync(values.out, table);
  console.log(`写到 ${values.out}`);
} else {
  console.log(table);
}
