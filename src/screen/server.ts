import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { ScreenEvent, Stage } from '../pipeline/types.ts';
import { parseJsonObject } from '../json.ts';
import { DEFAULT_KEYS, describeKeyBindings, parseKeyBindings, readKeyBindings, writeKeyBindings, type KeyBindings } from './keys.ts';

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
/** 配置页：改两个动作的快捷键。不从副屏上链过去，副屏上只有两个动作。 */
const settingsPage = readFileSync(new URL('./settings.html', import.meta.url), 'utf8');
/** 两个网页的脚本（浏览器里的 ES 模块），和网页一样启动时读进内存。 */
const scripts = new Map(
  ['screen.js', 'analysis.js', 'settings.js', 'key-rules.js', 'transcript.js', 'transport.js'].map((name) => [`/${name}`, readFileSync(new URL(`./${name}`, import.meta.url), 'utf8')]),
);

const ACTIONS: Record<string, keyof LawyerActions> = {
  '/actions/next-caller': 'nextCaller',
  '/actions/recheck': 'recheck',
};

export interface ScreenOptions {
  /** 快捷键绑定存在哪个文件；不给时用默认的 N 和 R，改了也不存。 */
  keysFile?: string;
}

export async function startScreenServer(port = 4173, actions?: LawyerActions, options: ScreenOptions = {}): Promise<ScreenServer> {
  const history: ScreenEvent[] = [];
  /** 每个环节最新的状态指示：反映外部依赖本身，不随切到下一位清掉，后连上的副屏先收到它们。 */
  const statuses = new Map<Stage, ScreenEvent>();
  let keys: KeyBindings = options.keysFile ? readKeyBindings(options.keysFile) : { ...DEFAULT_KEYS };
  const viewers = new Set<ServerResponse>();
  let onFirstViewer: () => void = () => {};
  const viewerArrived = new Promise<void>((resolve) => (onFirstViewer = resolve));

  const send = (res: ServerResponse, event: ScreenEvent) => res.write(`data: ${JSON.stringify(event)}\n\n`);
  /** 快捷键绑定走另一种事件：不是管线发的，也不随切到下一位清掉。 */
  const sendKeys = (res: ServerResponse) => res.write(`event: keys\ndata: ${JSON.stringify(describeKeyBindings(keys))}\n\n`);

  const server = createServer((req, res) => {
    if (req.url === '/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      sendKeys(res);
      for (const event of [...statuses.values(), ...history]) send(res, event);
      viewers.add(res);
      req.on('close', () => viewers.delete(res));
      onFirstViewer();
      return;
    }
    const action = req.url ? ACTIONS[req.url] : undefined;
    if (action) {
      // 只认副屏网页自己发来的：别的网页不能借律师的浏览器切人、重新查
      if (req.method !== 'POST' || !actions || !fromOwnPage(req)) {
        res.writeHead(403).end();
        return;
      }
      actions[action]();
      res.writeHead(204).end();
      return;
    }
    if (req.url === '/keys' && req.method === 'POST') {
      if (!fromOwnPage(req)) {
        res.writeHead(403).end();
        return;
      }
      void saveKeys(req, res);
      return;
    }
    if (req.url === '/keys' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(describeKeyBindings(keys)));
      return;
    }
    const script = req.url ? scripts.get(req.url) : undefined;
    if (script !== undefined) {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
      res.end(script);
      return;
    }
    if (req.url === '/settings') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(settingsPage);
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
  /** 浏览器发 POST 时都带 Origin；不带的是本机的命令行工具，也认。 */
  function fromOwnPage(req: IncomingMessage) {
    return req.headers.origin === undefined || req.headers.origin === ownOrigin();
  }

  /** 配置页保存新绑定：不合格的说明原因、不保存；合格的存进本机。 */
  async function saveKeys(req: IncomingMessage, res: ServerResponse) {
    let body = '';
    for await (const chunk of req) body += String(chunk);
    let parsed: ReturnType<typeof parseKeyBindings>;
    try {
      parsed = parseKeyBindings(parseJsonObject(body, '快捷键绑定'));
    } catch {
      parsed = { error: '绑定的格式不对' };
    }
    if ('error' in parsed) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }).end(parsed.error);
      return;
    }
    try {
      if (options.keysFile) writeKeyBindings(options.keysFile, parsed);
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }).end(`没存进本机：${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    keys = parsed;
    for (const viewer of viewers) sendKeys(viewer);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(describeKeyBindings(keys)));
  }

  return {
    url: `${ownOrigin()}/`,
    publish(event) {
      // 切到下一位之后，后连上的浏览器不必再看上一位的内容，事件也不在内存里越攒越多
      if (event.type === 'next-caller') history.length = 0;
      if (event.type === 'status') statuses.set(event.stage, event);
      else history.push(event);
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
