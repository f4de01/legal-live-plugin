/** 法律检索：可替换的接口。通义法睿是第一个实现，以后接元典。 */

import type { Region } from '../region.ts';

/** 检索请求：由核心管线根据案情生成。 */
export interface LawSearchRequest {
  /**
   * 检索词，空格隔开，如「违法解除劳动合同 赔偿金」。不另带案由：实测拼上「劳动争议」会把结果带偏到仲裁程序，
   * 「民间借贷」这类本身是法律概念的案由，模型会自己写进检索词（见 docs/接口/通义法睿.md）。
   */
  query: string;
  /** 连麦者所在地；没识别出时为 null，只要全国性规定。核心管线还会在本地把不属于这里的地方规定筛掉。 */
  region: Region | null;
}

/** 一条法规：名称、条号、条文原文、效力状态，都是检索接口返回的原样；过长的条文由核心管线截短并写明（src/pipeline/statutes.ts）。 */
export interface Statute {
  /** 法规名称，不带外层书名号，可能带版本后缀，如「中华人民共和国劳动合同法（2012年修正）」。 */
  lawName: string;
  /** 条号，如「第四十七条」；接口没给时为空字符串。 */
  article: string;
  /** 条文原文，不经大模型改写。 */
  text: string;
  /** 效力状态，接口返回的原样，如「现行有效」「已废止/失效」；接口没给时为「效力未知」。 */
  validity: string;
  /** 是否现行有效。为 false 时副屏醒目标注。 */
  inForce: boolean;
  /** 效力级别，如「法律」「司法解释」「地方性法规」；接口没给时为空字符串。 */
  level: string;
}

/**
 * 检索源的额度用完了：充值或额度恢复前，之后的每次检索都会失败。直播中和别的出错一样只报给检索指示；
 * 评测碰到它就停下，不再拿注定空手的检索跑完剩下的剧本。
 */
export class QuotaExhaustedError extends Error {
  override name = 'QuotaExhaustedError';
}

/**
 * 检索源说这一次暂不可用（法睿 3404）。单次只算这一次检索出错：积分够时也会偶尔出现，下一次又正常。
 * 但积分用尽后法睿也只回它、不再恢复，所以评测数连续出现几次，到数就按额度用完停下（见 src/eval/quota.ts）。
 * 检索实现本身不计数。
 */
export class SearchUnavailableError extends Error {
  override name = 'SearchUnavailableError';
}

export interface LawSearch {
  /** signal 触发时这次请求不再有人等：超时、切到下一位或直播结束。实现应随之中止请求。 */
  search(request: LawSearchRequest, signal?: AbortSignal): Promise<Statute[]>;
}
