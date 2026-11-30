/**
 * 实时直播（npm run live）的耗时：三段式输出各自从触发到上副屏、每一路语音识别的定稿延迟，退出时报一张表（#49）。
 * 三段耗时的算法和评测共用（roundTimings、distribution），只是这里一场直播算一段。
 */
import type { RoundInfo, ScreenEvent, Speaker } from '../pipeline/types.ts';
import { roundTimings, type Observed } from './measure.ts';
import { distribution, secondsText, spread, STAGE_INFO, STAGES } from './run.ts';

export interface LiveLatency {
  /** 核心管线发给副屏的一个事件，和它所属的那一轮。 */
  observe(event: ScreenEvent, round?: RoundInfo): void;
  /** 一路送出一句定稿片段：lagMs 是这一句最后一个字说完到定稿送出隔了多久。 */
  finalized(speaker: Speaker, lagMs: number): void;
  /** Markdown 表格，终端里直接看也看得懂。 */
  report(): string;
}

const SPEAKERS: readonly Speaker[] = ['连麦者', '律师'];

export function createLiveLatency(): LiveLatency {
  // 只留属于某一轮的事件：两小时的转写片段不用存
  const observed: Observed[] = [];
  const lags: Record<Speaker, number[]> = { 连麦者: [], 律师: [] };
  return {
    observe(event, round) {
      if (round) observed.push({ event, round });
    },
    finalized(speaker, lagMs) {
      lags[speaker].push(lagMs);
    },
    report() {
      const rounds = roundTimings(observed);
      return [
        '## 耗时：从触发到上副屏',
        '',
        '| 段 | 目标 | 上屏轮数 | 没上屏 | 中位 | 九成分位 | 最长 | 达标 |',
        '| --- | --- | --- | --- | --- | --- | --- | --- |',
        ...STAGES.map((stage) => {
          const d = distribution([rounds], stage);
          return `| ${STAGE_INFO[stage].name} | ${d.targetMs / 1000} 秒 | ${d.count} | ${d.missed} | ${secondsText(d.p50)} | ${secondsText(d.p90)} | ${secondsText(d.max)} | ${d.withinTarget}/${d.count + d.missed} |`;
        }),
        '',
        '触发是引起这一轮问题总结的那句定稿片段送进核心管线的时刻，和评测的算法相同；「没上屏」是出错或超时、之后也没有更新的一轮补上的。',
        '',
        '## 语音识别的定稿延迟：一句最后一个字说完到定稿片段送出',
        '',
        '| 路 | 句数 | 中位 | 九成分位 | 最长 |',
        '| --- | --- | --- | --- | --- |',
        ...SPEAKERS.map((speaker) => {
          const s = spread(lags[speaker]);
          return `| ${speaker} | ${s.count} | ${secondsText(s.p50)} | ${secondsText(s.p90)} | ${secondsText(s.max)} |`;
        }),
        '',
        '连麦者说完到上副屏，约等于连麦者一路的定稿延迟加上上表的耗时。',
      ].join('\n');
    },
  };
}
