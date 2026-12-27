/** 核心管线对外的类型：输入是转写片段，输出是发给副屏的事件。 */

import type { GovPage } from '../gov/search.ts';
import type { Statute } from '../law/search.ts';
import type { Region } from '../region.ts';

export type Speaker = '连麦者' | '律师';

/**
 * 一段转写：谁、在一次连麦开始后第几毫秒、说了什么。定稿之前的是临时片段。
 * id 是片段编号：定稿片段和被它替换的临时片段相同，不同的转写片段不同（同一个转写来源给出的片段之间不重复，识别器重开一路也一样）；副屏按它替换。
 */
export interface TranscriptSegment {
  id: string;
  speaker: Speaker;
  atMs: number;
  text: string;
  final: boolean;
}

/** 问题总结：一句话概括、已知关键事实、案由分类、地域（没识别出时为 null）。 */
export interface CaseSummary {
  gist: string;
  facts: string[];
  caseType: string;
  region: Region | null;
}

/** 发给副屏的事件。at 是时钟给出的发出时刻（毫秒），和片段里从连麦开始算的 atMs 不是一回事。 */
export type ScreenEvent =
  | { type: 'transcript'; at: number; segment: TranscriptSegment }
  /**
   * regionLabel 是副屏只读地域标签上的字，如「江苏省苏州市」，没识别出地域时为「全国」。
   * noLegalQuestion：连麦者还没说出法律问题（调试设备、问路、寒暄），这一轮没有追问，也不检索、不写结论。
   */
  | { type: 'summary'; at: number; summary: CaseSummary; regionLabel: string; followUps: string[]; noLegalQuestion?: true }
  /** 法规原文：检索接口返回的原样（过长的条文截短并写明），现行有效的在前。statutes 为空表示未查到权威依据。 */
  | { type: 'statutes'; at: number; statutes: Statute[] }
  /** 政府网站搜索的结果，副屏排在法规原文之后。pages 为空表示没搜到。 */
  | { type: 'gov'; at: number; pages: GovPage[] }
  /**
   * 结论：生成中每来一块就发一次，text 是到目前为止的全文；生成完再发一次 done 为 true 的，带引用核对。
   * 写到一半大模型后端出错或超时的，也发 done 为 true 的，带 interrupted，核对已写出的部分。
   */
  | { type: 'conclusion'; at: number; text: string; done: false }
  | { type: 'conclusion'; at: number; text: string; done: true; citations: Citation[]; interrupted?: true }
  /** 律师切到下一位：副屏清空，等新的一位说话。 */
  | { type: 'next-caller'; at: number }
  /**
   * 状态指示变了：见 Indicator。只在变化时发；不清屏、不挡内容，切到下一位也不重置，不写进文字记录。
   */
  | ({ type: 'status'; at: number; stage: Stage } & Indicator);

/**
 * 一个状态指示现在的样子：正常；提醒（不算故障、只可能有问题，律师自己判断要不要叫工程师，如连麦者一路长时间没声音）；
 * 或出错（reason 写明哪个依赖出了什么错，供律师念给工程师听）。目前只有采集指示会报提醒。
 */
export type Indicator = { level: 'ok' } | { level: 'warning' | 'error'; reason: string };

/**
 * 副屏顶部三个状态指示对应的环节：采集（两路声音）、识别（语音转文字）、检索（转写之后的一切外部依赖：大模型后端、法律检索、政府网站搜索）。
 * 核心管线只报检索；采集和识别由各自的模块报。
 * iPad 上还有第四个「安装」（App 的签名快到期，src/ipad/install.ts），只报提醒，正常时副屏上不显示。
 */
export type Stage = 'capture' | 'recognition' | 'search' | 'install';

/** 一次连麦的文字记录：这一位在副屏上出现过的内容和律师的动作，按先后排。只有文字，没有音频。 */
export interface CallRecord {
  /** 时钟给出的开始和结束时刻（毫秒）：开始是上一位切走（或管线启动）的那一刻，结束是切到下一位或直播结束的那一刻。 */
  startedAt: number;
  endedAt: number;
  entries: RecordEntry[];
}

/**
 * 记录里的一条：定稿的转写片段、每一版问题总结和追问、法规原文、政府网站搜索结果、写完的结论，以及律师要求重新查。
 * no-legal-question 是这一位已经有过法律问题之后、模型认为没有法律问题的一轮：副屏不变，只记下这一版问题总结。
 */
export type RecordEntry =
  | Extract<ScreenEvent, { type: 'transcript' | 'summary' | 'statutes' | 'gov' }>
  | Extract<ScreenEvent, { type: 'conclusion'; done: true }>
  | { type: 'recheck'; at: number }
  | { type: 'no-legal-question'; at: number; summary: CaseSummary; regionLabel: string };

/**
 * 结论里的一处法条引用。cited 是结论里的原文，start 是它在结论全文里的位置。check 是引用核对的结果：
 * - verified：法规名称和条号出现在本次检索结果里，且现行有效；
 * - not-in-force：出现在本次检索结果里，但检索结果标明已失效或已修订；
 * - unverified：本次检索结果里没有，保留在结论里，副屏醒目标成「未核实」。
 */
export type Citation =
  | { cited: string; start: number; check: 'verified' | 'not-in-force'; statute: Statute }
  | { cited: string; start: number; check: 'unverified' };

/**
 * 副屏上一条内容属于哪一轮三段式输出，随问题总结、法规原文、政府网站搜索结果和结论一起交给 emit，副屏不用，评测按它算耗时。
 * triggeredAt 是时钟给出的触发时刻：这一轮所依据的对话里，最后一句实质更新说完（进管线）的那一刻；重新查的轮次是律师按下的那一刻。
 * id 越大越新，重新查也编新号。
 */
export interface RoundInfo {
  id: number;
  triggeredAt: number;
}

export interface Clock {
  now(): number;
}
