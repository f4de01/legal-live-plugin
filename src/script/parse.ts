import type { Speaker, TranscriptSegment } from '../pipeline/types.ts';

/**
 * 解析文字剧本。格式见 scenarios/README.md：
 *   00:05 连麦者：律师你好……
 * 空行和以 # 开头的行忽略。剧本里的每一行都当作定稿片段，句子编号是它在剧本里的行号。
 */
export function parseScript(text: string, source = '剧本'): TranscriptSegment[] {
  const segments: TranscriptSegment[] = [];
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  lines.forEach((rawLine, index) => {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) return;
    const match = /^\[?(?<time>\d{1,2}(?::\d{1,2}){1,2})\]?\s+(?<speaker>连麦者|律师)\s*[：:]\s*(?<content>.+)$/.exec(line);
    const { time, speaker, content } = match?.groups ?? {};
    if (!time || !isSpeaker(speaker) || !content) throw new Error(`${source} 第 ${index + 1} 行格式不对：${line}`);
    const seconds = parseTime(time);
    if (seconds === null) throw new Error(`${source} 第 ${index + 1} 行的时间不对：${line}`);
    const atMs = seconds * 1000;
    const previous = segments.at(-1);
    if (previous && atMs < previous.atMs) {
      throw new Error(`${source} 第 ${index + 1} 行的时间早于上一行：${line}`);
    }
    segments.push({ id: `第${index + 1}行`, speaker, atMs, text: content.trim(), final: true });
  });
  return segments;
}

/** 把转写片段写成剧本格式，一段一行，时间精确到秒；录音识别的结果这样写下来，拿去和剧本对照打分。 */
export function formatScript(segments: readonly TranscriptSegment[]): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const time = (atMs: number) => {
    const total = Math.floor(atMs / 1000);
    const [h, m, s] = [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60];
    return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  };
  return segments.map((s) => `${time(s.atMs)} ${s.speaker}：${s.text}\n`).join('');
}

function isSpeaker(value: string | undefined): value is Speaker {
  return value === "连麦者" || value === "律师";
}

/** `分:秒` 或 `时:分:秒` 转成秒；分、秒超过 59 返回 null。 */
function parseTime(time: string): number | null {
  const parts = time.split(':').map(Number);
  if (parts.slice(1).some((part) => part > 59)) return null;
  return parts.reduce((total, part) => total * 60 + part, 0);
}
