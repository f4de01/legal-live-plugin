import { describe, expect, it } from 'vitest';
import { parseHotwords, tokenizeHotword } from '../src/asr/hotwords.ts';

describe('热词表', () => {
  it('一行一个术语；空行和 # 开头的注释行不算，前后空白去掉', () => {
    expect(parseHotwords('# 劳动\n违法解除\n\n  竞业限制  \n# 婚姻\n彩礼\n')).toEqual(['违法解除', '竞业限制', '彩礼']);
  });

  it('同一个术语写了两遍只留一个', () => {
    expect(parseHotwords('彩礼\n彩礼\n')).toEqual(['彩礼']);
  });
});

describe('热词按模型的词表分词', () => {
  // 两种模型的词表：流式模型的汉字有不带 ▁ 的写法，生僻字靠字节回退；定稿模型的汉字只有「▁字」
  const streaming = new Set(['竞', '业', '▁业', '养', '费', '<0xE8>', '<0xB5>', '<0xA1>']);
  const offline = new Set(['▁竞', '▁业', '▁赡', '▁养', '▁费']);

  it('有原字用原字，没有时用带 ▁ 的写法，字之间用空格隔开', () => {
    expect(tokenizeHotword('竞业', streaming)).toBe('竞 业');
    expect(tokenizeHotword('赡养费', offline)).toBe('▁赡 ▁养 ▁费');
  });

  it('有字只能拆成字节的，整个术语用不上，返回 null：sherpa-onnx 读热词时把 <0xE8> 拆成 <、0xE8、>', () => {
    expect(tokenizeHotword('赡养费', streaming)).toBeNull();
  });

  it('哪种写法都没有的字，整个术语用不上，返回 null', () => {
    expect(tokenizeHotword('竞业限制', offline)).toBeNull();
  });
});
