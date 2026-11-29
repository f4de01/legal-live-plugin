import type { LawSearch, Statute } from '../law/search.ts';
import { appliesIn } from './region.ts';
import type { CaseSummary } from './types.ts';

/** 权威来源按这个顺序排在前面；不在表里的效力级别排在最后。 */
const AUTHORITY_ORDER = ['宪法', '法律', '司法解释', '行政法规', '地方性法规', '部门规章', '地方政府规章'];

function authorityRank(statute: Statute): number {
  const rank = AUTHORITY_ORDER.indexOf(statute.level);
  return rank < 0 ? AUTHORITY_ORDER.length : rank;
}

/**
 * 用检索词和问题总结里的案由、地域生成检索请求，返回的法规原样交给副屏。
 * 地方规定只留连麦者所在地的；没识别出地域时只留全国性规定。
 * 排序：现行有效的在前；同为现行或同为失效的，按权威来源的顺序；再相同的保持检索接口给的顺序。
 */
export async function searchStatutes(law: LawSearch, summary: CaseSummary, searchTerms: string): Promise<Statute[]> {
  const statutes = await law.search({
    query: searchTerms,
    keywords: summary.caseType ? [summary.caseType] : [],
    region: summary.region,
  });
  return statutes
    .filter((statute) => appliesIn(statute, summary.region))
    .toSorted((a, b) => Number(b.inForce) - Number(a.inForce) || authorityRank(a) - authorityRank(b));
}
