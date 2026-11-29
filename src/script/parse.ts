import type { Speaker, TranscriptSegment } from '../pipeline/types.ts';

/**
 * 解析文字剧本。格式见 scenarios/README.md：
 *   00:05 连麦者：律师你好……
 * 空行和以 # 开头的行忽略。剧本里的每一行都当作定稿片段。
 */
export function parseScript(text: string, source = '剧本'): TranscriptSegment[] {
  const segments: TranscriptSegment[] = [];
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  lines.forEach((rawLine, index) => {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) return;
    const match = /^\[?(\d{1,2}(?::\d{1,2}){1,2})\]?\s+(连麦者|律师)\s*[：:]\s*(.+)$/.exec(line);
    if (!match) throw new Error(`${source} 第 ${index + 1} 行格式不对：${line}`);
    const [, time, speaker, content] = match as unknown as [string, string, Speaker, string];
    const seconds = parseTime(time);
    if (seconds === null) throw new Error(`${source} 第 ${index + 1} 行的时间不对：${line}`);
    const atMs = seconds * 1000;
    const previous = segments.at(-1);
    if (previous && atMs < previous.atMs) {
      throw new Error(`${source} 第 ${index + 1} 行的时间早于上一行：${line}`);
    }
    segments.push({ speaker, atMs, text: content.trim(), final: true });
  });
  return segments;
}

/** `分:秒` 或 `时:分:秒` 转成秒；分、秒超过 59 返回 null。 */
function parseTime(time: string): number | null {
  const parts = time.split(':').map(Number);
  if (parts.slice(1).some((part) => part > 59)) return null;
  return parts.reduce((total, part) => total * 60 + part, 0);
}
