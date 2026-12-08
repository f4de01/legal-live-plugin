import { fetchRetryingConnect, type ConnectRetry } from '../connect.ts';
import { deepSeekUrl } from '../deepseek.ts';
import { isRecord, parseJsonObject } from '../json.ts';
import type { LlmBackend, LlmRequest } from './backend.ts';

export interface DeepSeekOptions extends Pick<ConnectRetry, 'fetch' | 'onLog'> {
  apiKey: string;
  model: string;
  baseUrl?: string;
}

/** DeepSeek Chat Completions：关闭思考，流式输出（SSE）。 */
export function createDeepSeekBackend({ apiKey, model, baseUrl, fetch, onLog }: DeepSeekOptions): LlmBackend {
  return {
    async *stream(request: LlmRequest, signal?: AbortSignal) {
      // signal 触发时 fetch 中止，正在读的流也随之出错结束。
      // 只在拿到响应之前重试（连接没建起来）；流式输出开始之后断的不重试
      const response = await fetchRetryingConnect(deepSeekUrl(baseUrl, '/chat/completions'), {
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
      }, { fetch, who: '大模型后端', onLog });
      if (!response.ok || !response.body) {
        const detail = await response.text().catch(() => '');
        throw new Error(`DeepSeek 返回 ${response.status}：${detail.slice(0, 300)}`);
      }

      // 用 getReader() 逐块读：iPadOS 16 的 WebView 里 ReadableStream 不能 for await 遍历（Safari 27 才有，#97）
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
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
      } finally {
        // 提前收到 [DONE]、出错或调用方不再要时，断开这条流
        reader.cancel().catch(() => {});
      }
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
