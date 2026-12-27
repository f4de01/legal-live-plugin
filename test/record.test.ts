import { describe, expect, it } from 'vitest';
import type { Statute } from '../src/law/search.ts';
import type { CallRecord } from '../src/pipeline/types.ts';
import { renderRecord } from '../src/record/store.ts';

const 第四十七条: Statute = {
  lawName: '中华人民共和国劳动合同法（2012年修正）',
  article: '第四十七条',
  text: '经济补偿按劳动者在本单位工作的年限支付。',
  validity: '现行有效',
  inForce: true,
  level: '法律',
};

const at = (seconds: number) => new Date(2026, 11, 27, 13, 45, seconds).getTime();

function recordOf(...rounds: Statute[][]): CallRecord {
  return {
    startedAt: at(0),
    endedAt: at(59),
    entries: rounds.map((statutes, i) => ({ type: 'statutes', at: at(i + 1), statutes })),
  };
}

const count = (text: string, part: string) => text.split(part).length - 1;

describe('文字记录：法规原文', () => {
  it('几轮检索返回同一条法规时，每轮都列出名称条号，正文只在头一次写全，之后写明见哪个时刻', () => {
    const text = renderRecord(recordOf([第四十七条], [第四十七条], [第四十七条]), 1);

    expect(count(text, '- 中华人民共和国劳动合同法（2012年修正） 第四十七条（现行有效，法律）')).toBe(3);
    expect(count(text, 第四十七条.text)).toBe(1);
    expect(count(text, '（正文同 `13:45:01` 那次）')).toBe(2);
  });

  it('名称条号相同、正文或时效不同的两个版本，各写全文（回归保护）', () => {
    const 旧版: Statute = { ...第四十七条, text: '旧版的条文。' };
    const 失效: Statute = { ...第四十七条, validity: '已被修改', inForce: false };
    const text = renderRecord(recordOf([第四十七条], [旧版, 失效]), 1);

    expect(count(text, 第四十七条.text)).toBe(2);
    expect(count(text, 旧版.text)).toBe(1);
    expect(text).not.toContain('正文同');
  });

  it('每一位的记录各自写全文，不指向别的记录（回归保护）', () => {
    renderRecord(recordOf([第四十七条]), 1);

    expect(renderRecord(recordOf([第四十七条]), 2)).toContain(第四十七条.text);
  });
});
