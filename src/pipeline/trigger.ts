/**
 * 触发规则，只在本机判断、不调用大模型，寒暄、重复和口头语因此不花一次调用：
 * - 连麦者的一句定稿的话是不是实质更新；
 * - 律师问了哪些问题，哪些追问已经问过。
 */

import type { TranscriptSegment } from './types.ts';

/** 寒暄：无论什么时候说都不算案情。 */
const GREETINGS = [
  '律师你好', '律师您好', '律师好', '主播好', '大家好', '你好', '您好', '喂', '在吗',
  '能听到吗', '能听到', '听得到吗', '听得到吧', '听得到', '听得见吗', '听得见', '能听见吗', '能听见',
  '谢谢律师', '谢谢您', '谢谢你', '谢谢', '感谢', '麻烦了', '打扰了', '律师',
];
/** 口头语：说话时的填充，不带意思。 */
const FILLERS = ['那个', '这个', '就是说', '就是', '然后', '呃', '额', '啊', '呀', '嘛', '哎', '诶', '唉', '哈'];
/** 应答：单独说时只是在听，但用来回答律师的问题时就是事实（「签合同了吗？」「对」）。 */
const ACKS = ['嗯嗯', '嗯', '对对', '对的', '对', '是的', '是', '好的', '好', '行', '没错', '明白', '知道了', '了解', '哦', '噢'];

/** 长的写在前面，「就是说」先于「就是」匹配。 */
function anyOf(tokens: readonly string[]): string {
  return tokens.toSorted((a, b) => b.length - a.length).join('|');
}

const SMALL_TALK = new RegExp(`^(?:${anyOf([...GREETINGS, ...FILLERS, ...ACKS])})+$`);
const SMALL_TALK_EXCEPT_ACKS = new RegExp(`^(?:${anyOf([...GREETINGS, ...FILLERS])})+$`);
const INNER_FILLERS = new RegExp(anyOf(FILLERS), 'g');

/** 去掉标点、空白和省略号，只留字。 */
function normalize(text: string): string {
  return text.replace(/[\p{P}\p{S}\s]/gu, '');
}

function bigrams(text: string): string[] {
  const chars = [...text];
  if (chars.length < 2) return chars;
  return chars.slice(1).map((char, i) => `${chars[i] ?? ''}${char}`);
}

/** 这句话的字有多大比例在先前说过的话里出现过（按相邻两字算）。 */
function coveredBy(text: string, earlier: string): number {
  const grams = bigrams(text);
  if (!grams.length) return 1;
  return grams.filter((gram) => earlier.includes(gram)).length / grams.length;
}

/** 八成以上的内容先前都说过，算重复。 */
const REPEAT_THRESHOLD = 0.8;

/**
 * 定稿转写的最后一句（连麦者说的）是否带来实质更新：新事实、问题转向、改口，或是对律师提问的回答。
 * 律师刚问了一句、连麦者接的这句就是在回答，哪怕只是「对」。
 */
export function isSubstantive(transcript: readonly TranscriptSegment[]): boolean {
  const line = transcript.at(-1);
  if (!line) return false;
  const before = transcript.slice(0, -1);
  const previous = before.at(-1);
  const words = normalize(line.text);
  if (words === '' || SMALL_TALK_EXCEPT_ACKS.test(words)) return false;
  if (previous?.speaker === '律师' && isQuestion(previous.text)) return true;
  if (SMALL_TALK.test(words)) return false;
  const earlier = before.filter((s) => s.speaker === line.speaker).map((s) => normalize(s.text));
  return coveredBy(words.replace(INNER_FILLERS, ''), earlier.join('\n')) < REPEAT_THRESHOLD;
}

const QUESTION_WORDS = /吗|呢|多少|几|什么|哪|怎么|为什么|有没有|是不是|能不能|会不会|要不要|是否/;

/** 律师这句是不是在提问。转写的标点不一定可靠，所以也看疑问词。 */
function isQuestion(text: string): boolean {
  return /[?？]\s*$/.test(text) || QUESTION_WORDS.test(text);
}

/** 律师一段话里的每个问句，如「你一个月工资多少？月薪多少？」是两问。 */
export function questionsIn(text: string): string[] {
  return (text.match(/[^。！？!?；;]+[。！？!?；;]?/g) ?? []).map((s) => s.trim()).filter((s) => s && isQuestion(s));
}

/** 问法里不影响意思的部分：称呼、请问、句末语气词。 */
const QUESTION_SCAFFOLD = /请问|那么|你们|您|你|吗|呢|啊|呀|吧/g;

function questionKey(question: string): string {
  return normalize(question).replace(QUESTION_SCAFFOLD, '');
}

/** 两种问法按相邻两字算的相似度（Dice 系数）达到一半，算同一个问题。 */
const SAME_QUESTION_THRESHOLD = 0.5;

function sameQuestion(a: string, b: string): boolean {
  const x = bigrams(questionKey(a));
  const y = bigrams(questionKey(b));
  if (!x.length || !y.length) return false;
  const pool = [...y];
  let shared = 0;
  for (const gram of x) {
    const at = pool.indexOf(gram);
    if (at >= 0) {
      shared += 1;
      pool.splice(at, 1);
    }
  }
  return (2 * shared) / (x.length + y.length) >= SAME_QUESTION_THRESHOLD;
}

/** 去掉律师已经问过的追问。 */
export function withoutAsked(followUps: readonly string[], asked: readonly string[]): string[] {
  return followUps.filter((followUp) => !asked.some((question) => sameQuestion(followUp, question)));
}
