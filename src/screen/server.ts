import { readFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import type { ScreenEvent } from '../pipeline/types.ts';

/** 律师在副屏上能做的两个动作，副屏上没有别的可操作项。 */
export interface LawyerActions {
  nextCaller(): void;
  recheck(): void;
}

/**
 * 副屏：本机网页，用 Server-Sent Events 接收事件流。后连上的浏览器会先收到这一位连麦者的事件（切到下一位之前的不再重发）。
 * 律师的两个动作由网页 POST 到 /actions/next-caller 和 /actions/recheck。
 */
export interface ScreenServer {
  url: string;
  publish(event: ScreenEvent): void;
  /** 等第一个浏览器连上，最多等 timeoutMs。 */
  firstViewer(timeoutMs: number): Promise<void>;
  close(): Promise<void>;
}

const page = readFileSync(new URL('./index.html', import.meta.url), 'utf8');

const ACTIONS: Record<string, keyof LawyerActions> = {
  '/actions/next-caller': 'nextCaller',
  '/actions/recheck': 'recheck',
};

export async function startScreenServer(port = 4173, actions?: LawyerActions): Promise<ScreenServer> {
  const history: ScreenEvent[] = [];
  const viewers = new Set<ServerResponse>();
  let onFirstViewer: () => void = () => {};
  const viewerArrived = new Promise<void>((resolve) => (onFirstViewer = resolve));

  const send = (res: ServerResponse, event: ScreenEvent) => res.write(`data: ${JSON.stringify(event)}\n\n`);

  const server = createServer((req, res) => {
    if (req.url === '/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      for (const event of history) send(res, event);
      viewers.add(res);
      req.on('close', () => viewers.delete(res));
      onFirstViewer();
      return;
    }
    const action = req.url ? ACTIONS[req.url] : undefined;
    if (action) {
      // 只认副屏网页自己发来的：别的网页不能借律师的浏览器切人、重新查
      const origin = req.headers.origin;
      if (req.method !== 'POST' || !actions || (origin !== undefined && origin !== ownOrigin())) {
        res.writeHead(403).end();
        return;
      }
      actions[action]();
      res.writeHead(204).end();
      return;
    }
    if (req.url === '/' || req.url === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(page);
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  server.on('error', (error) => console.error('副屏服务出错：', error));
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  function ownOrigin() {
    return `http://127.0.0.1:${actualPort}`;
  }

  return {
    url: `${ownOrigin()}/`,
    publish(event) {
      // 切到下一位之后，后连上的浏览器不必再看上一位的内容，事件也不在内存里越攒越多
      if (event.type === 'next-caller') history.length = 0;
      history.push(event);
      for (const res of viewers) send(res, event);
    },
    firstViewer: (timeoutMs) =>
      Promise.race([viewerArrived, new Promise<void>((resolve) => setTimeout(resolve, timeoutMs).unref())]),
    close: () =>
      new Promise((resolve) => {
        for (const res of viewers) res.end();
        server.close(() => resolve());
      }),
  };
}
