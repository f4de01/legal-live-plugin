import { fetchRetryingConnect } from '../connect.ts';
import { isRecord, parseJsonObject } from '../json.ts';
import type { LlmBackend, LlmRequest } from './backend.ts';

export interface DeepSeekOptions {
  apiKey: string;
  model: string;
  baseUrl?: string;
  /** 连接没建起来、重试成功时打的那一行，默认打到终端。 */
  onLog?: (line: string) => void;
}

/**
 * 开播前自检用：取一次模型列表（GET /models，不花钱，顺便验 Key）。不重试：自检要看的正是连不连得上。
 * 带 Connection: close，下一次自检新建连接，每次都量到建加密连接的时间（代理出问题时慢、断的就是这一步）。
 */
export async function selfCheckDeepSeek({ apiKey, baseUrl = 'https://api.deepseek.com' }: Pick<DeepSeekOptions, 'apiKey' | 'baseUrl'>, signal: AbortSignal): Promise<void> {
  const response = await fetch(`${baseUrl.replace(/\/$/, '')}/models`, {
    signal,
    headers: { Authorization: `Bearer ${apiKey}`, Connection: 'close' },
  });
  const detail = await response.text();
  if (!response.ok) throw new Error(`DeepSeek 返回 ${response.status}：${detail.slice(0, 300)}`);
}

/** DeepSeek Chat Completions：关闭思考，流式输出（SSE）。 */
export function createDeepSeekBackend({ apiKey, model, baseUrl = 'https://api.deepseek.com', onLog }: DeepSeekOptions): LlmBackend {
  return {
    async *stream(request: LlmRequest, signal?: AbortSignal) {
      // signal 触发时 fetch 中止，正在读的流也随之出错结束。
      // 只在拿到响应之前重试（连接没建起来）；流式输出开始之后断的不重试
      const response = await fetchRetryingConnect(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: request.system },
            { role: 'user', content: request.user },
          ],
          thinking: { type: 'disabled' },
          stream: true,
          ...(request.json ? { response_format: { type: 'json_object' } } : {}),
        }),
      }, { who: '大模型后端', onLog });
      if (!response.ok || !response.body) {
        const detail = await response.text().catch(() => '');
        throw new Error(`DeepSeek 返回 ${response.status}：${detail.slice(0, 300)}`);
      }

      const decoder = new TextDecoder();
      let buffer = '';
      for await (const bytes of response.body) {
        buffer += decoder.decode(bytes, { stream: true });
        let newline: number;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          const event = readSseLine(line);
          if (event === 'done') return;
          if (event) yield event;
        }
      }
      // 最后一行可能没有换行符
      const event = readSseLine(buffer + decoder.decode());
      if (event && event !== 'done') yield event;
    },
  };
}

/** 读一行 SSE：返回这一行带来的文字，流结束返回 'done'，没有文字返回 null。 */
function readSseLine(rawLine: string): string | 'done' | null {
  const line = rawLine.trim();
  if (!line.startsWith('data:')) return null;
  const data = line.slice('data:'.length).trim();
  if (data === '[DONE]') return 'done';
  const chunk = parseJsonObject(data, 'DeepSeek 流式返回的一行');
  const choice: unknown = Array.isArray(chunk.choices) ? chunk.choices[0] : undefined;
  const delta = isRecord(choice) && isRecord(choice.delta) ? choice.delta : undefined;
  return typeof delta?.content === 'string' && delta.content ? delta.content : null;
}
