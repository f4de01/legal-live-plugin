import { describe, expect, it } from 'vitest';
import { quotaStopReport, watchQuota } from '../src/eval/quota.ts';
import { QuotaExhaustedError, SearchUnavailableError, type LawSearch } from '../src/law/search.ts';

type Reply = 'ok' | '3226' | '3404' | 'other';

/** 法规检索的替身：按顺序给出每次的结果，不联网。 */
function scripted(replies: Reply[]): LawSearch {
  let next = 0;
  return {
    async search() {
      const reply = replies[next++];
      if (reply === '3226') throw new QuotaExhaustedError('法睿检索失败：3226 您的积分额度已用尽');
      if (reply === '3404') throw new SearchUnavailableError('法睿检索失败：3404 开放能力暂不可用，请稍后重试');
      if (reply === 'other') throw new Error('15 秒没有返回');
      return [];
    },
  };
}

/** 依次检索，像管线那样吞下每次的错误（照出错处理），返回每次是否出错。 */
async function searchAll(law: LawSearch, times: number): Promise<boolean[]> {
  const failed: boolean[] = [];
  for (let i = 0; i < times; i += 1) {
    failed.push(await law.search({ query: '辞退 赔偿', region: null }).then(() => false, () => true));
  }
  return failed;
}

describe('评测：法规检索的额度用完时停下', () => {
  it('数下真发出的法规检索次数，出错的也算', async () => {
    const watch = watchQuota(scripted(['ok', '3404', 'other', 'ok']));
    await searchAll(watch.law, 4);
    expect(watch.searched()).toBe(4);
  });

  it('两次 3404 之间夹一次成功，评测不停，3404 那次照样算检索出错', async () => {
    const watch = watchQuota(scripted(['3404', 'ok', '3404', '3404']));
    expect(await searchAll(watch.law, 4)).toEqual([true, false, true, true]);
    expect(watch.stopped()).toBeNull();
  });

  it('连续两次 3404 之间夹一次别的错误，计数清零，评测不停', async () => {
    const watch = watchQuota(scripted(['3404', '3404', 'other', '3404', '3404']));
    await searchAll(watch.law, 5);
    expect(watch.stopped()).toBeNull();
  });

  it('连续 3 次 3404，评测停下，退出码 2，提示说明是连续 3404 并提醒先查积分', async () => {
    const watch = watchQuota(scripted(['ok', '3404', '3404', '3404']));
    await searchAll(watch.law, 4);
    const stop = watch.stopped();
    expect(stop).not.toBeNull();
    const report = quotaStopReport(stop!, ['劳动-辞退', '婚姻-彩礼'], 'evals/上一次');
    expect(report.exitCode).toBe(2);
    const text = report.lines.join('\n');
    expect(text).toContain('连续 3 次');
    expect(text).toContain('3404');
    expect(text).toContain('查积分');
    expect(text).toContain('评测停在「劳动-辞退」');
    expect(text).toContain('npm run eval -- --into "evals/上一次"');
  });

  it('一次 3226 就停下，退出码 2', async () => {
    const watch = watchQuota(scripted(['ok', '3226']));
    await searchAll(watch.law, 2);
    const stop = watch.stopped();
    expect(stop).not.toBeNull();
    const report = quotaStopReport(stop!, ['劳动-辞退'], 'evals/上一次');
    expect(report.exitCode).toBe(2);
    expect(report.lines.join('\n')).toContain('3226 您的积分额度已用尽');
  });
});
