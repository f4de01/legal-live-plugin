import { readFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import type { ScreenEvent } from '../pipeline/types.ts';

/** 副屏：本机网页，用 Server-Sent Events 接收事件流。后连上的浏览器会先收到已发过的事件。 */
export interface ScreenServer {
  url: string;
  publish(event: ScreenEvent): void;
  /** 等第一个浏览器连上，最多等 timeoutMs。 */
  firstViewer(timeoutMs: number): Promise<void>;
  close(): Promise<void>;
}

const page = readFileSync(new URL('./index.html', import.meta.url), 'utf8');

export async function startScreenServer(port = 4173): Promise<ScreenServer> {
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

  return {
    url: `http://127.0.0.1:${actualPort}/`,
    publish(event) {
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
