/**
 * DeepSeek 账号的共用部分：大模型后端（llm/deepseek.ts）和政府网站搜索（gov/deepseek.ts）都用配置里 backends.deepseek
 * 的同一个地址和 Key，接口地址的拼法和开播前自检放在这里。
 */
import type { Fetch } from './host.ts';

const DEFAULT_BASE_URL = 'https://api.deepseek.com';

/** 某个接口的完整地址：baseUrl 没给时用官方地址，末尾的斜杠去掉再接 path（path 以斜杠开头）。 */
export function deepSeekUrl(baseUrl: string | undefined, path: string): string {
  return `${(baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, '')}${path}`;
}

/**
 * 开播前自检用：取一次模型列表（GET /models，不花钱，顺便验 Key）。不重试：自检要看的正是连不连得上。
 * 带 Connection: close，下一次自检新建连接，每次都量到建加密连接的时间（代理出问题时慢、断的就是这一步）。
 * 同一个地址和 Key 也是政府网站搜索在用的，它的结果同时替政府网站搜索作证（见 self-check.ts）。
 */
export async function selfCheckDeepSeek(
  { apiKey, baseUrl, fetch }: { apiKey: string; baseUrl?: string; fetch: Fetch },
  signal: AbortSignal,
): Promise<void> {
  const response = await fetch(deepSeekUrl(baseUrl, '/models'), {
    signal,
    headers: { Authorization: `Bearer ${apiKey}`, Connection: 'close' },
  });
  const detail = await response.text();
  if (!response.ok) throw new Error(`DeepSeek 返回 ${response.status}：${detail.slice(0, 300)}`);
}
