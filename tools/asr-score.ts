/**
 * 语音识别打分：照着剧本录的录音跑过 npm run listen -- ... --out 识别结果.txt 之后，拿识别结果对照剧本原文，
 * 打印错字率（分说话人）和法律术语的识别情况（术语取热词表）。
 *
 *   npm run asr:score -- scenarios/劳动-口头辞退.txt 识别结果.txt [--hotwords asr/热词-法律术语.txt]
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parseHotwords } from '../src/asr/hotwords.ts';
import { scoreTranscript, type CerScore } from '../src/asr/score.ts';
import { parseScript } from '../src/script/parse.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { hotwords: { type: 'string', default: fileURLToPath(new URL('../asr/热词-法律术语.txt', import.meta.url)) } },
});
const [referencePath, hypothesisPath] = positionals;
if (!referencePath || !hypothesisPath) {
  console.error('用法：npm run asr:score -- <剧本> <识别结果> [--hotwords 热词表]');
  process.exit(1);
}

const score = scoreTranscript(
  parseScript(readFileSync(referencePath, 'utf8'), referencePath),
  parseScript(readFileSync(hypothesisPath, 'utf8'), hypothesisPath),
  parseHotwords(readFileSync(values.hotwords, 'utf8')),
);

const line = (label: string, s: CerScore) => `${label}：错字率 ${(s.cer * 100).toFixed(1)}%（${s.errors} / ${s.refChars} 字）`;
console.log(`剧本 ${referencePath} ↔ 识别结果 ${hypothesisPath}`);
console.log(line('全部', score.overall));
console.log(line('连麦者', score.bySpeaker.连麦者));
console.log(line('律师', score.bySpeaker.律师));
const expected = score.terms.reduce((sum, t) => sum + t.expected, 0);
const recognized = score.terms.reduce((sum, t) => sum + t.recognized, 0);
console.log(`法律术语：剧本里 ${score.terms.length} 个术语共出现 ${expected} 次，认对 ${recognized} 次（${expected ? ((recognized / expected) * 100).toFixed(1) : '—'}%）`);
for (const t of score.terms) console.log(`  ${t.recognized === t.expected ? '✓' : '✗'} ${t.term}：${t.recognized} / ${t.expected}`);
