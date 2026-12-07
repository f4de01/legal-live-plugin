/**
 * 本机替身服务器（#81）：在开发机上冒充 DeepSeek（大模型、政府网站搜索）和法睿，让 iPad App 不花钱地回放剧本。
 * iPad 的设置页里把 DeepSeek 地址和法睿地址都填成这里打印的地址、密钥随便填（不能空），选「设置里的后端」回放。
 *
 *   npm run stand-in [-- --port 8787]
 *
 * 法规检索和政府网站搜索原样回放 tools/fixtures/ 里的真实录制，不手编（见 tools/smoke.ts 开头的说明）。
 * 大模型按请求要不要 JSON 分辨：要 JSON 的回问题总结，不要的回结论；都按 SSE 一小块一小块地隔一会儿送，副屏上看得出边写边出。
 * 不管收到什么剧本都回同一份问题总结和结论：它只验 iPad 上的链路（代发、流式、文字记录），不验分析的好坏。
 * 不记请求头（里面有密钥），只记路径和请求体，给测试看。
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isRecord, parseJsonObject } from '../src/json.ts';

const fixture = (name: string) => parseJsonObject(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'), name);

const LAW_FIXTURE = fixture('farui-law-search.json');
const SEARCH_FIXTURE = fixture('deepseek-search.json');
const lawRequest = isRecord(LAW_FIXTURE.request) ? LAW_FIXTURE.request : {};
const searchRequest = isRecord(SEARCH_FIXTURE.request) ? SEARCH_FIXTURE.request : {};

/** 替身的问题总结：检索词、问题总结照录制的请求给，管线发出的检索和录制的对得上。 */
const SUMMARY = JSON.stringify({
  gist: String(searchRequest.query).replace(/ site:.*$/, ''),
  facts: ['替身服务器给的已知事实'],
  caseType: '劳动争议',
  searchTerms: String(lawRequest.query).split(' '),
  followUps: [{ question: '您在哪个城市？', priority: 1 }],
});
const CONCLUSION = '替身服务器的结论：能要赔偿。依照《中华人民共和国劳动合同法》第八十七条，用人单位违法解除劳动合同的，应当依照经济补偿标准的二倍向劳动者支付赔偿金。';

export interface StandInOptions {
  /** 监听的地址：iPad 要连就得是 0.0.0.0，测试用 127.0.0.1。 */
  host: string;
  /** 0 时随便挑一个空闲端口。 */
  port: number;
  /** 大模型的 SSE 每块之间隔多久（毫秒）。 */
  chunkDelayMs: number;
}

export interface StandIn {
  /** 本机访问的地址，如 http://127.0.0.1:8787。 */
  url: string;
  port: number;
  /** 收到的请求：路径和请求体，不含请求头。 */
  requests: { path: string; body: Record<string, unknown> }[];
  close(): Promise<void>;
}

export async function startStandIn({ host, port, chunkDelayMs }: StandInOptions): Promise<StandIn> {
  const requests: StandIn['requests'] = [];
  const server = createServer((req, res) => {
    let text = '';
    req.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
    req.on('end', () => {
      const path = req.url ?? '';
      let body: Record<string, unknown>;
      try {
        body = parseJsonObject(text, '请求体');
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }).end('替身服务器只认 JSON 请求体');
        return;
      }
      requests.push({ path, body });
      if (path === '/open/v1/law/search') {
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(LAW_FIXTURE.response));
      } else if (path === '/v1/tools/search') {
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(SEARCH_FIXTURE.response));
      } else if (path === '/chat/completions') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        void streamAnswer(body.response_format === undefined ? CONCLUSION : SUMMARY, chunkDelayMs, (line) => res.write(line)).then(() => res.end());
      } else {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end(`替身服务器不认识的地址：${path}`);
      }
    });
  });
  await new Promise<void>((done) => server.listen(port, host, done));
  const address = server.address();
  const bound = typeof address === 'object' && address ? address.port : port;
  return {
    url: `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${bound}`,
    port: bound,
    requests,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}

/** 回答切成每块 10 个字的 SSE，隔 delayMs 送一块，最后 [DONE]。 */
async function streamAnswer(answer: string, delayMs: number, write: (line: string) => void): Promise<void> {
  for (let i = 0; i < answer.length; i += 10) {
    write(`data: ${JSON.stringify({ choices: [{ delta: { content: answer.slice(i, i + 10) } }] })}\n\n`);
    await new Promise((done) => setTimeout(done, delayMs));
  }
  write('data: [DONE]\n\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const portArg = process.argv.indexOf('--port');
  const port = portArg >= 0 ? Number(process.argv[portArg + 1]) : 8787;
  const standIn = await startStandIn({ host: '0.0.0.0', port, chunkDelayMs: 200 });
  const lan = Object.values(networkInterfaces())
    .flat()
    .flatMap((info) => (info && info.family === 'IPv4' && !info.internal ? [info.address] : []));
  console.log(`替身服务器在端口 ${standIn.port} 上等着（不花钱，不联网）。iPad 的设置页里，DeepSeek 地址和法睿地址都填：`);
  for (const ip of lan) console.log(`  http://${ip}:${standIn.port}`);
  console.log('密钥随便填，不能空。Ctrl+C 停。');
  // 只打路径，不打请求头：设置页里要是填了真密钥，也不会出现在这里
  let seen = 0;
  setInterval(() => {
    for (; seen < standIn.requests.length; seen += 1) console.log(`收到 ${standIn.requests[seen]?.path ?? ''}`);
  }, 500);
}
