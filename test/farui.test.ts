import { describe, expect, it } from 'vitest';
import { parseLawResult } from '../src/law/farui.ts';
import { QuotaExhaustedError } from '../src/law/search.ts';

describe('法睿：积分用尽和别的失败分得开（评测靠它停下）', () => {
  // 返回码和原文来自 #10 评测时积分用尽的真实返回，见 docs/接口/通义法睿.md
  it.each([
    ['3226', '您的积分额度已用尽'],
    ['3404', '开放能力暂不可用，请稍后重试'],
  ])('%s 算积分用尽，原文照样写出', (code, message) => {
    const error = thrown(() => parseLawResult({ success: false, code, message }));
    expect(error).toBeInstanceOf(QuotaExhaustedError);
    expect(error).toHaveProperty('message', `法睿检索失败：${code} ${message}`);
  });

  it('别的失败照常是一次检索出错，不算积分用尽', () => {
    const error = thrown(() => parseLawResult({ success: false, code: 'InvalidApiKey', message: 'API Key 不对' }));
    expect(error).toHaveProperty('message', '法睿检索失败：InvalidApiKey API Key 不对');
    expect(error).not.toBeInstanceOf(QuotaExhaustedError);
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
