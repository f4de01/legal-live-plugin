import { describe, expect, it } from 'vitest';
import { parseExpectations } from '../src/script/expectations.ts';

const header = `# 劳动争议：口头辞退
# 情况：口语化；信息不全
# 预期案由：劳动争议
# 预期地域：全国
# 预期追问：有没有签书面劳动合同；入职多久了
# 预期法规：《中华人民共和国劳动合同法》第八十七条；《中华人民共和国劳动合同法》第四十七条
00:00 连麦者：律师你好。
`;

describe('剧本预期', () => {
  it('读出头部注释里的情况、案由、地域、关键追问和核心法规', () => {
    expect(parseExpectations(header, 'a.txt')).toEqual({
      situations: ['口语化', '信息不全'],
      caseTypes: ['劳动争议'],
      region: '全国',
      followUps: ['有没有签书面劳动合同', '入职多久了'],
      statutes: [
        { lawName: '中华人民共和国劳动合同法', article: '第八十七条' },
        { lawName: '中华人民共和国劳动合同法', article: '第四十七条' },
      ],
    });
  });

  it('法规名称写成法律检索返回的样子：去掉外层书名号，名称里的〈〉换回《》', () => {
    const text = header.replace(
      /预期法规：.*/,
      '预期法规：《最高人民法院关于适用〈中华人民共和国民法典〉婚姻家庭编的解释（一）》第七十八条',
    );
    expect(parseExpectations(text, 'a.txt').statutes).toEqual([
      { lawName: '最高人民法院关于适用《中华人民共和国民法典》婚姻家庭编的解释（一）', article: '第七十八条' },
    ]);
  });

  it('一次连麦问了几个问题时，案由按先后列出', () => {
    const text = header.replace('预期案由：劳动争议', '预期案由：劳动争议；民间借贷');
    expect(parseExpectations(text, 'a.txt').caseTypes).toEqual(['劳动争议', '民间借贷']);
  });

  it('地方性规定可以不写条号', () => {
    const text = header.replace(/预期法规：.*/, '预期法规：《江苏省工资支付条例》');
    expect(parseExpectations(text, 'a.txt').statutes).toEqual([{ lawName: '江苏省工资支付条例', article: '' }]);
  });

  it('缺了哪一项预期就报哪一项', () => {
    const text = header.replace(/# 预期追问：.*\n/, '');
    expect(() => parseExpectations(text, 'a.txt')).toThrow(/a\.txt.*预期追问/);
  });

  it('法规不是「《名称》第几条」的写法时报错', () => {
    const text = header.replace(/预期法规：.*/, '预期法规：劳动合同法87条');
    expect(() => parseExpectations(text, 'a.txt')).toThrow(/劳动合同法87条/);
  });

  it('案由只能用问题总结里的几种写法', () => {
    const text = header.replace('预期案由：劳动争议', '预期案由：劳动纠纷');
    expect(() => parseExpectations(text, 'a.txt')).toThrow(/劳动纠纷/);
  });

  it('一项只写了分隔符、没有内容时也算缺', () => {
    const text = header.replace(/预期追问：.*/, '预期追问：；');
    expect(() => parseExpectations(text, 'a.txt')).toThrow(/预期追问/);
  });

  it('地域只能写一个', () => {
    const text = header.replace('预期地域：全国', '预期地域：上海市；北京市');
    expect(() => parseExpectations(text, 'a.txt')).toThrow(/预期地域/);
  });

  it('认得「第几条之一」', () => {
    const text = header.replace(/预期法规：.*/, '预期法规：《中华人民共和国刑法》第一百三十三条之一');
    expect(parseExpectations(text, 'a.txt').statutes).toEqual([{ lawName: '中华人民共和国刑法', article: '第一百三十三条之一' }]);
  });

  it('情况只能用约定的几种', () => {
    const text = header.replace('情况：口语化；信息不全', '情况：口语化；很难');
    expect(() => parseExpectations(text, 'a.txt')).toThrow(/很难/);
  });
});
