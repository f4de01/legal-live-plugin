import { randomUUID } from 'node:crypto';
import { isRecord, parseJsonObject } from '../json.ts';
import { regionName, regionPlaces } from '../region.ts';
import type { LawSearch, LawSearchRequest, Statute } from './search.ts';

export interface FaRuiOptions {
  /** 法睿开放平台的 API Key，原样放进 Authorization 请求头。 */
  apiKey: string;
  endpoint?: string;
}

const PATH = '/open/v1/law/search';
const VERSION = '2026-10-19';
/** 一次取几条，接口默认 10、最多 50。 */
const PAGE_SIZE = 10;

/**
 * 法睿开放平台的法规检索（POST /open/v1/law/search），用 API Key 鉴权，请求和返回都是 JSON。
 * 字段对应和真实调用的结果，改这个文件前先看 docs/接口/通义法睿.md。
 */
export function createFaRuiLawSearch({ apiKey, endpoint = 'https://farui.cn-beijing.aliyuncs.com' }: FaRuiOptions): LawSearch {
  return {
    async search(request: LawSearchRequest) {
      // 接口没有按地域筛选的参数，地名放进检索问题和关键词里；不属于当地的地方规定由核心管线筛掉
      const places = request.region ? regionPlaces(request.region) : [];
      const keywords = [...request.keywords, ...places];
      const body = JSON.stringify({
        query: request.region ? `${regionName(request.region)} ${request.query}` : request.query,
        // 重试时服务端靠它认出是同一次检索；我们不重试，每次新编一个
        searchId: `live-${randomUUID()}`,
        ...(keywords.length ? { queryKeywords: keywords } : {}),
        pageParam: { pageNumber: 1, pageSize: PAGE_SIZE },
      });
      const response = await fetch(new URL(PATH, endpoint), {
        method: 'POST',
        headers: {
          Authorization: apiKey,
          'Content-Type': 'application/json',
          'x-acs-date': new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
          'x-acs-version': VERSION,
        },
        body,
      });
      const text = await response.text();
      if (!response.ok) throw new Error(`法睿返回 ${response.status}：${text.slice(0, 300)}`);
      return parseLawResult(parseJsonObject(text, '法睿的返回'));
    },
  };
}

/** 文档的示例写「有效」，筛选条件里写「现行有效」，两种都算。 */
const IN_FORCE = new Set(['现行有效', '有效']);

/** 认得出的法规照常用，缺名称或条文的那一条丢掉。 */
function parseLawResult(raw: Record<string, unknown>): Statute[] {
  if (raw.success !== true) throw new Error(`法睿检索失败：${String(raw.code)} ${String(raw.message)}`);
  const data = isRecord(raw.data) ? raw.data : {};
  const records: unknown[] = Array.isArray(data.records) ? data.records : [];
  return records.flatMap((item): Statute[] => {
    const law = isRecord(item) && isRecord(item.lawDomain) ? item.lawDomain : undefined;
    const lawName = trimmed(law?.lawName);
    const content = typeof law?.segmentContent === 'string' ? law.segmentContent : '';
    if (!lawName || !content.trim()) return [];
    const validity = trimmed(law?.timeliness) || '效力未知';
    return [
      {
        lawName,
        // 文档没说条号在哪个字段，示例里 lawOrder 和 lawTitle 都是「第五百八十五条」
        article: trimmed(law?.lawOrder) || trimmed(law?.lawTitle),
        text: content,
        validity,
        inForce: IN_FORCE.has(validity),
        level: levelName(law?.potencyLevel),
      },
    ];
  });
}

function trimmed(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** 效力级别文档里是字符串；旧接口给过对象和 JSON 字符串（取 level1Name），都认。 */
function levelName(value: unknown): string {
  let level = value;
  if (typeof value === 'string') {
    if (!value.trim().startsWith('{')) return value.trim();
    try {
      level = JSON.parse(value);
    } catch {
      return '';
    }
  }
  return isRecord(level) ? trimmed(level.level1Name) : '';
}
