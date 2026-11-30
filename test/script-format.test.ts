import { describe, expect, it } from 'vitest';
import { formatScript, parseScript } from '../src/script/parse.ts';

describe('把定稿片段写成剧本格式', () => {
  it('写出来的剧本读得回来：说话人和原话不变，时间精确到秒（往下取整）', () => {
    const text = formatScript([
      { id: '连麦者-1', speaker: '连麦者', atMs: 5_400, text: '律师您好，我想问个劳动方面的问题。', final: true },
      { id: '律师-1', speaker: '律师', atMs: 3_725_999, text: '您说。', final: true },
    ]);

    expect(text).toContain('00:05 连麦者：律师您好');
    expect(text).toContain('1:02:05 律师：您说。');
    expect(parseScript(text)).toEqual([
      { id: '第1行', speaker: '连麦者', atMs: 5_000, text: '律师您好，我想问个劳动方面的问题。', final: true },
      { id: '第2行', speaker: '律师', atMs: 3_725_000, text: '您说。', final: true },
    ]);
  });
});

describe('读文字剧本', () => {
  it('每行是一个转写片段，片段编号是剧本里的行号，空行和注释也算行', () => {
    const segments = parseScript('# 劳动纠纷\n00:01 连麦者：我被辞退了。\n\n00:03 律师：签合同了吗？\n');
    expect(segments.map((s) => s.id)).toEqual(['第2行', '第4行']);
  });
});
