/**
 * 政府网站搜索的真实接口探测：用几条带地名的实务问题调 DeepSeek 搜索，
 * 列出每条结果的主机名，看限定政府网站域名后能不能命中地方政府的子域名。
 * 打印的是接口原始返回，不经本地的域名过滤。会联网并按次计费（每次查询一次搜索）。
 * 结果记在 docs/接口/DeepSeek搜索.md。
 *
 *   npm run probe:gov-search
 */
import { loadConfig } from '../src/config.ts';
import { searchQuery } from '../src/gov/deepseek.ts';
import { isRecord, parseJsonObject } from '../src/json.ts';
import type { Region } from '../src/pipeline/types.ts';

const PROBES: { query: string; region: Region }[] = [
  { query: '工伤认定需要什么材料', region: { province: '江苏省', city: '苏州市' } },
  { query: '社保缴费基数上下限', region: { province: '上海市', city: '上海市' } },
  { query: '劳动人事争议仲裁怎么申请', region: { province: '四川省', city: '成都市' } },
  { query: '丧葬补助金和供养亲属抚恤金标准', region: { province: '广东省', city: '深圳市' } },
];

const config = loadConfig();
const apiKey = config.backends.deepseek?.apiKey;
if (!apiKey) throw new Error('配置文件里缺少 backends.deepseek.apiKey');
const baseUrl = (config.backends.deepseek?.baseUrl ?? 'https://api.deepseek.com').replace(/\/$/, '');
const { domains } = config.govSearch;

for (const probe of PROBES) {
  const query = searchQuery(probe, domains);
  const started = Date.now();
  const response = await fetch(`${baseUrl}/v1/tools/search`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ query, count: 10 }),
  });
  const text = await response.text();
  console.log(`\n## ${query}（${response.status}，${Date.now() - started} 毫秒）`);
  if (!response.ok) {
    console.log(text.slice(0, 300));
    continue;
  }
  const results: unknown[] = (() => {
    const raw = parseJsonObject(text, 'DeepSeek 搜索的返回');
    return Array.isArray(raw.results) ? raw.results : [];
  })();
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
