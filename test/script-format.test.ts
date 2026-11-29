import { describe, expect, it } from 'vitest';
import { formatScript, parseScript } from '../src/script/parse.ts';

describe('把定稿片段写成剧本格式', () => {
  it('写出来的剧本读得回来：说话人和原话不变，时间精确到秒（往下取整）', () => {
    const text = formatScript([
      { speaker: '连麦者', atMs: 5_400, text: '律师您好，我想问个劳动方面的问题。', final: true },
      { speaker: '律师', atMs: 3_725_999, text: '您说。', final: true },
    ]);

    expect(text).toContain('00:05 连麦者：律师您好');
    expect(text).toContain('1:02:05 律师：您说。');
    expect(parseScript(text)).toEqual([
      { speaker: '连麦者', atMs: 5_000, text: '律师您好，我想问个劳动方面的问题。', final: true },
      { speaker: '律师', atMs: 3_725_000, text: '您说。', final: true },
    ]);
  });
});
