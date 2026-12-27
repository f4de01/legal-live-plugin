import type { DatabaseSync } from 'node:sqlite';
import { isRecord, parseJsonObject } from '../json.ts';
import { articlesOf, lawNames } from '../law/offline.ts';
import type { LawSearch, Statute } from '../law/search.ts';
import type { LlmBackend } from '../llm/backend.ts';
import { checkCitations, sameLawName } from '../pipeline/conclude.ts';
import { regionName } from '../region.ts';

/**
 * 试验：检索前先让大模型说出可能适用的法规名称和条号，再到离线库取原文，排在按检索词查到的前面。
 * 模型只给名称和条号，条文一律出自库里；库里没有的丢掉。只供评测比较（npm run eval 的 --model-articles），直播不走这里。
 */

/** 模型点名的一条，和在库里查到没有。 */
export interface NamedArticle {
  lawName: string;
  article: string;
  found: boolean;
}

export interface ModelArticlesOptions {
  llm: LlmBackend;
  db: DatabaseSync;
  /** 按检索词查的那一路。 */
  search: LawSearch;
  /** 每次检索模型点了哪些；模型出错时带上原因，这一次只用检索词查到的。 */
  named: (result: { query: string; articles: NamedArticle[]; error?: string }) => void;
}

const SYSTEM_PROMPT = `你熟悉中国现行法律。下面是一位咨询者所在地和几个检索词，请列出最可能直接适用的法条。
输出一个 JSON 对象：{"articles": [{"law": 法规全称, "article": 条号}]}，如 {"law": "中华人民共和国劳动合同法", "article": "第四十七条"}。
- 最多八条，最相关的在前；优先法律和司法解释，所在地有直接相关的地方性法规时也列上。
- 只写现行有效的，不写已被民法典取代的旧法。不确定条号的不要写。
只输出 JSON，不要其他文字。`;

export function withModelArticles({ llm, db, search, named }: ModelArticlesOptions): LawSearch {
  const names = lawNames(db);
  return {
    async search(request, signal) {
      const guessing = ask(llm, `所在地：${regionName(request.region)}\n检索词：${request.query}`, signal).then(
        (articles) => ({ articles, error: undefined }),
        (error: unknown) => ({ articles: [], error: error instanceof Error ? error.message : String(error) }),
      );
      const [bySearch, guess] = await Promise.all([search.search(request, signal), guessing]);
      const looked = guess.articles.map((a) => ({ ...a, statute: lookUp(db, names, a) }));
      named({
        query: request.query,
        articles: looked.map(({ lawName, article, statute }) => ({ lawName, article, found: statute !== undefined })),
        ...(guess.error === undefined ? {} : { error: guess.error }),
      });
      const byName = looked.flatMap(({ statute }) => (statute ? [statute] : []));
      const seen = new Set<string>();
      return [...byName, ...bySearch].filter((s) => {
        const key = `${s.lawName}${s.article}`;
        return !seen.has(key) && seen.add(key);
      });
    },
  };
}

async function ask(llm: LlmBackend, user: string, signal?: AbortSignal): Promise<{ lawName: string; article: string }[]> {
  let answer = '';
  for await (const chunk of llm.stream({ system: SYSTEM_PROMPT, user, json: true }, signal)) answer += chunk;
  const { articles } = parseJsonObject(answer, '模型给的条号');
  const items: unknown[] = Array.isArray(articles) ? articles : [];
  return items.flatMap((item) =>
    isRecord(item) && typeof item.law === 'string' && typeof item.article === 'string' ? [{ lawName: item.law.replace(/^《|》$/g, ''), article: item.article }] : [],
  );
}

/** 名称和条号的对照都用引用核对的规则，和结论里判「核对通过」是同一套。 */
function lookUp(db: DatabaseSync, names: readonly string[], { lawName, article }: { lawName: string; article: string }): Statute | undefined {
  for (const name of names.filter((n) => sameLawName(n, lawName))) {
    const [citation] = checkCitations(`《${name}》${article}`, articlesOf(db, name));
    if (citation && citation.check !== 'unverified') return citation.statute;
  }
  return undefined;
}
