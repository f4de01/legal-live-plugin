// @ts-check
/**
 * 副屏转写区的内容：一个转写片段一行，按片段编号找行，有就替换，没有就加在最后。
 * 不依赖片段到达的先后，所以重连后服务端重发的历史只会原样覆盖已显示的片段。
 */

/** @typedef {import('../pipeline/types.ts').ScreenEvent} ScreenEvent */
/** @typedef {import('../pipeline/types.ts').TranscriptSegment} TranscriptSegment */

/**
 * 收到一个事件后转写区的样子：转写片段放进同一编号的那一行，切到下一位清空，别的事件不动。
 * @param {readonly TranscriptSegment[]} lines
 * @param {ScreenEvent} event
 * @returns {readonly TranscriptSegment[]}
 */
export function transcriptAfter(lines, event) {
  if (event.type === 'next-caller') return [];
  if (event.type !== 'transcript') return lines;
  const { segment } = event;
  const at = lines.findIndex((line) => line.id === segment.id);
  return at === -1 ? [...lines, segment] : lines.with(at, segment);
}
