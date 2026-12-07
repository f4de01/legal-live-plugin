import { fetchRetryingConnect, type ConnectRetry } from '../connect.ts';
import { isRecord, parseJsonObject } from '../json.ts';
import { regionName } from '../region.ts';
import { QuotaExhaustedError, SearchUnavailableError, type LawSearch, type LawSearchRequest, type Statute } from './search.ts';

export interface FaRuiOptions extends Pick<ConnectRetry, 'fetch' | 'onLog'> {
  /** 法睿开放平台的 API Key，原样放进 Authorization 请求头。 */
  apiKey: string;
  endpoint?: string;
}

const PATH = '/open/v1/law/search';
const VERSION = '2026-10-19';
/**
 * 一次取几条，接口默认 10、最多 50。10 条里常有一半是没有条号的案例、通知，30 条才查得到劳动合同法第八十五、八十七条这类
 * 实体条文，耗时不变（#51 实测）。每次检索扣的积分是否随条数变，待站点「个人用量明细」核对，见 docs/接口/通义法睿.md。
 */
const PAGE_SIZE = 30;
/**
 * 只要这些效力级别。实测不筛时，口语问题查回来的几乎全是培训通知、地方规范性文件、案例汇编。
 * 时效不筛：已失效的法规照样上屏、醒目标注。
 */
const POTENCY_LEVELS = ['宪法', '法律', '司法解释', '行政法规', '地方性法规', '部门规章', '地方政府规章'];
/**
 * 没识别出地域时不要地方那几级：外地的地方规定本来就上不了屏，带上时劳动案的返回常常全是外地的地方性法规，
 * 把全国性规定挤掉（#51 实测）。
 */
const NATIONAL_LEVELS = POTENCY_LEVELS.filter((level) => !level.startsWith('地方'));

/**
 * 法睿开放平台的法规检索（POST /open/v1/law/search），用 API Key 鉴权，请求和返回都是 JSON。
 * 字段对应和真实调用的结果，改这个文件前先看 docs/接口/通义法睿.md。
 */
export function createFaRuiLawSearch(options: FaRuiOptions): LawSearch {
  return {
    async search(request: LawSearchRequest, signal?: AbortSignal) {
      return parseLawResult(await postLawSearch(options, lawSearchBody(request), signal));
    },
  };
}

/** 探测工具比较请求写法用：带不带地方那几级效力级别、每页几条。不给时照检索的默认。 */
export interface LawSearchTuning {
  localLevels?: boolean;
  pageSize?: number;
}

/** 检索请求体。不含 API Key，探测工具录真实返回时连同它一起存下来。 */
export function lawSearchBody(request: LawSearchRequest, tuning: LawSearchTuning = {}): Record<string, unknown> {
  // 地名写进检索问题，不用 queryKeywords：实测它像必须命中的条件，带上「劳动争议」只剩 1 条，
  // 带上地名会把全国性法律筛掉。不属于当地的地方规定由核心管线筛掉
  const query = [request.region ? regionName(request.region) : '', request.query].filter(Boolean).join(' ');
  return {
    query,
    // 重试时服务端靠它认出是同一次检索：连接没建起来时重试发的是同一个请求体，每次检索新编一个
    // 用全局的 crypto（Node 和浏览器都有），核心包里不带 node:crypto
    searchId: `live-${crypto.randomUUID()}`,
    pageParam: { pageNumber: 1, pageSize: tuning.pageSize ?? PAGE_SIZE },
    lawFilterAndStatisticTree: { potencyLevel: (tuning.localLevels ?? request.region !== null) ? POTENCY_LEVELS : NATIONAL_LEVELS },
  };
}

/** 发一次检索，返回接口的原始 JSON。探测工具用它看、录未经解析的真实返回。 */
export async function postLawSearch(
  { apiKey, endpoint, fetch, onLog }: FaRuiOptions,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const response = await fetchRetryingConnect(lawSearchUrl(endpoint), {
    method: 'POST',
    signal,
    headers: { ...lawSearchHeaders(), Authorization: apiKey },
    body: JSON.stringify(body),
  }, { fetch, who: '法律检索', onLog });
  const text = await response.text();
  if (!response.ok) throw new Error(`法睿返回 ${response.status}：${text.slice(0, 300)}`);
  return parseJsonObject(text, '法睿的返回');
}

