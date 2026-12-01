import { isRecord, parseJsonObject } from '../json.ts';
import type { LlmBackend } from '../llm/backend.ts';
import { readRegion } from './region.ts';
import type { CaseSummary, TranscriptSegment } from './types.ts';

export interface SummaryResult {
  summary: CaseSummary;
  followUps: string[];
  /** 法规检索用的检索词，空格隔开；模型没给或认不出时就是 gist。不上副屏。 */
  searchTerms: string;
  /** 连麦者是否已经说出法律问题。只有模型明说没有（false）时才是 false，没写或认不出的按有处理，不让格式出错把检索关掉。 */
  hasLegalQuestion: boolean;
}

const SYSTEM_PROMPT = `你是律师直播连麦时的助手。下面是律师和连麦者的对话转写，可能有错字和口语，以及律师已经问过的问题。
请根据对话，输出一个 JSON 对象，字段如下：
- hasLegalQuestion：连麦者有没有说出要律师解答的法律问题，true 或 false。连麦者只在调试设备、问路、寒暄、闲聊时写 false，如「没声音啊」「不是你直播间没有你说话的声音」「我刚戴的耳机，我直接用手机麦录吧」「你开的是不是桌面捕获呀？」「你们直播几点结束？」。连麦者说起了一件要律师解答的事，哪怕还没说完、还没说清楚（如「我想问一下，我在装修公司上班，老板让我明天不用来了」），写 true。为 false 时 searchTerms 和 followUps 写空数组，gist 照实概括连麦者在做什么，如「连麦者在调试连麦声音」。
- gist：一句话概括连麦者在问什么。连麦者换了一个问题时，概括最新的那个问题。
- facts：连麦者已经说出的关键事实（金额、时间、当事人关系、已有证据等），字符串数组，只写对话里出现过的，不要推测。连麦者改口的，以改口后的说法为准，不要保留作废的说法；连麦者回答律师提问时说的「对」「没有」等，结合律师的问题写成完整的事实。换了问题时，只写和最新问题有关的事实。
- caseType：案由分类，如"劳动争议""婚姻家事""民间借贷""交通事故""房屋租赁""房屋买卖""消费维权"，都不合适时写最接近的案由。
- region：连麦者所在地，{"province": 省级行政区全称, "city": 地级市全称}，如 {"province": "江苏省", "city": "苏州市"}；直辖市两项都写同一个名称，如 {"province": "上海市", "city": "上海市"}。可以是连麦者自己说的，也可以是回答律师询问时说的；改口的以最新说法为准。只知道省份时 city 写空字符串。对话里没说过所在地时写 null，不要根据口音、方言或案情推测。
- searchTerms：拿去法规库检索的检索词，字符串数组，两到四个。用法条原文里的说法写法律概念，不写口语，如连麦者说「老板口头让我明天别来了，能要什么赔偿」，写 ["用人单位违法解除劳动合同", "经济补偿", "二倍", "赔偿金"]。不写地名。案由只在它本身是法律概念、会出现在相关法律或司法解释名称里时写，如「民间借贷」；「劳动争议」这类只说纠纷类型的不写。
- followUps：律师接下来该追问的问题，最多三条。只问在该案由下会影响结论的关键事实，不要问律师已经问过的、或连麦者已经回答过的，也不要问所在地。每条是 {"question": 问题, "priority": 重要性名次}，priority 为 1 表示最重要。
只输出 JSON，不要其他文字。`;

export function renderTranscript(segments: readonly TranscriptSegment[]): string {
  return segments.map((s) => `${s.speaker}：${s.text}`).join('\n');
}

export interface SummaryInput {
  transcript: readonly TranscriptSegment[];
  /** 律师在这次连麦里已经问过的问题。 */
  asked: readonly string[];
}

/** signal 触发时取消这次请求。 */
export async function summarize(llm: LlmBackend, { transcript, asked }: SummaryInput, signal?: AbortSignal): Promise<SummaryResult> {
  const user = [
    `【对话转写】\n${renderTranscript(transcript)}`,
    `【律师已经问过的问题】\n${asked.length ? asked.join('\n') : '（还没有）'}`,
  ].join('\n\n');
  let answer = '';
  for await (const chunk of llm.stream({ system: SYSTEM_PROMPT, user, json: true }, signal)) {
    answer += chunk;
  }
  return parseSummary(answer);
}

export const MAX_FOLLOW_UPS = 3;

/** 模型的追问可能是 {question, priority}，也可能只是一句字符串；认不出的丢掉。 */
function readFollowUp(item: unknown, index: number) {
  if (typeof item === 'string') return { question: item.trim(), rank: Number.POSITIVE_INFINITY, index };
  if (!isRecord(item)) return { question: '', rank: 0, index };
  const { question, priority } = item;
  const rank = Number(priority);
  return {
    question: typeof question === 'string' ? question.trim() : '',
    // 没给名次的排在给了名次的后面，彼此保持原顺序
    rank: priority !== undefined && priority !== null && Number.isFinite(rank) ? rank : Number.POSITIVE_INFINITY,
    index,
  };
}

/** 检索词可能是数组，也可能是一句空格隔开的字符串；数组里认不出的项丢掉。 */
function readSearchTerms(value: unknown): string {
  const terms: unknown[] = Array.isArray(value) ? value : [value];
  return terms
    .filter((term) => typeof term === 'string')
    .map((term) => term.trim())
    .filter(Boolean)
    .join(' ');
}

function parseSummary(answer: string): SummaryResult {
  const raw = parseJsonObject(answer, '模型的回答');
  const followUps: unknown[] = Array.isArray(raw.followUps) ? raw.followUps : [];
  const gist = String(raw.gist ?? '');
  return {
    searchTerms: readSearchTerms(raw.searchTerms) || gist,
    hasLegalQuestion: raw.hasLegalQuestion !== false && raw.hasLegalQuestion !== 'false',
    summary: {
      gist,
      facts: Array.isArray(raw.facts) ? raw.facts.map(String) : [],
      caseType: String(raw.caseType ?? ''),
      region: readRegion(raw.region),
    },
    followUps: followUps
      .map(readFollowUp)
      .filter((f) => f.question !== '')
      .sort((a, b) => a.rank - b.rank || a.index - b.index)
      .slice(0, MAX_FOLLOW_UPS)
      .map((f) => f.question),
  };
}
