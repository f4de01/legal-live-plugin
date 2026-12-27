import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite';
import { namesRegion, type Region } from '../region.ts';
import type { LawSearch, Statute } from './search.ts';

/**
 * 离线法条库检索（试验版），只在电脑上用：依赖 node:sqlite，所以不接进 createLawSearch，免得打进 iPad 的核心包。
 * 库由 npm run build:law-db 生成，来历、覆盖范围和已知缺口见 docs/接口/离线法条库.md。
 */

/** 一次最多给几条。全国性规定和当地规定各有名额，地方的不会把全国的挤掉，反过来也一样。 */
const NATIONAL_LIMIT = 20;
const LOCAL_LIMIT = 10;

/** 库里的一条法条，建库时写入。 */
export interface OfflineArticle {
  lawName: string;
  article: string;
  text: string;
  level: string;
  /** 省级行政区全称；全国性规定和来源没标的为空字符串。 */
  province: string;
  /** 施行日期，如「2020-05-15」；来源没给时为空字符串。 */
  effectiveDate: string;
}

/** 建空表。words 是分好的两字词，text 是原文：检索只看前者，上屏只用后者。 */
export function createSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE article (id INTEGER PRIMARY KEY, law_name TEXT, article TEXT, text TEXT, level TEXT, province TEXT, effective_date TEXT);
    CREATE INDEX article_law ON article (law_name);
    CREATE VIRTUAL TABLE words USING fts5(law_name, text, content='', tokenize='unicode61');
  `);
}

/** 写入一批法条，调用方管事务。 */
export function insertArticles(db: DatabaseSync, articles: Iterable<OfflineArticle>): number {
  const article = db.prepare('INSERT INTO article (law_name, article, text, level, province, effective_date) VALUES (?, ?, ?, ?, ?, ?)');
  const words = db.prepare('INSERT INTO words (rowid, law_name, text) VALUES (?, ?, ?)');
  let count = 0;
  for (const a of articles) {
    const { lastInsertRowid } = article.run(a.lawName, a.article, a.text, a.level, a.province, a.effectiveDate);
    words.run(lastInsertRowid, bigrams(a.lawName).join(' '), bigrams(a.text).join(' '));
    count += 1;
  }
  return count;
}

export function createOfflineLawSearch(db: DatabaseSync): LawSearch {
  return {
    search({ query, region }) {
      const terms = [...new Set(bigrams(query))];
      if (terms.length === 0) return Promise.resolve([]);
      const match = terms.map((term) => `"${term}"`).join(' OR ');
      const national = select(db, match, "a.level NOT LIKE '地方%'", [], NATIONAL_LIMIT);
      return Promise.resolve([...national, ...(region ? local(db, match, region) : [])]);
    },
  };
}

/** 当地规定。只说了市、没说省时按名称筛；说了省的，来源没标省份的也带上，最后和管线一样按名称留当地的。 */
function local(db: DatabaseSync, match: string, region: Region): Statute[] {
  const where = region.province ? "a.level LIKE '地方%' AND a.province IN (?, '')" : "a.level LIKE '地方%'";
  return select(db, match, where, region.province ? [region.province] : [], LOCAL_LIMIT * 50)
    .filter((statute) => namesRegion(statute.lawName, region))
    .slice(0, LOCAL_LIMIT);
}

function select(db: DatabaseSync, match: string, where: string, params: SQLInputValue[], limit: number): Statute[] {
  return db
    .prepare(
      `SELECT a.law_name, a.article, a.text, a.level, a.effective_date
       FROM words JOIN article a ON a.id = words.rowid
       WHERE words MATCH ? AND ${where} ORDER BY bm25(words, 1, 1) LIMIT ?`,
    )
    .all(match, ...params, limit)
    .map(toStatute);
}

function toStatute(row: Record<string, SQLOutputValue>): Statute {
  return {
    lawName: String(row.law_name),
    article: String(row.article),
    text: String(row.text),
    level: String(row.level),
    // 来源约一半的地方政府规章没有施行日期，「现行」的标记不能全信，照实写给律师看
    validity: row.effective_date ? '现行有效' : '现行有效（离线库缺施行日期，请核实）',
    inForce: true,
  };
}

/** 库里全部法规名称，不重复。 */
export function lawNames(db: DatabaseSync): string[] {
  return db.prepare('SELECT DISTINCT law_name FROM article').all().map((row) => String(row.law_name));
}

/** 一部法规的全部法条，名称要和库里的一字不差。 */
export function articlesOf(db: DatabaseSync, lawName: string): Statute[] {
  return db.prepare('SELECT law_name, article, text, level, effective_date FROM article WHERE law_name = ?').all(lawName).map(toStatute);
}

/** 连续的汉字切成相邻两字的词，「经济补偿」→ 经济、济补、补偿；两字的检索词（押金、彩礼）也查得到。 */
function bigrams(text: string): string[] {
  return (text.match(/\p{Script=Han}+/gu) ?? []).flatMap((run) => Array.from({ length: run.length - 1 }, (_, i) => run.slice(i, i + 2)));
}
