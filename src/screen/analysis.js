// @ts-check
/**
 * 副屏「结论」和「依据」两块现在该画什么。
 *
 * 连麦者一直在说，新一轮法规和结论十几秒就来一次，律师却正照着上一版往下念。所以已经写完的一版留在屏上，
 * 标明「正在更新」，新的一版写完才整版换上：结论和它依据的法规一起换，屏上不会出现旧结论配新法规。
 * 屏上还没有写完的结论时（这一位的第一版），照旧边写边出。
 */

/** @typedef {import('../pipeline/types.ts').ScreenEvent} ScreenEvent */
/** @typedef {import('../pipeline/types.ts').Citation} Citation */
/** @typedef {import('../law/search.ts').Statute} Statute */

/**
 * 一版法规和依据它写的结论。statutes 为 null 是还没查回来；text 为空是还没开始写。
 * @typedef {{ statutes: readonly Statute[] | null, text: string, done: boolean, citations: readonly Citation[], interrupted: boolean }} Version
 */
/**
 * phase：waiting 还没有问题总结；no-question 连麦者还没说出法律问题；working 有法律问题。
 * shown 是屏上这一版；nextSince 是屏上这一版开始过时的时刻（毫秒），没过时时为 null；next 是正在写的新一版。
 * @typedef {{ phase: 'waiting' | 'no-question' | 'working', shown: Version, next: Version | null, nextSince: number | null }} Analysis
 */

/** @type {Version} */
const BLANK = Object.freeze({ statutes: null, text: '', done: false, citations: [], interrupted: false });

/** @type {Analysis} */
export const EMPTY_ANALYSIS = Object.freeze({ phase: 'waiting', shown: BLANK, next: null, nextSince: null });

/** 上一版最多留这么久（毫秒）：连麦者说个不停时新一版总被更新的一轮取代、写不完，过了这么久就改成边写边出。 */
export const KEEP_OLD_MS = 15_000;

/**
 * 收到一个事件后两块的样子；和这两块无关的事件原样返回。
 * @param {Analysis} state
 * @param {ScreenEvent} event
 * @returns {Analysis}
 */
export function analysisAfter(state, event) {
  switch (event.type) {
    case 'next-caller':
      return EMPTY_ANALYSIS;
    case 'summary': {
      const phase = event.noLegalQuestion ? 'no-question' : 'working';
      return phase === state.phase ? state : { ...state, phase };
    }
    case 'statutes': {
      const version = { ...BLANK, statutes: event.statutes };
      if (!state.shown.done) return { ...state, shown: version, next: null, nextSince: null };
      return { ...state, next: version, nextSince: state.nextSince ?? event.at };
    }
    case 'conclusion': {
      const version = {
        ...(state.next ?? state.shown),
        text: event.text,
        done: event.done,
        citations: event.done ? event.citations : [],
        interrupted: event.done && event.interrupted === true,
      };
      const keepOld = !event.done && state.next !== null && state.nextSince !== null && event.at - state.nextSince < KEEP_OLD_MS;
      return keepOld ? { ...state, next: version } : { ...state, shown: version, next: null, nextSince: null };
    }
    default:
      return state;
  }
}

/**
 * 结论分段：lead 是先给出的结果（能不能、要多少、怎么办），大字；body 是理由，小一号。位置都按 text 原文算，引用标注照旧对得上。
 * 模型常写成「结论：……」换行「分析：……」，这两个开头标签不画。只有一段时，第一句当结果；
 * 但还在写、又以「结论：」开头的，后面多半还有「分析：」那段，先整段当结果，不让字号写到一半变来变去。
 * @param {string} text
 * @param {boolean} done
 * @returns {{ kind: 'lead' | 'body', start: number, end: number }[]}
 */
export function conclusionParts(text, done) {
  /** @type {{ kind: 'lead' | 'body', start: number, end: number }[]} */
  const parts = [];
  for (const match of text.matchAll(/[^\n]+/g)) {
    const label = /^\s*(?:(?:结论|分析|理由)[：:])?\s*/.exec(match[0])?.[0].length ?? 0;
    const start = match.index + label;
    const end = match.index + match[0].length;
    if (start < end) parts.push({ kind: parts.length ? 'body' : 'lead', start, end });
  }
  const [only] = parts;
  if (only && parts.length === 1 && (done || !/^\s*结论[：:]/.test(text))) {
    const stop = text.indexOf('。', only.start) + 1;
    if (stop > 0 && stop < only.end) return [{ ...only, end: stop }, { kind: 'body', start: stop, end: only.end }];
  }
  return parts;
}
