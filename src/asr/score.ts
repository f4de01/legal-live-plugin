/**
 * 语音识别打分：拿照着剧本录的录音的识别结果，对照剧本原文算错字率，并单独统计法律术语认对了几次。
 * 识别的断句和剧本的分行对不上，所以每位说话人的话先连成一整段再比。
 */
import type { Speaker, TranscriptSegment } from '../pipeline/types.ts';

export interface CerScore {
  /** 参考文本去掉标点和空白后的字数。 */
  refChars: number;
  /** 把识别结果改成参考文本最少要改几个字（替换、漏字、多字各算一个）。 */
  errors: number;
  /** 错字率：errors / refChars；参考文本为空时为 0。 */
  cer: number;
}

/**
 * 一个法律术语：参考文本里出现几次，识别结果里认对几次。
 * 按说话人分开数，每人取两边次数的较小者再相加：律师那一路认对了，不替连麦者那一路记功。
 */
export interface TermScore {
  term: string;
  expected: number;
  recognized: number;
}

export interface AsrScore {
  overall: CerScore;
  bySpeaker: Record<Speaker, CerScore>;
  /** 参考文本里出现过的术语，按术语表的顺序。 */
  terms: TermScore[];
}

const SPEAKERS: Speaker[] = ['连麦者', '律师'];

export function scoreTranscript(reference: TranscriptSegment[], hypothesis: TranscriptSegment[], termList: string[]): AsrScore {
  const joined = (segments: TranscriptSegment[], speaker: Speaker) =>
    normalize(segments.filter((s) => s.speaker === speaker).map((s) => s.text).join(''));
  const textOf = (segments: TranscriptSegment[], speaker: Speaker) => [...joined(segments, speaker)];
  const terms = termList.flatMap((term) => {
    const counts = SPEAKERS.map((speaker) => [count(joined(reference, speaker), term), count(joined(hypothesis, speaker), term)] as const);
    const expected = counts.reduce((sum, [ref]) => sum + ref, 0);
    const recognized = counts.reduce((sum, [ref, hyp]) => sum + Math.min(ref, hyp), 0);
    return expected ? [{ term, expected, recognized }] : [];
  });
  const bySpeaker = Object.fromEntries(
    SPEAKERS.map((speaker) => {
      const ref = textOf(reference, speaker);
      return [speaker, cerOf(ref.length, editDistance(ref, textOf(hypothesis, speaker)))];
    }),
  ) satisfies Record<string, CerScore>;
  const scores = SPEAKERS.map((speaker) => bySpeaker[speaker]);
  const refChars = scores.reduce((sum, s) => sum + (s?.refChars ?? 0), 0);
  const errors = scores.reduce((sum, s) => sum + (s?.errors ?? 0), 0);
  return {
    overall: cerOf(refChars, errors),
    bySpeaker: { 连麦者: bySpeaker.连麦者 ?? cerOf(0, 0), 律师: bySpeaker.律师 ?? cerOf(0, 0) },
    terms,
  };
}

/** term 在 text 里不重叠地出现几次；term 先去掉标点，和 text 一样只比字。 */
function count(text: string, term: string): number {
  const needle = normalize(term);
  return needle ? text.split(needle).length - 1 : 0;
}

function cerOf(refChars: number, errors: number): CerScore {
  return { refChars, errors, cer: refChars ? errors / refChars : 0 };
}

/** 只比字：去掉标点、符号和空白。 */
function normalize(text: string): string {
  return text.replace(/[\p{P}\p{S}\s]/gu, '');
}

/** 编辑距离，两行滚动。 */
function editDistance(a: string[], b: string[]): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const substitute = (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
      current.push(Math.min(substitute, (previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1));
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}
