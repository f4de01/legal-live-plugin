/**
 * 剧本预期：评测拿系统的输出和它对照。写在剧本头部的注释行里，回放时和其他注释一样忽略。格式见 scenarios/README.md。
 */
import type { Statute } from '../law/search.ts';
import { checkCitations, sameLawName } from '../pipeline/conclude.ts';

/** 剧本里会出现的真实连麦情况，一段剧本标一种或几种。 */
export const SITUATIONS = ['口语化', '信息不全', '改口', '跑题', '多个问题', '地方性规定', '未说所在地'] as const;
export type Situation = (typeof SITUATIONS)[number];

/** 预期案由的写法，和问题总结提示词（src/pipeline/summarize.ts）里列的案由一致。 */
export const CASE_TYPES = ['劳动争议', '婚姻家事', '民间借贷', '交通事故', '房屋租赁', '房屋买卖', '消费维权'] as const;
export type CaseType = (typeof CASE_TYPES)[number];

/** 应当命中的一条法规。地方性规定可以只写名称，条号为空字符串。 */
export interface ExpectedStatute {
  /**
   * 照法律检索返回的写法：不带外层书名号，名称里套的法规名用《》，
   * 如「最高人民法院关于适用《中华人民共和国民法典》婚姻家庭编的解释（一）」。剧本里写成外层《》、内层〈〉。
   * 检索返回的名称还可能带版本后缀，如「（2012年修正）」，这里不写，对照时要去掉。
   */
  lawName: string;
  /** 如「第八十七条」「第一百三十三条之一」。 */
  article: string;
}

export interface ScriptExpectations {
  situations: Situation[];
  /** 应当识别出的案由；一次连麦问了几个问题时按先后列出，最后一个是连麦结束时该显示的。 */
  caseTypes: CaseType[];
  /** 副屏地域标签该显示的字，如「江苏省苏州市」；连麦者没说所在地时为「全国」。 */
  region: string;
  /** 这次连麦里副屏上应当出现过的关键追问，写的是意思，不要求原话一致；律师后来自己问到的，应当在他问之前出现。 */
  followUps: string[];
  statutes: ExpectedStatute[];
}

const FIELDS = ['情况', '预期案由', '预期地域', '预期追问', '预期法规'] as const;
type Field = (typeof FIELDS)[number];

const STATUTE = /^《(?<lawName>[^《》]+)》(?<article>第[零一二三四五六七八九十百千]+条(?:之[一二三四五六七八九十]+)?)?$/;

export function parseExpectations(text: string, source = '剧本'): ScriptExpectations {
  const values = new Map<Field, string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const match = /^#\s*(?<field>[^：:]+?)\s*[：:]\s*(?<value>.*)$/.exec(rawLine.trim());
    const field = FIELDS.find((name) => name === match?.groups?.field);
    if (field && match?.groups?.value) values.set(field, match.groups.value.trim());
  }
  /** 一项里用「；」隔开的各条；一条都没有时报缺。 */
  const items = (field: Field): string[] => {
    const found = (values.get(field) ?? '').split(/[；;]/).map((item) => item.trim()).filter(Boolean);
    if (found.length === 0) throw new Error(`${source} 缺少「${field}」`);
    return found;
  };
  const fromList = <T extends string>(field: Field, allowed: readonly T[]): T[] =>
    items(field).map((item) => {
      const value = allowed.find((name) => name === item);
      if (!value) throw new Error(`${source} 的${field}「${item}」不在约定的几种里：${allowed.join('、')}`);
      return value;
    });

  const regions = items('预期地域');
  if (regions.length > 1) throw new Error(`${source} 的「预期地域」只能写一个：${regions.join('；')}`);
  const statutes = items('预期法规').map((item) => {
    const match = STATUTE.exec(item);
    if (!match?.groups?.lawName) throw new Error(`${source} 的预期法规「${item}」不是「《名称》第几条」的写法`);
    return { lawName: match.groups.lawName.replace(/〈/g, '《').replace(/〉/g, '》'), article: match.groups.article ?? '' };
  });
  return {
    situations: fromList('情况', SITUATIONS),
    caseTypes: fromList('预期案由', CASE_TYPES),
    region: regions[0] ?? '全国',
    followUps: items('预期追问'),
    statutes,
  };
}

/**
 * 一条预期法规在检索结果里查没查到，按评测对照的同一套规则：写了条号的走 checkCitations，
 * 只写名称的按 sameLawName 整名对照（不计「中华人民共和国」前缀、书名号、空白和版本后缀）。
 * 查到的返回对上的那条检索结果。
 */
export function checkExpectedStatute(
  expected: ExpectedStatute,
  statutes: readonly Statute[],
): { verdict: 'missing' } | { verdict: 'ok' | 'not-in-force'; statute: Statute } {
  if (!expected.article) {
    const hit = statutes.find((s) => sameLawName(s.lawName, expected.lawName));
    if (!hit) return { verdict: 'missing' };
    return { verdict: hit.inForce ? 'ok' : 'not-in-force', statute: hit };
  }
  // 不加外层书名号：名称里套着《》的（如婚姻家庭编解释），带外层书名号时 checkCitations 认不出这处引用
  const [citation] = checkCitations(`${expected.lawName}${expected.article}`, statutes);
  if (!citation || citation.check === 'unverified') return { verdict: 'missing' };
  return { verdict: citation.check === 'verified' ? 'ok' : 'not-in-force', statute: citation.statute };
}
