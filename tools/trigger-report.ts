/**
 * 触发规则报告：逐句列出剧本里连麦者的每句话会不会触发重新总结和检索。
 * 只跑本机的触发规则（src/pipeline/trigger.ts），不调大模型、不联网。改触发规则或写新剧本后用它核对。
 *
 *   npm run trigger:report -- scenarios/*.txt
 */
import { readFileSync } from 'node:fs';
import { isSubstantive } from '../src/pipeline/trigger.ts';
import { parseScript } from '../src/script/parse.ts';

const files = process.argv.slice(2);
if (!files.length) {
  console.error('用法：npm run trigger:report -- <剧本文件>...');
  process.exit(1);
}

for (const file of files) {
  console.log(`== ${file}`);
  const segments = parseScript(readFileSync(file, 'utf8'), file);
  segments.forEach((segment, i) => {
    if (segment.speaker === '律师') {
      console.log(`       律师：${segment.text}`);
      return;
    }
    const verdict = isSubstantive(segments.slice(0, i + 1)) ? '触发' : '跳过';
    console.log(`  ${verdict} 连麦者：${segment.text}`);
  });
}
