/**
 * 政府网站搜索的真实接口探测：用几条带地名的实务问题调 DeepSeek 搜索，
 * 列出每条结果的主机名，看限定政府网站域名后能不能命中地方政府的子域名。
 * 打印的是接口原始返回，不经本地的域名过滤。会联网并按次计费（每条查询一次搜索）。
 * 结果记在 docs/接口/DeepSeek搜索.md。
 *
 *   npm run probe:gov-search [-- --save]
 *
 * --save 只查第一条，把请求和原始返回存成 tools/fixtures/deepseek-search.json，冒烟检查的假 DeepSeek 搜索就用它
 */
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { loadConfig } from '../src/config.ts';
import { postSearch, searchQuery } from '../src/gov/deepseek.ts';
import { isRecord } from '../src/json.ts';
import type { Region } from '../src/region.ts';

const PROBES: { query: string; region: Region }[] = [
  { query: '工伤认定需要什么材料', region: { province: '江苏省', city: '苏州市' } },
  { query: '社保缴费基数上下限', region: { province: '上海市', city: '上海市' } },
  { query: '劳动人事争议仲裁怎么申请', region: { province: '四川省', city: '成都市' } },
  { query: '丧葬补助金和供养亲属抚恤金标准', region: { province: '广东省', city: '深圳市' } },
];

const { values } = parseArgs({ options: { save: { type: 'boolean', default: false } } });
const config = loadConfig();
const deepseek = config.backends.deepseek;
if (!deepseek?.apiKey) throw new Error('配置文件里缺少 backends.deepseek.apiKey');

for (const probe of values.save ? PROBES.slice(0, 1) : PROBES) {
  const query = searchQuery(probe, config.govSearch.domains);
  const started = Date.now();
  let raw: Record<string, unknown>;
  try {
    raw = await postSearch(deepseek, query, 10);
  } catch (error) {
    console.log(`\n## ${query}\n${error instanceof Error ? error.message : String(error)}`);
    continue;
  }
  console.log(`\n## ${query}（${Date.now() - started} 毫秒）`);
  if (values.save) {
    const file = new URL('./fixtures/deepseek-search.json', import.meta.url);
    writeFileSync(file, `${JSON.stringify({ recordedAt: new Date().toISOString(), request: { query, count: 10 }, response: raw }, null, 2)}\n`);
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
