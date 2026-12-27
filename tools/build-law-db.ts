/**
 * 建离线法条库（试验版）：从 china-law-search 发布的全量库里挑出现行有效的法条，写成检索用的小库。不联网。
 *
 *   npm run build:law-db -- <law_data-….db> [--out data/laws.db]
 *
 * 全量库从 https://github.com/tlgzs/china-law-search/releases 下载并解压，约 4 GB；下载前先问用户。
 * 覆盖范围和已知缺口见 docs/接口/离线法条库.md。
 */
import { mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { createSchema, insertArticles, type OfflineArticle } from '../src/law/offline.ts';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: 'string', default: 'data/laws.db' } } });
const [source] = positionals;
if (!source) {
  console.error('用法：npm run build:law-db -- <law_data-….db> [--out data/laws.db]');
  process.exit(1);
}

const from = new DatabaseSync(source, { readOnly: true });
mkdirSync(dirname(values.out), { recursive: true });
// 先写到旁边，写完再换上：中途停下不会留一个只有半库的文件
const partial = `${values.out}.partial`;
rmSync(partial, { force: true });
const db = new DatabaseSync(partial);
createSchema(db);

/** 「修改决定」只有决定本身的条文，不是被修改的那部法规，不要。 */
function* articles(): Generator<OfflineArticle> {
  const rows = from
    .prepare(
      `SELECT law_name, article_number, content, law_type_label, law_province, effective_date FROM law_articles
       WHERE status = 'effective' AND law_type_label <> '修改决定' AND article_number <> '' AND content <> ''`,
    )
    .iterate();
  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  for (const row of rows) {
    yield {
      lawName: text(row.law_name),
      article: text(row.article_number),
      text: text(row.content),
      level: text(row.law_type_label),
      province: text(row.law_province),
      effectiveDate: text(row.effective_date),
    };
  }
}

db.exec('BEGIN');
const count = insertArticles(db, articles());
db.exec("COMMIT; INSERT INTO words(words) VALUES ('optimize')");
db.close();
renameSync(partial, values.out);
console.log(`写了 ${count} 条现行有效的法条到 ${values.out}，${Math.round(statSync(values.out).size / 1e6)} MB`);
