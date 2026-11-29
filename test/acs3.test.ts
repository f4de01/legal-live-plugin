import { describe, expect, it } from 'vitest';
import { acs3Authorization } from '../src/law/acs3.ts';

// 阿里云文档「V3 版本请求体 & 签名机制」的「固定参数示例」，期望值照抄自文档：
// https://help.aliyun.com/zh/sdk/product-overview/v3-request-structure-and-signature
describe('阿里云 OpenAPI V3 签名', () => {
  it('和文档的固定参数示例算出同一个签名', () => {
    const authorization = acs3Authorization({
      method: 'POST',
      canonicalUri: '/',
      canonicalQuery: 'ImageId=win2019_1809_x64_dtc_zh-cn_40G_alibase_20230811.vhd&RegionId=cn-shanghai',
      headers: {
        host: 'ecs.cn-shanghai.aliyuncs.com',
        'x-acs-action': 'RunInstances',
        'x-acs-version': '2014-05-26',
        'x-acs-date': '2023-10-26T10:22:32Z',
        'x-acs-signature-nonce': '3156853299f313e23d1673dc12e1703d',
        'x-acs-content-sha256': 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      },
      accessKeyId: 'YourAccessKeyId',
      accessKeySecret: 'YourAccessKeySecret',
    });

    expect(authorization).toBe(
      'ACS3-HMAC-SHA256 Credential=YourAccessKeyId,' +
        'SignedHeaders=host;x-acs-action;x-acs-content-sha256;x-acs-date;x-acs-signature-nonce;x-acs-version,' +
        'Signature=06563a9e1b43f5dfe96b81484da74bceab24a1d853912eee15083a6f0f3283c0',
    );
  });
});
