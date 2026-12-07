/**
 * 法规检索的真实接口探测：用本机配置调法睿。会联网，每次检索扣 10 积分。结果记在 docs/接口/通义法睿.md。
 *
 *   npm run probe:law-search [-- "检索词" ["检索词" …]] [--province 江苏省 [--city 苏州市]] [--raw] [--save]
 *
 * 给一组检索词：列出解析出的每条法规（名称、条号、时效、效力级别、条文开头）。
 * 给几组检索词：依次检索，每组一行，只列副屏会上屏的（按地域筛掉不属于当地的地方规定），用来比较检索词。
 * --province / --city 按这个地域检索，和管线识别出地域后一样；不给时按「全国」。直辖市只给 --province 上海市。
 *   同一检索问题前后两次结果可能不同，比较时同一组可以写两遍。检索问题和管线一样不另拼案由，要比较拼案由的效果就写进检索词里。
 *
 * --local-levels yes|no  效力级别筛选带不带地方性法规、地方政府规章；不给时照检索的默认（#51 比较用）
 * --page-size N  每页几条（1～50）；不给时照检索的默认
 * 每次检索前打印北京时间：站点「个人用量明细」按分钟合计积分，拿它对时间。
 *
 * --raw  另外打印原始返回（长字符串截短），看真实字段长什么样；只能给一组检索词
 * --save 把这次的请求体和原始返回存成 tools/fixtures/farui-law-search.json，冒烟检查的假法睿就用它；只能给一组检索词。
 *        请求体里没有 API Key；存之前看一眼内容，返回里不该有账号信息
 */
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { loadConfig } from '../src/config.ts';
import { lawSearchBody, parseLawResult, postLawSearch } from '../src/law/farui.ts';
import { appliesIn } from '../src/pipeline/region.ts';
import type { Region } from '../src/region.ts';

const FIXTURE = new URL('./fixtures/farui-law-search.json', import.meta.url);

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    raw: { type: 'boolean', default: false },
    save: { type: 'boolean', default: false },
    province: { type: 'string' },
    city: { type: 'string' },
    'local-levels': { type: 'string' },
    'page-size': { type: 'string' },
  },
});
const localLevels = values['local-levels'] === undefined ? undefined : values['local-levels'] === 'yes';
if (values['local-levels'] !== undefined && !['yes', 'no'].includes(values['local-levels'])) {
  console.error('--local-levels 只认 yes 或 no');
  process.exit(1);
}
const pageSize = values['page-size'] === undefined ? undefined : Number(values['page-size']);
if (pageSize !== undefined && !(Number.isInteger(pageSize) && pageSize >= 1 && pageSize <= 50)) {
  console.error('--page-size 要 1 到 50 的整数');
  process.exit(1);
}
const region: Region | null = values.province ? { province: values.province, city: values.city ?? '' } : null;
const queries = positionals.length ? positionals : ['违法解除劳动合同 赔偿金'];
if (queries.length > 1 && (values.raw || values.save)) {
  console.error('--raw 和 --save 只能配一组检索词');
  process.exit(1);
}

const farui = loadConfig().backends.farui;
if (!farui?.apiKey) throw new Error('配置文件里缺少 backends.farui.apiKey，先跑 bash scripts/setup-farui.sh');

for (const query of queries) {
  const body = lawSearchBody({ query, region }, { localLevels, pageSize });
  const started = Date.now();
  console.log(`北京时间 ${new Date(started + 8 * 3600_000).toISOString().slice(11, 19)} 发出`);
  let raw: Record<string, unknown>;
  try {
    raw = await postLawSearch({ ...farui, fetch }, body);
  } catch (error) {
    console.log(`「${String(body.query)}」检索失败，${Date.now() - started} 毫秒：${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    continue;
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

  let statutes;
  try {
    statutes = parseLawResult(raw);
  } catch (error) {
    console.log(`「${String(body.query)}」返回解析失败：${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    continue;
  }

  if (queries.length > 1) {
    const shown = statutes.filter((s) => appliesIn(s, region)).map((s) => `${s.lawName}${s.article}${s.inForce ? '' : `（${s.validity}）`}`);
    console.log(`「${String(body.query)}」${elapsed} 毫秒，解析出 ${statutes.length} 条，上屏 ${shown.length} 条：${shown.join('；') || '无'}`);
    continue;
  }
  console.log(`检索问题：${String(body.query)}`);
  console.log(`法规检索成功，${elapsed} 毫秒，解析出 ${statutes.length} 条：`);
  for (const s of statutes) {
    console.log(`- ${s.lawName}｜条号「${s.article}」｜时效「${s.validity}」${s.inForce ? '' : '（按失效处理）'}｜级别「${s.level}」`);
    console.log(`  ${s.text.slice(0, 60).replace(/\s+/g, ' ')}…`);
  }
}
