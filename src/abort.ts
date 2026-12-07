/**
 * 几个 signal 任一个取消，合起来的这个就取消，取消原因照第一个取消的那个。同 AbortSignal.any，
 * 但 iPadOS 16 的 WebView 里没有 AbortSignal.any（Safari 17.4 才有，#80 真机上每次请求都报 not a function），核心里一律用这个。
 * 合起来的取消后，挂在各个 signal 上的监听都摘掉；都没取消时监听留着，跟着那几个 signal 一起被回收。
 */
export function anySignal(signals: readonly AbortSignal[]): AbortSignal {
  const controller = new AbortController();
  const already = signals.find((signal) => signal.aborted);
  if (already) {
    controller.abort(already.reason);
    return controller.signal;
  }
  const listeners = signals.map((signal) => {
    const onAbort = () => {
      for (const [other, listener] of listeners) other.removeEventListener('abort', listener);
      controller.abort(signal.reason);
    };
    return [signal, onAbort] as const;
  });
  for (const [signal, listener] of listeners) signal.addEventListener('abort', listener);
  return controller.signal;
}
