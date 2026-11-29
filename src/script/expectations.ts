/**
 * 剧本预期：评测拿系统的输出和它对照。写在剧本头部的注释行里，回放时和其他注释一样忽略。格式见 scenarios/README.md。
 */

/** 剧本里会出现的真实连麦情况，一段剧本标一种或几种。 */
export const SITUATIONS = ['口语化', '信息不全', '改口', '跑题', '多个问题', '地方性规定', '未说所在地'] as const;
export type Situation = (typeof SITUATIONS)[number];

/** 应当命中的一条法规。地方性规定可以只写名称，条号为空字符串。 */
export interface ExpectedStatute {
  /**
   * 和法律检索返回的写法一致：不带外层书名号，名称里套的法规名用《》，
   * 如「最高人民法院关于适用《中华人民共和国民法典》婚姻家庭编的解释（一）」。剧本里写成外层《》、内层〈〉。
   */
  lawName: string;
  /** 如「第八十七条」。 */
  article: string;
}

export interface ScriptExpectations {
  situations: Situation[];
  /** 应当识别出的案由；一次连麦问了几个问题时按先后列出，最后一个是连麦结束时该显示的。 */
  caseTypes: string[];
  /** 副屏地域标签该显示的字，如「江苏省苏州市」；连麦者没说所在地时为「全国」。 */
  region: string;
  /** 应当出现的关键追问，写的是意思，不要求原话一致。 */
  followUps: string[];
  statutes: ExpectedStatute[];
}

const FIELDS = ['情况', '预期案由', '预期地域', '预期追问', '预期法规'] as const;
type Field = (typeof FIELDS)[number];

export function parseExpectations(text: string, source = '剧本'): ScriptExpectations {
  const values = new Map<Field, string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const match = /^#\s*(?<field>[^：:]+?)\s*[：:]\s*(?<value>.*)$/.exec(rawLine.trim());
    const field = FIELDS.find((name) => name === match?.groups?.field);
    if (field && match?.groups?.value) values.set(field, match.groups.value.trim());
  }
  const list = (field: Field): string[] => {
    const value = values.get(field);
    if (!value) throw new Error(`${source} 缺少「${field}」`);
    return value.split(/[；;]/).map((item) => item.trim()).filter(Boolean);
  };

  const situations = list('情况').map((item) => {
    const situation = SITUATIONS.find((name) => name === item);
    if (!situation) throw new Error(`${source} 的情况「${item}」不在约定的几种里：${SITUATIONS.join('、')}`);
    return situation;
  });
  const statutes = list('预期法规').map((item) => {
    const match = /^《(?<lawName>[^《》]+)》(?<article>第[零一二三四五六七八九十百千]+条)?$/.exec(item);
    if (!match?.groups?.lawName) throw new Error(`${source} 的预期法规「${item}」不是「《名称》第几条」的写法`);
    return { lawName: match.groups.lawName.replace(/〈/g, '《').replace(/〉/g, '》'), article: match.groups.article ?? '' };
  });
  return {
    situations,
    caseTypes: list('预期案由'),
    region: list('预期地域').join(''),
    followUps: list('预期追问'),
    statutes,
  };
}
