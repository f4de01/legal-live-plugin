import type { Indicator } from '../pipeline/types.ts';

const HOUR = 60 * 60 * 1000;
/** 剩这么久以内就报提醒（ADR-0004）：给工程师留出一个续签的空当。 */
const WARN_WITHIN = 48 * HOUR;
const RENEW = '请工程师用 AltStore 续签';

/**
 * 「安装」标签：免费 Apple ID 签的 App 7 天过期（ADR-0004）。剩 2 天以内报提醒，写明还剩多久；更早时正常，副屏上不显示这个标签。
 * 只报提醒、不变红：过期前 App 照常能用。
 */
export function installIndicator(expiresAt: number, now: number): Indicator {
  const left = expiresAt - now;
  if (left > WARN_WITHIN) return { level: 'ok' };
  if (left <= 0) return { level: 'warning', reason: `签名已过期，${RENEW}` };
  const hours = Math.ceil(left / HOUR);
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  const shown = [days ? `${days} 天` : '', rest ? `${rest} 小时` : ''].filter(Boolean).join(' ');
  return { level: 'warning', reason: `签名还剩 ${shown}，${RENEW}` };
}
