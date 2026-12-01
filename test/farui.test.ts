import { describe, expect, it } from 'vitest';
import { lawSearchBody, parseLawResult } from '../src/law/farui.ts';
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

describe('法睿：检索请求的效力级别和页大小（#51）', () => {
  // 实测见 docs/接口/通义法睿.md「效力级别和页大小（#51）」：不带地方级别时全国性规定才占得到名额
  it('没识别出地域时，效力级别不带地方性法规、地方政府规章', () => {
    expect(lawSearchBody({ query: '违法解除劳动合同 赔偿金', region: null })).toMatchObject({
      lawFilterAndStatisticTree: { potencyLevel: ['宪法', '法律', '司法解释', '行政法规', '部门规章'] },
    });
  });

  it('识别出地域时照旧带上地方那几级（回归保护）', () => {
    expect(lawSearchBody({ query: '违法解除劳动合同 赔偿金', region: { province: '江苏省', city: '苏州市' } })).toMatchObject({
      lawFilterAndStatisticTree: { potencyLevel: ['宪法', '法律', '司法解释', '行政法规', '地方性法规', '部门规章', '地方政府规章'] },
    });
  });

  it('每页要 30 条', () => {
    expect(lawSearchBody({ query: '违法解除劳动合同 赔偿金', region: null }).pageParam).toEqual({ pageNumber: 1, pageSize: 30 });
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
