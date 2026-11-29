/**
 * 法规检索的真实接口探测：用本机配置调一次法睿，列出解析出的每条法规（名称、条号、时效、效力级别、条文开头）。
 * 会联网，扣一次检索的积分。结果记在 docs/接口/通义法睿.md。
 *
 *   npm run probe:law-search [-- "检索词"] [--case-type 案由] [--raw] [--save]
 *
 * --case-type 拼在检索词前面的案由，默认「劳动争议」，给空字符串就不拼
 * --raw  另外打印原始返回（长字符串截短），看真实字段长什么样
 * --save 把这次的请求体和原始返回存成 tools/fixtures/farui-law-search.json，冒烟检查的假法睿就用它。
 *        请求体里没有 API Key；存之前看一眼内容，返回里不该有账号信息
 */
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { loadConfig } from '../src/config.ts';
import { lawSearchBody, parseLawResult, postLawSearch } from '../src/law/farui.ts';

const FIXTURE = new URL('./fixtures/farui-law-search.json', import.meta.url);

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    raw: { type: 'boolean', default: false },
    save: { type: 'boolean', default: false },
    'case-type': { type: 'string', default: '劳动争议' },
  },
});
const query = positionals[0] ?? '违法解除劳动合同 赔偿金';
const caseType = values['case-type'].trim();

const farui = loadConfig().backends.farui;
if (!farui?.apiKey) throw new Error('配置文件里缺少 backends.farui.apiKey，先跑 bash scripts/setup-farui.sh');

const body = lawSearchBody({ query, keywords: caseType ? [caseType] : [], region: null });
console.log(`检索问题：${String(body.query)}`);
const started = Date.now();
let raw: Record<string, unknown>;
try {
  raw = await postLawSearch(farui, body);
} catch (error) {
  console.log(`法规检索失败，${Date.now() - started} 毫秒：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
const elapsed = Date.now() - started;

if (values.raw) {
  const short = (_key: string, value: unknown) => (typeof value === 'string' && value.length > 120 ? `${value.slice(0, 120)}…` : value);
  console.log('原始返回（长字符串截短）：');
  console.log(JSON.stringify(raw, short, 2));
}
if (values.save) {
  writeFileSync(FIXTURE, `${JSON.stringify({ recordedAt: new Date().toISOString(), request: body, response: raw }, null, 2)}\n`);
  console.log(`已存：${FIXTURE.pathname}`);
}

try {
  const statutes = parseLawResult(raw);
  console.log(`法规检索成功，${elapsed} 毫秒，解析出 ${statutes.length} 条：`);
  for (const s of statutes) {
    console.log(`- ${s.lawName}｜条号「${s.article}」｜时效「${s.validity}」${s.inForce ? '' : '（按失效处理）'}｜级别「${s.level}」`);
    console.log(`  ${s.text.slice(0, 60).replace(/\s+/g, ' ')}…`);
  }
} catch (error) {
  console.log(`返回解析失败：${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
