/** 核心管线对外的类型：输入是转写片段，输出是发给副屏的事件。 */

import type { Statute } from '../law/search.ts';

export type Speaker = '连麦者' | '律师';

/** 一段转写：谁、在一次连麦开始后第几毫秒、说了什么。定稿之前的是临时片段。 */
export interface TranscriptSegment {
  speaker: Speaker;
  atMs: number;
  text: string;
  final: boolean;
}

/** 问题总结：一句话概括、已知关键事实、案由分类。 */
export interface CaseSummary {
  gist: string;
  facts: string[];
  caseType: string;
}

/** 发给副屏的事件。at 是时钟给出的发出时刻（毫秒），和片段里从连麦开始算的 atMs 不是一回事。 */
export type ScreenEvent =
  | { type: 'transcript'; at: number; segment: TranscriptSegment }
  | { type: 'summary'; at: number; summary: CaseSummary; followUps: string[] }
  /** 法规原文：检索接口返回的原样，现行有效的在前。statutes 为空表示未查到权威依据。 */
  | { type: 'statutes'; at: number; statutes: Statute[] };

export interface Clock {
  now(): number;
}
