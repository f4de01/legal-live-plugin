import { describe, expect, it } from 'vitest';
import { parseLawResult } from '../src/law/farui.ts';
import { QuotaExhaustedError, SearchUnavailableError } from '../src/law/search.ts';

describe('法睿：积分用尽、暂不可用和别的失败分得开（评测靠它停下）', () => {
  // 返回码和原文来自 #10 评测时积分用尽的真实返回，见 docs/接口/通义法睿.md
  it('3226 算积分用尽，原文照样写出（回归保护）', () => {
    const error = thrown(() => parseLawResult({ success: false, code: '3226', message: '您的积分额度已用尽' }));
    expect(error).toBeInstanceOf(QuotaExhaustedError);
    expect(error).toHaveProperty('message', '法睿检索失败：3226 您的积分额度已用尽');
  });

  it('3404 只算这一次暂不可用，不算积分用尽，原文照样写出', () => {
    const error = thrown(() => parseLawResult({ success: false, code: '3404', message: '开放能力暂不可用，请稍后重试' }));
    expect(error).toBeInstanceOf(SearchUnavailableError);
    expect(error).not.toBeInstanceOf(QuotaExhaustedError);
    expect(error).toHaveProperty('message', '法睿检索失败：3404 开放能力暂不可用，请稍后重试');
  });

  it('别的失败照常是一次检索出错，不算积分用尽也不算暂不可用', () => {
    const error = thrown(() => parseLawResult({ success: false, code: 'InvalidApiKey', message: 'API Key 不对' }));
    expect(error).toHaveProperty('message', '法睿检索失败：InvalidApiKey API Key 不对');
    expect(error).not.toBeInstanceOf(QuotaExhaustedError);
    expect(error).not.toBeInstanceOf(SearchUnavailableError);
  });
});

function thrown(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error('没有报错');
}
