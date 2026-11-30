import type { Statute } from '../law/search.ts';
import type { LlmBackend } from '../llm/backend.ts';
import { regionName } from '../region.ts';
import { renderTranscript } from './summarize.ts';
import type { CaseSummary, Citation, TranscriptSegment } from './types.ts';

const SYSTEM_PROMPT = `你是律师直播连麦时的助手。律师正在直播里回答连麦者的法律问题，你写的结论律师会瞥一眼就照着说。
下面给你对话转写、问题总结，和本次法律检索返回的法规原文。请写出结论和案情分析：
- 先用一两句话直接给出结果（能不能、要多少、该怎么办），再说理由。
- 理由要结合连麦者说出的具体案情（金额、时间、经过、证据），不要泛泛讲法律常识；案情不足以下定论的，说清楚取决于哪个事实。
- 只能引用下面「法规原文」里列出的法规，不要引用列表之外的任何法规。引用时写成《法规全称》第X条，法规全称和条号照列表原样写。
- 列表里标明已失效或已修订的法规，不要作为依据。
- 法规原文为空时，不引用任何法条，只根据案情给出初步判断，并说明未查到权威依据。
- 纯文本，不用 Markdown，三百字以内。`;

function renderStatutes(statutes: readonly Statute[]): string {
  if (!statutes.length) return '（本次检索没有返回法规）';
  return statutes
    .map((s) => `《${s.lawName}》${s.article}（${s.validity}）\n${s.text}`)
    .join('\n\n');
}

export interface ConclusionInput {
  transcript: readonly TranscriptSegment[];
  summary: CaseSummary;
  statutes: readonly Statute[];
}

/** 流式生成结论，每来一块吐出到目前为止的全文。signal 触发时取消这次请求。 */
export async function* conclude(
  llm: LlmBackend,
  { transcript, summary, statutes }: ConclusionInput,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  const user = [
    `【对话转写】\n${renderTranscript(transcript)}`,
    `【问题总结】\n${summary.gist}\n案由：${summary.caseType}\n所在地：${summary.region ? regionName(summary.region) : '未识别，只适用全国性规定'}\n已知事实：${summary.facts.join('；')}`,
    `【法规原文】\n${renderStatutes(statutes)}`,
  ].join('\n\n');
  let text = '';
  for await (const chunk of llm.stream({ system: SYSTEM_PROMPT, user, json: false }, signal)) {
    text += chunk;
    yield text;
  }
}

/** 条号：汉字或阿拉伯数字，可带「之一」。 */
const ARTICLE = /第\s*[零〇一二两三四五六七八九十百千\d]+\s*条(?:之[一二三四五六七八九十]+)?/g;
/** 紧跟在上一条引用后面、沿用同一部法规的连接词，如「第八十七条、第四十七条」。 */
const SAME_LAW_JOINER = /^\s*(?:、|，|,|和|及|与|或|以及)\s*$/;
/** 指回上一部法规的说法，如「该法第四十八条」。 */
const SAME_LAW_REFERENCE = /(?:该法|本法|同法|此法)\s*$/;

/**
 * 书名号括起来的法规名称，名称里可以套一层书名号，如
 * 「《最高人民法院关于适用《中华人民共和国民法典》婚姻家庭编的解释（一）》」。只对 unifyBrackets 过的文字用。
 */
const QUOTED_LAW = /《((?:[^《》]|《[^《》]*》)+)》/g;

/** 〈〉和《》当同一种书名号：〈〉一律换成《》。一字换一字，换完的文字里位置照旧。 */
function unifyBrackets(text: string): string {
  return text.replace(/〈/g, '《').replace(/〉/g, '》');
}

/** 结论里一处法规名称：书名号括起来的任意名称，或不带书名号、但出现在检索结果里的名称。 */
interface LawMention {
  name: string;
  start: number;
  end: number;
}

