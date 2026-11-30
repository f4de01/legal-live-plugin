import { isRecord, parseJsonObject } from '../json.ts';
import type { LlmBackend, LlmRequest } from './backend.ts';

export interface DeepSeekOptions {
  apiKey: string;
  model: string;
  baseUrl?: string;
}

/** DeepSeek Chat Completions：关闭思考，流式输出（SSE）。 */
export function createDeepSeekBackend({ apiKey, model, baseUrl = 'https://api.deepseek.com' }: DeepSeekOptions): LlmBackend {
  return {
    async *stream(request: LlmRequest, signal?: AbortSignal) {
      // signal 触发时 fetch 中止，正在读的流也随之出错结束
      const response = await fetch(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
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
      });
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
