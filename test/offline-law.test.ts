import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { withModelArticles, type NamedArticle } from '../src/eval/model-articles.ts';
import { createOfflineLawSearch, createSchema, insertArticles, type OfflineArticle } from '../src/law/offline.ts';

const BASE: OfflineArticle = { lawName: '', article: '第一条', text: '', level: '法律', province: '', effectiveDate: '2020-01-01' };

function database(...articles: Partial<OfflineArticle>[]) {
  const db = new DatabaseSync(':memory:');
  createSchema(db);
  insertArticles(db, articles.map((a) => ({ ...BASE, ...a })));
  return db;
}

const library = (...articles: Partial<OfflineArticle>[]) => createOfflineLawSearch(database(...articles));

const PREPAID = { text: '消费者有权要求退还押金。', level: '地方性法规' };

describe('离线法条库检索', () => {
  it('条文原样返回，两个字的检索词也查得到', async () => {
    const text = '承租人返还租赁物后，\n出租人应当退还押金。';
    const found = await library({ lawName: '甲法', article: '第七条', text }, { lawName: '乙法', text: '本法自公布之日起施行。' }).search({ query: '押金', region: null });
    expect(found).toEqual([{ lawName: '甲法', article: '第七条', text, validity: '现行有效', inForce: true, level: '法律' }]);
  });

  it('没识别出地域时不给地方规定；识别出时只给当地的，来源没标省份的按名称认', async () => {
    const law = library(
      { lawName: '江苏省甲条例', province: '江苏省', ...PREPAID },
      { lawName: '苏州市乙条例', ...PREPAID },
      { lawName: '南京市丙条例', province: '江苏省', ...PREPAID },
      { lawName: '浙江省丁条例', province: '浙江省', ...PREPAID },
    );
    expect(await law.search({ query: '押金', region: null })).toEqual([]);
    const names = (await law.search({ query: '押金', region: { province: '江苏省', city: '苏州市' } })).map((s) => s.lawName);
    expect(names.sort()).toEqual(['江苏省甲条例', '苏州市乙条例'].sort());
  });

  it('当地规定再多也不挤掉全国性规定', async () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ lawName: '江苏省甲条例', article: `第${i}条`, province: '江苏省', ...PREPAID }));
    const found = await library(...many, { lawName: '全国法', text: '押金' }).search({ query: '押金', region: { province: '江苏省', city: '' } });
    expect(found.some((s) => s.lawName === '全国法')).toBe(true);
    expect(found).toHaveLength(11);
  });

  it('来源没给施行日期的，效力上写明要核实', async () => {
    const [found] = await library({ lawName: '甲法', text: '押金', effectiveDate: '' }).search({ query: '押金', region: null });
    expect(found?.validity).toContain('请核实');
  });

  it('检索词里没有汉字时查不到，不报错', async () => {
    expect(await library({ lawName: '甲法', text: '押金' }).search({ query: 'OR "', region: null })).toEqual([]);
  });
});

describe('模型点名法条，再到离线库取原文', () => {
  const db = database({ lawName: '中华人民共和国甲法', article: '第四十七条', text: '库里的原文' }, { lawName: '乙法', text: '押金' });
  const run = async (answer: string) => {
    const named: NamedArticle[][] = [];
    const errors: (string | undefined)[] = [];
    const law = withModelArticles({
      llm: { async *stream() { yield await Promise.resolve(answer); } },
      db,
      search: createOfflineLawSearch(db),
      named: ({ articles, error }) => { named.push(articles); errors.push(error); },
    });
    return { statutes: await law.search({ query: '押金', region: null }), named, errors };
  };

  it('条文出自库里、排在前面；库里没有的条号丢掉并记下', async () => {
    const { statutes, named } = await run('{"articles":[{"law":"《甲法》","article":"第47条"},{"law":"甲法","article":"第九百条"},null]}');
    expect(statutes.map((s) => s.text)).toEqual(['库里的原文', '押金']);
    expect(named).toEqual([[{ lawName: '甲法', article: '第47条', found: true }, { lawName: '甲法', article: '第九百条', found: false }]]);
  });

  it('模型答得不是 JSON 时照用检索词查到的，并记下原因', async () => {
    const { statutes, errors } = await run('抱歉');
    expect(statutes.map((s) => s.lawName)).toEqual(['乙法']);
    expect(errors[0]).toBeTruthy();
  });
});
