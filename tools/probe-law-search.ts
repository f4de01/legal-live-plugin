/**
 * 法律检索的真实接口探测：用本机配置调一次法规检索，列出返回的每条法规（名称、条号、时效、效力级别、条文开头）。
 * 会联网，扣一次检索的费用或积分。结果记在 docs/接口/通义法睿.md。
 *
 *   npm run probe:law-search [-- "检索问题"]
 */
import { loadConfig } from '../src/config.ts';
import { createLawSearch } from '../src/law/create.ts';

const query = process.argv[2] ?? '公司口头辞退员工，没有给理由，员工能要求什么赔偿';
const started = Date.now();
try {
  const statutes = await createLawSearch(loadConfig()).search({ query, keywords: ['劳动争议'], region: null });
  console.log(`法规检索成功，${Date.now() - started} 毫秒，返回 ${statutes.length} 条：`);
  for (const s of statutes) {
    console.log(`- ${s.lawName}｜条号「${s.article}」｜时效「${s.validity}」${s.inForce ? '' : '（按失效处理）'}｜级别「${s.level}」`);
    console.log(`  ${s.text.slice(0, 60).replace(/\s+/g, ' ')}…`);
  }
} catch (error) {
  console.log(`法规检索失败，${Date.now() - started} 毫秒：${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
