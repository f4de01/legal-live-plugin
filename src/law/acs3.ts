import { createHash, createHmac } from 'node:crypto';

/**
 * 阿里云 OpenAPI V3 签名（ACS3-HMAC-SHA256），算出 Authorization 请求头。
 * 文档：https://help.aliyun.com/zh/sdk/product-overview/v3-request-structure-and-signature
 * headers 里放要签名的头：host、content-type 和全部 x-acs-*，其中 x-acs-content-sha256 是请求体的 SHA-256。
 */
export function acs3Authorization({
  method,
  canonicalUri,
  canonicalQuery = '',
  headers,
  accessKeyId,
  accessKeySecret,
}: {
  method: string;
  /** 已按 RFC3986 逐段编码的路径。 */
  canonicalUri: string;
  canonicalQuery?: string;
  headers: Record<string, string>;
  accessKeyId: string;
  accessKeySecret: string;
}): string {
  const entries = Object.entries(headers)
    .map(([name, value]) => [name.toLowerCase(), value.trim()] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const canonicalHeaders = entries.map(([name, value]) => `${name}:${value}\n`).join('');
  const signedHeaders = entries.map(([name]) => name).join(';');
  const hashedPayload = headers['x-acs-content-sha256'] ?? sha256Hex('');
  const canonicalRequest = [method, canonicalUri, canonicalQuery, canonicalHeaders, signedHeaders, hashedPayload].join('\n');
  const stringToSign = `ACS3-HMAC-SHA256\n${sha256Hex(canonicalRequest)}`;
  const signature = createHmac('sha256', accessKeySecret).update(stringToSign, 'utf8').digest('hex');
  return `ACS3-HMAC-SHA256 Credential=${accessKeyId},SignedHeaders=${signedHeaders},Signature=${signature}`;
}

export function sha256Hex(data: string): string {
  return createHash('sha256').update(data, 'utf8').digest('hex');
}
