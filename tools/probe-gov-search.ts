/**
 * 政府网站搜索的真实接口探测：用几条带地名的实务问题调 DeepSeek 搜索，
 * 列出每条结果的主机名，看限定政府网站域名后能不能命中地方政府的子域名。
 * 打印的是接口原始返回，不经本地的域名过滤。会联网并按次计费（每条查询一次搜索）。
 * 结果记在 docs/接口/DeepSeek搜索.md。
 *
 *   npm run probe:gov-search
 *   npm run probe:gov-search -- "问题总结" --save
 *
 * --save 只查给的那一句，照管线的请求去查：不带地域、条数和管线一样（SEARCH_COUNT），
 * 把请求和原始返回存成 tools/fixtures/deepseek-search.json。冒烟检查的假 DeepSeek 搜索回放它，
 * 替身模型的问题总结就是这一句，冒烟断言管线发出的请求和录下的一样。
 */
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { loadConfig } from '../src/config.ts';
import { postSearch, SEARCH_COUNT, searchQuery } from '../src/gov/deepseek.ts';
import { isRecord } from '../src/json.ts';
import type { Region } from '../src/region.ts';

/** 探测各地命中情况时每条取几条；录制时改用管线的 SEARCH_COUNT。 */
const SURVEY_COUNT = 10;
const PROBES: { query: string; region: Region }[] = [
  { query: '工伤认定需要什么材料', region: { province: '江苏省', city: '苏州市' } },
  { query: '社保缴费基数上下限', region: { province: '上海市', city: '上海市' } },
  { query: '劳动人事争议仲裁怎么申请', region: { province: '四川省', city: '成都市' } },
  { query: '丧葬补助金和供养亲属抚恤金标准', region: { province: '广东省', city: '深圳市' } },
];

const { values, positionals } = parseArgs({ allowPositionals: true, options: { save: { type: 'boolean', default: false } } });
if (values.save && positionals.length !== 1) throw new Error('--save 要给一句问题总结：npm run probe:gov-search -- "问题总结" --save');
if (!values.save && positionals.length) throw new Error('只有 --save 时才给问题总结');
const config = loadConfig();
const deepseek = config.backends.deepseek;
if (!deepseek?.apiKey) throw new Error('配置文件里缺少 backends.deepseek.apiKey');

const probes: { query: string; region: Region | null }[] = values.save ? [{ query: String(positionals[0]), region: null }] : PROBES;
const count = values.save ? SEARCH_COUNT : SURVEY_COUNT;
for (const probe of probes) {
  const query = searchQuery(probe, config.govSearch.domains);
  const started = Date.now();
  let raw: Record<string, unknown>;
  try {
    raw = await postSearch({ ...deepseek, fetch }, query, count);
  } catch (error) {
    console.log(`\n## ${query}\n${error instanceof Error ? error.message : String(error)}`);
    continue;
  }
  console.log(`\n## ${query}（${Date.now() - started} 毫秒）`);
  if (values.save) {
    const file = new URL('./fixtures/deepseek-search.json', import.meta.url);
    writeFileSync(file, `${JSON.stringify({ recordedAt: new Date().toISOString(), request: { query, count }, response: raw }, null, 2)}\n`);
    console.log(`已存：${file.pathname}`);
  }
  const results: unknown[] = Array.isArray(raw.results) ? raw.results : [];
  if (!results.length) console.log('（没有结果）');
  for (const item of results) {
    if (!isRecord(item)) continue;
    let host = '（链接认不出）';
    try {
      host = new URL(String(item.url)).hostname;
    } catch {
      // 保留默认的说明
    }
    console.log(`- ${host}  ${String(item.title)}  [${String(item.rerank_score)}]`);
  }
}
