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
 * 单条法规最多留这么多字。真正的条文远短于它；超过的是检索源把附件、脚注、整篇案例挂在了某一条下面
 * （实测见过一条约 460 KB），照单全收会撑大文字记录，也会整段发给大模型写结论。
 */
export const MAX_STATUTE_CHARS = 5_000;

/**
 * 过长的条文只留开头，末尾写明截断和原来的字数：副屏、文字记录、写结论的请求看到的都是这一份，谁都不会当成全文。
 * 尽量停在句号或换行后面，不留半句话。
 */
function limitText(statute: Statute): Statute {
  const { text } = statute;
  if (text.length <= MAX_STATUTE_CHARS) return statute;
  const head = text.slice(0, MAX_STATUTE_CHARS);
  const sentenceEnd = Math.max(head.lastIndexOf('。'), head.lastIndexOf('\n')) + 1;
  // 最后一句太长、退回去会丢掉一大半时，直接在上限处截
  const kept = (sentenceEnd > MAX_STATUTE_CHARS / 2 ? head.slice(0, sentenceEnd) : head).trimEnd();
  return { ...statute, text: `${kept}\n（检索返回的这一条共 ${text.length} 字，过长，以下省略。引用前请核对官方原文。）` };
}

/**
 * 用检索词和问题总结里的地域生成检索请求（案由不带，见 LawSearchRequest.query），返回的法规交给副屏：过长的截短并写明（limitText），其余原样。
 * 地方规定只留连麦者所在地的；没识别出地域时只留全国性规定。
 * 排序：现行有效的在前；同为现行或同为失效的，按权威来源的顺序；再相同的保持检索接口给的顺序。
 * signal 触发时取消这次请求。
 */
export async function searchStatutes(
  law: LawSearch,
  summary: CaseSummary,
  searchTerms: string,
  signal?: AbortSignal,
): Promise<Statute[]> {
  const statutes = await law.search({ query: searchTerms, region: summary.region }, signal);
  return statutes
    .filter((statute) => appliesIn(statute, summary.region))
    .map(limitText)
    .toSorted((a, b) => Number(b.inForce) - Number(a.inForce) || authorityRank(a) - authorityRank(b));
}
