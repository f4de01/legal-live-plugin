/**
 * 政府网站搜索：可替换的接口，补充赔偿标准、办事流程这类实务内容。
 * 第一个实现是独立的 DeepSeek Search 接口，不用大模型内置的联网搜索：结果必须掌握在程序手里。
 * 限定的政府网站域名由配置文件给出。
 */

import type { Region } from '../region.ts';

/** 搜索请求：由核心管线根据案情生成。 */
export interface GovSearchRequest {
  /** 待查的问题，一句话。 */
  query: string;
  /** 连麦者所在地；没识别出时为 null。 */
  region: Region | null;
}

/** 一条搜索结果：标题、来源链接、摘要，都是搜索接口返回的原样。 */
export interface GovPage {
  title: string;
  url: string;
  /** 摘要；接口没给时为空字符串。 */
  snippet: string;
}

export interface GovSearch {
  /** signal 触发时这次请求不再有人等：超时、切到下一位或直播结束。实现应随之中止请求。 */
  search(request: GovSearchRequest, signal?: AbortSignal): Promise<GovPage[]>;
}
