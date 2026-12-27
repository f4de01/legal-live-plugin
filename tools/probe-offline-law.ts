/**
 * 离线法条库探测：不联网、不花钱。
 *
 *   npm run probe:offline-law -- [--db data/laws.db] "检索词" ["检索词" …] [--province 江苏省 [--city 苏州市]]
 *
 * 每组列出查到的前几条（和副屏一样，全国性规定在前、当地规定在后），以及查到了剧本预期里的哪几条。
 */
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { createOfflineLawSearch } from '../src/law/offline.ts';
import { checkExpectedStatute, parseExpectations, type ExpectedStatute } from '../src/script/expectations.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { db: { type: 'string', default: 'data/laws.db' }, province: { type: 'string' }, city: { type: 'string' } },
});
if (positionals.length === 0) {
  console.error('用法：npm run probe:offline-law -- [--db data/laws.db] "检索词" … [--province 江苏省 [--city 苏州市]]');
  process.exit(1);
}
const region = values.province || values.city ? { province: values.province ?? '', city: values.city ?? '' } : null;
const expected = new Map<string, ExpectedStatute>(
  readdirSync('scenarios')
    .filter((file) => file.endsWith('.txt'))
    .flatMap((file) => parseExpectations(readFileSync(`scenarios/${file}`, 'utf8'), file).statutes)
    .map((statute) => [`《${statute.lawName}》${statute.article}`, statute]),
);
const law = createOfflineLawSearch(new DatabaseSync(values.db, { readOnly: true }));

for (const query of positionals) {
  const started = performance.now();
  const statutes = await law.search({ query, region });
  console.log(`\n「${query}」 ${statutes.length} 条，${Math.round(performance.now() - started)} 毫秒`);
  const isLocal = (level: string) => level.startsWith('地方');
  for (const s of [...statutes.filter((x) => !isLocal(x.level)).slice(0, 5), ...statutes.filter((x) => isLocal(x.level)).slice(0, 5)]) {
    console.log(`  ${s.level}  ${s.lawName}${s.article}  ${s.validity}`);
  }
  const hits = [...expected].filter(([, statute]) => checkExpectedStatute(statute, statutes).verdict === 'ok').map(([name]) => name);
  console.log(`  剧本预期里的：${hits.join('；') || '无'}`);
}