function lawMentions(original: string, statutes: readonly Statute[]): LawMention[] {
  const text = unifyBrackets(original);
  const quoted = [...text.matchAll(QUOTED_LAW)].map((m) => ({ name: m[1] ?? '', start: m.index, end: m.index + m[0].length }));
  const known = [
    ...new Set(
      statutes.flatMap((s) => {
        const full = unifyBrackets(s.lawName);
        const name = withoutVersion(full);
        return [full, name, name.replace(/^中华人民共和国/, '')];
      }),
    ),
  ].filter(Boolean);
  // 检索结果里的名称按字面找
  const bare = known.flatMap((name) =>
    [...text.matchAll(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'))].map((m) => ({ name, start: m.index, end: m.index + name.length })),
  );
  // 书名号里的、和较长名称重叠的较短名称都不另算
  const mentions: LawMention[] = [];
  for (const mention of [...quoted, ...bare].toSorted((a, b) => a.start - b.start || b.end - a.end)) {
    const last = mentions.at(-1);
    if (!last || mention.start >= last.end) mentions.push(mention);
  }
  return mentions;
}

/**
 * 引用核对：逐条比对结论里引用的法规名称和条号是否出现在本次检索返回的结果里。
 * 认得出的引用：法规名称紧跟条号；同一部法规连写的后几个条号；「该法第X条」指回上一部法规。
 * 名称里可以套一层书名号（司法解释、实施办法之类），外层加不加书名号、内层写《》还是〈〉都认。
 * 名称不计「中华人民共和国」前缀和空白，条号不计汉字和阿拉伯数字的写法差别。
 * 同名同条既有现行有效又有失效的，按现行有效算。
 */
export function checkCitations(text: string, statutes: readonly Statute[]): Citation[] {
  const mentions = lawMentions(text, statutes);
  const citations: Citation[] = [];
  let lastLaw: string | undefined;
  /** 上一处法规名称或已认出的条号结束的位置。 */
  let lastEnd = 0;
  let lastWasCitation = false;
  for (const match of text.matchAll(ARTICLE)) {
    const mention = mentions.findLast((m) => m.end <= match.index && m.end >= lastEnd);
    if (mention) {
      lastLaw = mention.name;
      lastEnd = mention.end;
      lastWasCitation = false;
    }
    const gap = text.slice(lastEnd, match.index);
    let start: number;
    if (mention && /^\s*$/.test(gap)) start = mention.start;
    else if (lastWasCitation && SAME_LAW_JOINER.test(gap)) start = match.index;
    else if (lastLaw !== undefined && SAME_LAW_REFERENCE.test(gap)) start = lastEnd + gap.search(SAME_LAW_REFERENCE);
    else continue;
    const end = match.index + match[0].length;
    citations.push(check(text.slice(start, end), start, lastLaw ?? '', match[0], statutes));
    lastEnd = end;
    lastWasCitation = true;
  }
  return citations;
}

function check(cited: string, start: number, lawName: string, article: string, statutes: readonly Statute[]): Citation {
  const name = lawKey(lawName);
  const number = articleKey(article);
  const found = statutes
    .filter((s) => lawKey(s.lawName) === name && articleKey(s.article) === number)
    .toSorted((a, b) => Number(b.inForce) - Number(a.inForce))[0];
  if (!found) return { cited, start, check: 'unverified' };
  return { cited, start, check: found.inForce ? 'verified' : 'not-in-force', statute: found };
}

/** 两个法规名称是不是同一部法规，按引用核对的规则：不计「中华人民共和国」前缀、书名号（《》〈〉）、空白和版本后缀。 */
export function sameLawName(a: string, b: string): boolean {
  return lawKey(a) === lawKey(b);
}

function lawKey(name: string): string {
  return withoutVersion(unifyBrackets(name).replace(/[\s《》]/g, '')).replace(/^中华人民共和国/, '');
}

/** 检索结果的法规名称可能带版本后缀，如「中华人民共和国劳动合同法（2012年修正）」；结论里引用时不写。 */
const VERSION_SUFFIX = /[（(][^（）()]*(?:修正|修订|修改|年)[^（）()]*[）)]$/;

function withoutVersion(name: string): string {
  return name.replace(VERSION_SUFFIX, '');
}

function articleKey(article: string): string {
  const compact = article.replace(/\s/g, '');
  const match = /^第(.+?)条(.*)$/.exec(compact);
  if (!match) return compact;
  const [, number = '', suffix = ''] = match;
  return `${String(chineseNumber(number))}${suffix}`;
}

const DIGITS: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };

/** 「一百零二」「十二」「47」都读成数；认不出返回 NaN。 */
function chineseNumber(text: string): number {
  if (/^\d+$/.test(text)) return Number(text);
  let total = 0;
  let digit = 0;
  for (const char of text) {
    const value = DIGITS[char];
    const unit = UNITS[char];
    if (value !== undefined) digit = value;
    else if (unit !== undefined) {
      total += (digit || 1) * unit;
      digit = 0;
    } else return Number.NaN;
  }
  return total + digit;
}