/**
 * 开播前自检用：照检索的地址、方法和请求头发一次，但不带 API Key、请求体是空的。
 * 法睿网关立刻答 400 MissingAccessKeyId（实测，见 docs/接口/连接失败.md「开播前自检」），请求到不了检索，
 * 不认得是哪个账号，收到 HTTP 响应（不论状态码）就算连得上。不重试；Connection: close 理由同 selfCheckDeepSeek。
 */
export async function selfCheckFaRui({ endpoint, fetch }: Pick<FaRuiOptions, 'endpoint' | 'fetch'>, signal: AbortSignal): Promise<void> {
  const response = await fetch(lawSearchUrl(endpoint), {
    method: 'POST',
    signal,
    headers: { ...lawSearchHeaders(), Connection: 'close' },
    body: '{}',
  });
  await response.text();
}

/** 检索接口的地址：endpoint 没给时用北京区域的官方地址。 */
function lawSearchUrl(endpoint: string | undefined): URL {
  return new URL(PATH, endpoint ?? 'https://farui.cn-beijing.aliyuncs.com');
}

/** 检索请求除鉴权外的请求头：x-acs-date 是此刻的 UTC 时间、精确到秒。 */
function lawSearchHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'x-acs-date': new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    'x-acs-version': VERSION,
  };
}

/**
 * 积分用尽时的返回码（实测，见 docs/接口/通义法睿.md）：先是 3226「积分额度已用尽」，之后一直是 3404「开放能力暂不可用」。
 * 3226 一定是积分用尽。3404 积分够时也会偶尔出现、下一次又正常，所以单次只报暂不可用，连续几次算用尽由评测判断。
 */
const QUOTA_CODE = '3226';
const UNAVAILABLE_CODE = '3404';

/** 实测写「现行有效」；文档的返回示例写「有效」，两种都算。 */
const IN_FORCE = new Set(['现行有效', '有效']);

/**
 * 认得出的法条照常用。真实返回和文档有出入（见 docs/接口/通义法睿.md）：
 * - 条文在 lawSourceContent，segmentContent 没有或是字符串 "[]"；
 * - 没有 lawOrder 的是整篇文件（案例、通知、汇编），不是一条法条，丢掉；缺名称或条文的也丢掉；
 * - lawOrder 可能带冒号，如「第五条：」；lawTitle 是名称加条号，不用它。
 */
export function parseLawResult(raw: Record<string, unknown>): Statute[] {
  if (raw.success !== true) {
    const message = `法睿检索失败：${String(raw.code)} ${String(raw.message)}`;
    const code = String(raw.code);
    if (code === QUOTA_CODE) throw new QuotaExhaustedError(message);
    if (code === UNAVAILABLE_CODE) throw new SearchUnavailableError(message);
    throw new Error(message);
  }
  const data = isRecord(raw.data) ? raw.data : {};
  const records: unknown[] = Array.isArray(data.records) ? data.records : [];
  return records.flatMap((item): Statute[] => {
    const law = isRecord(item) && isRecord(item.lawDomain) ? item.lawDomain : undefined;
    const lawName = trimmed(law?.lawName);
    const article = trimmed(law?.lawOrder).replace(/[：:]$/, '');
    const content = articleText(law?.segmentContent) || articleText(law?.lawSourceContent);
    if (!lawName || !article || !content.trim()) return [];
    const validity = trimmed(law?.timeliness) || '效力未知';
    return [{ lawName, article, text: content, validity, inForce: IN_FORCE.has(validity), level: levelName(law?.potencyLevel) }];
  });
}

/** 条文原样，只把字面的 \r\n、\n（有的正文多转义了一层）还原成换行；"[]" 这类空占位算没有。 */
function articleText(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '' || value.trim() === '[]') return '';
  return value.replace(/\\r\\n|\\n/g, '\n');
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
