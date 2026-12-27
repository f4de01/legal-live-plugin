import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { createOfflineLawSearch, createSchema, insertArticles, type OfflineArticle } from '../src/law/offline.ts';

const BASE: OfflineArticle = { lawName: '', article: '第一条', text: '', level: '法律', province: '', effectiveDate: '2020-01-01' };

function library(...articles: Partial<OfflineArticle>[]) {
  const db = new DatabaseSync(':memory:');
  createSchema(db);
  insertArticles(db, articles.map((a) => ({ ...BASE, ...a })));
  return createOfflineLawSearch(db);
}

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
