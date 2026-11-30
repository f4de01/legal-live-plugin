import { QuotaExhaustedError, SearchUnavailableError, type LawSearch } from '../law/search.ts';

/**
 * 连续几次「暂不可用」（法睿 3404）算额度用完。积分够时 13 次串行检索里也见过 3 次零散的 3404，
 * 但都没有连着出现（#16）；积分用尽后则一直是 3404、不再恢复（#10）。
 * 误停了用 --into 补跑即可；不停的话剩下的剧本都是空手检索，结果白跑。
 */
export const CONSECUTIVE_UNAVAILABLE_LIMIT = 3;

/** 评测为什么停下：一次积分用尽，或连续几次暂不可用。error 是最后那次检索的错误。 */
export interface QuotaStop {
  error: Error;
  consecutiveUnavailable: number | null;
}

/**
 * 包住法规检索，看额度是否用完：碰到积分用尽立刻记下；暂不可用连续到数也记下。
 * 中间任何一次检索成功或报别的错，连续计数清零。错误照样抛给管线，这一轮照出错处理。
 * searched 是真发出的检索次数，出错的、停下时手上那段的也算。
 */
export function watchQuota(law: LawSearch): { law: LawSearch; stopped: () => QuotaStop | null; searched: () => number } {
  let stop: QuotaStop | null = null;
  let unavailable = 0;
  let searched = 0;
  return {
    stopped: () => stop,
    searched: () => searched,
    law: {
      async search(request, signal) {
        searched += 1;
        try {
          const statutes = await law.search(request, signal);
          unavailable = 0;
          return statutes;
        } catch (error) {
          if (error instanceof SearchUnavailableError) {
            unavailable += 1;
            if (unavailable >= CONSECUTIVE_UNAVAILABLE_LIMIT) stop ??= { error, consecutiveUnavailable: unavailable };
          } else {
            unavailable = 0;
            if (error instanceof QuotaExhaustedError) stop ??= { error, consecutiveUnavailable: null };
          }
          throw error;
        }
      },
    },
  };
}

/** 停下时打印的提示和退出码。missing 是没跑完的剧本，第一段就是停在的那段（不记）。 */
export function quotaStopReport(stop: QuotaStop, missing: string[], outDir: string): { lines: string[]; exitCode: 2 } {
  const cause = stop.consecutiveUnavailable
    ? `连续 ${stop.consecutiveUnavailable} 次法规检索返回暂不可用（${stop.error.message}），按积分用尽算；先去站点查积分，积分还有就是法睿临时故障，直接补跑`
    : stop.error.message;
  return {
    exitCode: 2,
    lines: [
      `\n法律检索的额度用完了（${cause}），评测停在「${missing[0] ?? ''}」，这一段不记。`,
      `没跑的 ${missing.length} 段：${missing.join('、')}`,
      `充值或额度恢复后接着跑：npm run eval -- --into "${outDir}"`,
    ],
  };
}
