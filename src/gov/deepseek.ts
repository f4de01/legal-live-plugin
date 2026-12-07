import { fetchRetryingConnect, type ConnectRetry } from '../connect.ts';
import { deepSeekUrl } from '../deepseek.ts';
import { isRecord, parseJsonObject } from '../json.ts';
import { regionName } from '../region.ts';
import type { GovPage, GovSearch, GovSearchRequest } from './search.ts';

export interface DeepSeekSearchOptions extends Pick<ConnectRetry, 'fetch' | 'onLog'> {
  apiKey: string;
  /** 限定的政府网站域名，如 ["gov.cn"]，来自配置文件。 */
  domains: string[];
  baseUrl?: string;
}

/** 接口规定 query 最多 128 个字符。 */
const MAX_QUERY = 128;
/** 一次取几条，接口默认 10、最多 50。探测工具录制时也用它，录下的请求才和管线发的一样。 */
export const SEARCH_COUNT = 5;

/**
 * DeepSeek Search（POST /v1/tools/search），独立的搜索接口，不是大模型的联网搜索。
 * 用 site: 运算符把查询限定在配置的域名内，多个域名用 OR 连接；返回里不在这些域名下的链接再在本地丢掉。
 * 接口细节和真实调用的结果见 docs/接口/DeepSeek搜索.md。
 */
export function createDeepSeekGovSearch(options: DeepSeekSearchOptions): GovSearch {
  return {
    async search(request: GovSearchRequest, signal?: AbortSignal) {
      const raw = await postSearch(options, searchQuery(request, options.domains), SEARCH_COUNT, signal);
      return parsePages(raw, options.domains);
    },
  };
}

/** 发一次搜索，返回接口的原始 JSON。探测工具也用它看未经域名过滤的结果。 */
export async function postSearch(
  { apiKey, baseUrl, fetch, onLog }: Pick<DeepSeekSearchOptions, 'apiKey' | 'baseUrl' | 'fetch' | 'onLog'>,
  query: string,
  count: number,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const response = await fetchRetryingConnect(deepSeekUrl(baseUrl, '/v1/tools/search'), {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ query, count }),
  }, { fetch, who: '政府网站搜索', onLog });
  const text = await response.text();
  if (!response.ok) throw new Error(`DeepSeek 搜索返回 ${response.status}：${text.slice(0, 300)}`);
  return parseJsonObject(text, 'DeepSeek 搜索的返回');
}

/** 地名、问题、site: 限定拼成一条查询；超长时截短问题，site: 限定保持完整。 */
export function searchQuery({ query, region }: GovSearchRequest, domains: readonly string[]): string {
  const sites = domains.map((domain) => `site:${domain}`).join(' OR ');
  const topic = [region ? regionName(region) : '', query.trim()].filter(Boolean).join(' ');
  const room = Math.max(0, MAX_QUERY - sites.length - 1);
  return `${[...topic].slice(0, room).join('')} ${sites}`.trim();
}

/** 链接的主机名等于某个限定域名，或是它的子域名。 */
function withinDomains(url: string, domains: readonly string[]): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return domains.some((domain) => {
    const d = domain.toLowerCase();
    return host === d || host.endsWith(`.${d}`);
  });
}

/** 认得出的结果照常用；缺标题、缺链接或不在限定域名内的那一条丢掉。 */
function parsePages(raw: Record<string, unknown>, domains: readonly string[]): GovPage[] {
  if (isRecord(raw.error)) throw new Error(`DeepSeek 搜索失败：${String(raw.error.message)}`);
  const results: unknown[] = Array.isArray(raw.results) ? raw.results : [];
  return results.flatMap((item): GovPage[] => {
    if (!isRecord(item)) return [];
    const title = typeof item.title === 'string' ? item.title.trim() : '';
    const url = typeof item.url === 'string' ? item.url.trim() : '';
    if (!title || !url || !withinDomains(url, domains)) return [];
    return [{ title, url, snippet: typeof item.snippet === 'string' ? item.snippet.trim() : '' }];
  });
}
