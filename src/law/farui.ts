import { createHash, createHmac, randomUUID } from 'node:crypto';
import { isRecord, parseJsonObject } from '../json.ts';
import type { LawSearch, LawSearchRequest, Statute } from './search.ts';

export interface FaRuiOptions {
  accessKeyId: string;
  accessKeySecret: string;
  /** 阿里云百炼的工作空间 ID，如 llm-xxxx。 */
  workspaceId: string;
  endpoint?: string;
}

const ACTION = 'RunSearchLawQuery';
const VERSION = '2024-06-28';
/** 一次取几条，接口默认 10、最多 50。 */
const PAGE_SIZE = 10;

/**
 * 通义法睿的法规检索（阿里云 OpenAPI FaRui RunSearchLawQuery），用 AccessKey 按 ACS3-HMAC-SHA256 签名。
 * 文档：https://help.aliyun.com/zh/model-studio/api-farui-2024-06-28-runsearchlawquery
 */
export function createFaRuiLawSearch({
  accessKeyId,
  accessKeySecret,
  workspaceId,
  endpoint = 'https://farui.cn-beijing.aliyuncs.com',
}: FaRuiOptions): LawSearch {
  return {
    async search(request: LawSearchRequest) {
      const url = new URL(`/${encodeURIComponent(workspaceId)}/farui/search/law/query`, endpoint);
      const body = JSON.stringify({
        appId: 'farui',
        workspaceId,
        query: request.query,
        ...(request.keywords.length ? { queryKeywords: request.keywords } : {}),
        pageParam: { pageNumber: 1, pageSize: PAGE_SIZE },
      });
      const headers = signedHeaders({ url, body, accessKeyId, accessKeySecret });
      const response = await fetch(url, { method: 'POST', headers, body });
      const responseText = await response.text();
      if (!response.ok) throw new Error(`通义法睿返回 ${response.status}：${responseText.slice(0, 300)}`);
      return parseLawResult(lastJson(responseText));
    },
  };
}

function sha256Hex(data: string): string {
  return createHash('sha256').update(data, 'utf8').digest('hex');
}

/** 阿里云 OpenAPI V3 签名：https://help.aliyun.com/zh/sdk/product-overview/v3-request-structure-and-signature */
function signedHeaders({
  url,
  body,
  accessKeyId,
  accessKeySecret,
}: {
  url: URL;
  body: string;
  accessKeyId: string;
  accessKeySecret: string;
}): Record<string, string> {
  const headers: Record<string, string> = {
    host: url.host,
    'content-type': 'application/json',
    'x-acs-action': ACTION,
    'x-acs-version': VERSION,
    'x-acs-date': new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    'x-acs-signature-nonce': randomUUID(),
    'x-acs-content-sha256': sha256Hex(body),
  };
  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map((name) => `${name}:${headers[name]?.trim() ?? ''}\n`).join('');
  const signedNames = names.join(';');
  const canonicalRequest = ['POST', url.pathname, '', canonicalHeaders, signedNames, headers['x-acs-content-sha256']].join('\n');
  const stringToSign = `ACS3-HMAC-SHA256\n${sha256Hex(canonicalRequest)}`;
  const signature = createHmac('sha256', accessKeySecret).update(stringToSign, 'utf8').digest('hex');
  return {
    ...headers,
    Authorization: `ACS3-HMAC-SHA256 Credential=${accessKeyId},SignedHeaders=${signedNames},Signature=${signature}`,
  };
}

/** 文档说返回可能是 SSE，示例却是一个 JSON 对象；两种都认，SSE 取最后一个带内容的 data 行。 */
function lastJson(text: string): Record<string, unknown> {
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) return parseJsonObject(trimmed, '通义法睿的返回');
  const dataLines = trimmed
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice('data:'.length).trim())
    .filter((data) => data.startsWith('{'));
  const last = dataLines.at(-1);
  if (last === undefined) throw new Error(`通义法睿的返回认不出来：${trimmed.slice(0, 300)}`);
  return parseJsonObject(last, '通义法睿的返回');
}

const IN_FORCE = '现行有效';

/** 认得出的法规照常用，缺名称或条文的那一条丢掉。 */
function parseLawResult(raw: Record<string, unknown>): Statute[] {
  if (raw.success === false) throw new Error(`通义法睿检索失败：${String(raw.code)} ${String(raw.message)}`);
  const data = isRecord(raw.data) ? raw.data : {};
  const results: unknown[] = Array.isArray(data.lawResult) ? data.lawResult : [];
  return results.flatMap((item): Statute[] => {
    const law = isRecord(item) && isRecord(item.lawDomain) ? item.lawDomain : undefined;
    const lawName = trimmed(law?.lawName);
    const content = typeof law?.lawSourceContent === 'string' ? law.lawSourceContent : '';
    if (!lawName || !content.trim()) return [];
    const validity = trimmed(law?.timeliness) || '效力未知';
    return [
      {
        lawName,
        article: trimmed(law?.lawOrder),
        text: content,
        validity,
        inForce: validity === IN_FORCE,
        level: levelName(law?.potencyLevel),
      },
    ];
  });
}

function trimmed(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** potencyLevel 有时是对象，有时是 JSON 字符串；取 level1Name。 */
function levelName(value: unknown): string {
  let level = value;
  if (typeof value === 'string') {
    try {
      level = JSON.parse(value);
    } catch {
      return '';
    }
  }
  return isRecord(level) ? trimmed(level.level1Name) : '';
}
