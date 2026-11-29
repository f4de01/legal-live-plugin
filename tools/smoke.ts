/**
 * 冒烟检查：用本机假冒的 DeepSeek 接口跑一遍真实的回放命令，
 * 等副屏事件流里出现问题总结就算通过。不联网、不花钱，npm run check 里也跑。
 * 它覆盖主接缝测试碰不到的部分：DeepSeek 的流式解析、配置读取、副屏服务、回放命令本身。
 *
 *   npm run smoke
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseJsonObject } from '../src/json.ts';

const TIMEOUT_MS = 30_000;
const SCRIPT = 'scenarios/劳动-口头辞退.txt';

/** 假冒的 DeepSeek：记下收到的请求，回一段切成小块的流，最后一块不带换行也不发 [DONE]。 */
const requests: Record<string, unknown>[] = [];
const fakeDeepSeek = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
  req.on('end', () => {
    requests.push(parseJsonObject(body, "回放命令发来的请求"));
    const answer = JSON.stringify({
      gist: '冒烟检查的问题总结',
      facts: ['干了三年'],
      caseType: '劳动争议',
      followUps: [
        { question: '第二重要的追问', priority: 2 },
        { question: '最重要的追问', priority: 1 },
      ],
    });
    const lines: string[] = [];
    for (let i = 0; i < answer.length; i += 10) {
      lines.push(`data: ${JSON.stringify({ choices: [{ delta: { content: answer.slice(i, i + 10) } }] })}`);
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(lines.join('\n\n'));
  });
});
await new Promise<void>((resolve) => fakeDeepSeek.listen(0, '127.0.0.1', resolve));
const fakeAddress = fakeDeepSeek.address();
const fakePort = typeof fakeAddress === "object" && fakeAddress ? fakeAddress.port : 0;

const dir = mkdtempSync(join(tmpdir(), 'legal-live-smoke-'));
const configFile = join(dir, 'config.json');
writeFileSync(
  configFile,
  JSON.stringify({
    llm: { backend: 'deepseek', model: 'deepseek-flash' },
    backends: { deepseek: { apiKey: 'smoke', baseUrl: `http://127.0.0.1:${fakePort}` } },
    screen: { port: 0 },
  }),
);

const replay = spawn(process.execPath, ['--import', 'tsx', 'src/cli/replay.ts', SCRIPT, '--speed', '50', '--no-open'], {
  env: { ...process.env, LEGAL_LIVE_CONFIG: configFile },
  stdio: ['ignore', 'pipe', 'inherit'],
});

function finish(error?: string): never {
  replay.kill();
  fakeDeepSeek.close();
  if (error) {
    console.error(`冒烟检查失败：${error}`);
    process.exit(1);
  }
  console.log('冒烟检查通过');
  process.exit(0);
}
setTimeout(() => finish(`${TIMEOUT_MS / 1000} 秒内副屏没有收到问题总结`), TIMEOUT_MS).unref();
replay.on('exit', (code) => finish(`回放命令提前退出，退出码 ${code}`));

// 回放命令先打印副屏地址；连上事件流，等问题总结
let stdout = '';
replay.stdout.on('data', (chunk: Buffer) => {
  stdout += chunk.toString('utf8');
  const url = /副屏：(http\S+)/.exec(stdout)?.[1];
  if (url && !watching) {
    watching = true;
    void watchScreen(new URL('events', url));
  }
});
let watching = false;

async function watchScreen(url: URL) {
  const response = await fetch(url);
  if (!response.body) finish('副屏事件流没有内容');
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const bytes of response.body) {
    buffer += decoder.decode(bytes, { stream: true });
    for (const line of buffer.split('\n')) {
      if (!line.startsWith('data:')) continue;
      const event: unknown = JSON.parse(line.slice('data:'.length));
      if (typeof event === 'object' && event !== null && 'type' in event && event.type === 'summary') {
        checkSummary(event);
      }
    }
    buffer = buffer.slice(buffer.lastIndexOf('\n') + 1);
  }
}

function checkSummary(event: object) {
  const text = JSON.stringify(event);
  if (!text.includes('冒烟检查的问题总结')) finish(`问题总结内容不对：${text}`);
  if (!text.includes('"followUps":["最重要的追问","第二重要的追问"]')) finish(`追问没有按重要性排序：${text}`);
  const request = requests[0];
  if (request?.model !== 'deepseek-flash') finish(`请求里的模型不对：${String(request?.model)}`);
  if (JSON.stringify(request.thinking) !== '{"type":"disabled"}') finish('请求没有关闭思考');
  if (request.stream !== true) finish('请求没有开流式输出');
  finish();
}
