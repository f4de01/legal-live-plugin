/**
 * 冒烟检查：用本机假冒的 DeepSeek 和通义法睿接口跑一遍真实的回放命令，
 * 等副屏事件流里出现问题总结、法规原文、政府网站搜索结果和写完的结论就算通过。不联网、不花钱，npm run check 里也跑。
 * 它覆盖主接缝测试碰不到的部分：DeepSeek 的流式解析、通义法睿的请求和返回解析、DeepSeek 搜索的请求和返回解析、
 * 配置读取、副屏服务、回放命令本身。
 *
 *   npm run smoke
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseJsonObject } from '../src/json.ts';

const TIMEOUT_MS = 30_000;
const SCRIPT = 'scenarios/劳动-口头辞退.txt';

// 条文里带全角空格和换行，验证原样上屏
const LAW_TEXT = '第四十七条　经济补偿按劳动者在本单位工作的年限，\n每满一年支付一个月工资的标准向劳动者支付。';

/** 假冒的结论：一条引用在检索结果里，一条不在。 */
const CONCLUSION = '能要赔偿。依照《中华人民共和国劳动合同法》第四十七条计算经济补偿；《中华人民共和国劳动法》第二十八条另有规定。';

/**
 * 假冒的法睿开放平台法规检索，照真实返回的样子（见 docs/接口/通义法睿.md）：
 * 条文在 lawSourceContent，segmentContent 是字符串 "[]"，效力级别是 JSON 字符串，条号可能带冒号，
 * 正文里的换行有时是字面的 \r\n。一条已失效的排在前；一篇没有条号的整篇文件、一条缺条文的，都应当被丢掉；
 * 一条现行有效的排在后，名称带版本后缀。
 */
const LAW_API_KEY = 'smoke-farui-key';
const lawRequests: { path: string; headers: Record<string, string | string[] | undefined>; body: Record<string, unknown> }[] = [];
function answerLawSearch(path: string, headers: Record<string, string | string[] | undefined>, body: string, res: ServerResponse) {
  lawRequests.push({ path, headers, body: parseJsonObject(body, '回放命令发给法睿的请求') });
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(
    JSON.stringify({
      code: 200,
      success: true,
      data: {
        records: [
          {
            lawDomain: {
              lawId: 'smoke-1',
              lawName: '国营企业辞退违纪职工暂行规定',
              lawOrder: '第二条：',
              lawTitle: '国营企业辞退违纪职工暂行规定第二条：',
              lawSourceContent: '第二条　企业对有下列行为之一的职工，\\r\\n可以辞退。',
              segmentContent: '[]',
              timeliness: '已废止/失效',
              potencyLevel: '{"level3Name":"","level2Name":"","level1Name":"行政法规","level1Id":"002"}',
            },
            similarity: '0.5',
          },
          {
            lawDomain: {
              lawName: '某市劳动争议典型案例汇编',
              lawOrder: '',
              lawTitle: '某市劳动争议典型案例汇编',
              lawSourceContent: '整篇文件，没有条号，应当被丢掉。',
              timeliness: '现行有效',
              potencyLevel: '{"level1Name":"地方规范性文件"}',
            },
            similarity: '0.4',
          },
          { lawDomain: { lawName: '缺条文的一条，应当被丢掉', lawOrder: '第一条' } },
          {
            lawDomain: {
              lawId: 'smoke-2',
              lawName: '中华人民共和国劳动合同法（2012年修正）',
              lawOrder: '第四十七条',
              lawTitle: '中华人民共和国劳动合同法（2012年修正）第四十七条',
              lawSourceContent: LAW_TEXT,
              timeliness: '现行有效',
              potencyLevel: '{"level3Name":"社会法","level2Name":"宪法和法律","level1Name":"法律","level1Id":"001"}',
            },
            similarity: '0.48',
          },
        ],
        total: 3,
        pageNum: 1,
        pageSize: 10,
        currentCount: 3,
      },
    }),
  );
}

/** 假冒的 DeepSeek 搜索：一条在政府网站域名下，一条不在（应当被丢掉），一条缺链接（应当被丢掉）。 */
const GOV_PAGE = { title: '苏州市工伤认定办事指南', url: 'https://hrss.suzhou.gov.cn/bszn/gsrd.shtml', snippet: '申请工伤认定应当提交……' };
const searchRequests: { headers: Record<string, string | string[] | undefined>; body: Record<string, unknown> }[] = [];
function answerSearch(headers: Record<string, string | string[] | undefined>, body: string, res: ServerResponse) {
  searchRequests.push({ headers, body: parseJsonObject(body, '回放命令发给 DeepSeek 搜索的请求') });
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(
    JSON.stringify({
      results: [
        { rerank_score: 2.1, ...GOV_PAGE, summary: '', content: '', site_name: null, site_icon: null, date: null, authority: 3 },
        { rerank_score: 1.9, title: '某律所：工伤赔偿标准', url: 'https://www.example.com/gs', snippet: '不在政府网站域名下' },
        { rerank_score: 1.5, title: '缺链接的一条' },
      ],
    }),
  );
}

/** 假冒的 DeepSeek 和法睿（/open/v1/law/search 归法睿，/v1/tools/search 归 DeepSeek 搜索）。DeepSeek 记下收到的请求，回一段切成小块的流，最后一块不带换行也不发 [DONE]。 */
const requests: Record<string, unknown>[] = [];
const fakeApis = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
  req.on('end', () => {
    if (req.url === '/open/v1/law/search') {
      answerLawSearch(req.url, req.headers, body, res);
      return;
    }
    if (req.url === '/v1/tools/search') {
      answerSearch(req.headers, body, res);
      return;
    }
    const request = parseJsonObject(body, '回放命令发来的请求');
    requests.push(request);
    // 不要 JSON 的是结论请求
    const answer = request.response_format === undefined ? CONCLUSION : JSON.stringify({
      gist: '冒烟检查的问题总结',
      facts: ['干了三年'],
      caseType: '劳动争议',
      region: { province: '江苏省', city: '苏州市' },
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
await new Promise<void>((resolve) => fakeApis.listen(0, '127.0.0.1', resolve));
const fakeAddress = fakeApis.address();
const fakePort = typeof fakeAddress === "object" && fakeAddress ? fakeAddress.port : 0;

const dir = mkdtempSync(join(tmpdir(), 'legal-live-smoke-'));
const configFile = join(dir, 'config.json');
writeFileSync(
  configFile,
  JSON.stringify({
    llm: { backend: 'deepseek', model: 'deepseek-flash' },
    lawSearch: { backend: 'farui' },
    govSearch: { backend: 'deepseek', domains: ['gov.cn'] },
    backends: {
      deepseek: { apiKey: 'smoke', baseUrl: `http://127.0.0.1:${fakePort}` },
      farui: { apiKey: LAW_API_KEY, endpoint: `http://127.0.0.1:${fakePort}` },
    },
    screen: { port: 0 },
  }),
);

const replay = spawn(process.execPath, ['--import', 'tsx', 'src/cli/replay.ts', SCRIPT, '--speed', '50', '--no-open'], {
  env: { ...process.env, LEGAL_LIVE_CONFIG: configFile },
  stdio: ['ignore', 'pipe', 'inherit'],
});

function stopAll() {
  replay.kill();
  fakeApis.close();
}

/** 通过和失败分成两个函数：失败必须写原因，漏写是类型错误，不会被当成通过。 */
function pass(): never {
  stopAll();
  console.log('冒烟检查通过');
  process.exit(0);
}

function fail(reason: string): never {
  stopAll();
  console.error(`冒烟检查失败：${reason || '（没写原因）'}`);
  process.exit(1);
}
setTimeout(() => fail(`${TIMEOUT_MS / 1000} 秒内副屏没有收到问题总结、法规原文、政府网站搜索结果和结论`), TIMEOUT_MS).unref();
replay.on('exit', (code) => fail(`回放命令提前退出，退出码 ${code}`));

// 回放命令先打印副屏地址；连上事件流，等问题总结、法规原文和写完的结论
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
  if (!response.body) fail('副屏事件流没有内容');
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const bytes of response.body) {
    buffer += decoder.decode(bytes, { stream: true });
    for (const line of buffer.split('\n')) {
      if (!line.startsWith('data:')) continue;
      const event: unknown = JSON.parse(line.slice('data:'.length));
      if (typeof event === 'object' && event !== null && 'type' in event) {
        if (event.type === 'summary') checkSummary(event);
        if (event.type === 'statutes') checkStatutes(event);
        if (event.type === 'gov') checkGov(event);
        if (event.type === 'conclusion' && 'done' in event && event.done === true) checkConclusion(event);
      }
      if (sawSummary && sawStatutes && sawGov && sawConclusion) pass();
    }
    buffer = buffer.slice(buffer.lastIndexOf('\n') + 1);
  }
}

let sawSummary = false;
let sawStatutes = false;
let sawConclusion = false;
let sawGov = false;

function checkSummary(event: object) {
  const text = JSON.stringify(event);
  if (!text.includes('冒烟检查的问题总结')) fail(`问题总结内容不对：${text}`);
  if (!text.includes('"followUps":["最重要的追问","第二重要的追问"]')) fail(`追问没有按重要性排序：${text}`);
  const request = requests[0];
  if (request?.model !== 'deepseek-flash') fail(`请求里的模型不对：${String(request?.model)}`);
  if (JSON.stringify(request.thinking) !== '{"type":"disabled"}') fail('请求没有关闭思考');
  if (request.stream !== true) fail('请求没有开流式输出');
  sawSummary = true;
}

function checkStatutes(event: object) {
  const expected = [
    // 名称原样上屏（带版本后缀），结论里不带后缀的引用照样核对通过
    { lawName: '中华人民共和国劳动合同法（2012年修正）', article: '第四十七条', text: LAW_TEXT, validity: '现行有效', inForce: true, level: '法律' },
    {
      lawName: '国营企业辞退违纪职工暂行规定',
      // 条号去掉冒号，字面的 \r\n 还原成换行
      article: '第二条',
      text: '第二条　企业对有下列行为之一的职工，\n可以辞退。',
      validity: '已废止/失效',
      inForce: false,
      level: '行政法规',
    },
  ];
  const text = JSON.stringify(event);
  if (!text.includes(`"statutes":${JSON.stringify(expected)}`)) fail(`法规原文不对：${text}`);
  const request = lawRequests[0];
  if (request?.path !== '/open/v1/law/search') fail(`法睿的请求路径不对：${String(request?.path)}`);
  if (request.headers.authorization !== LAW_API_KEY) fail(`法睿的请求没有原样带 API Key：${String(request.headers.authorization)}`);
  if (request.headers['x-acs-version'] !== '2026-10-19') fail(`法睿的请求版本不对：${String(request.headers['x-acs-version'])}`);
  const date = String(request.headers['x-acs-date']);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(date)) fail(`法睿的请求 x-acs-date 不是精确到秒的 UTC 时间：${date}`);
  const query = String(request.body.query);
  if (!['冒烟检查的问题总结', '江苏省苏州市', '劳动争议'].every((part) => query.includes(part))) {
    fail(`法睿的检索问题没带上问题总结、地域和案由：${query}`);
  }
  if (request.body.queryKeywords !== undefined) fail(`法睿的请求不该带 queryKeywords（会把结果筛得几乎不剩）：${JSON.stringify(request.body.queryKeywords)}`);
  const filter = JSON.stringify(request.body.lawFilterAndStatisticTree);
  if (!filter.includes('"法律"') || filter.includes('地方规范性文件')) fail(`法睿的请求没有按效力级别筛选：${filter}`);
  sawStatutes = true;
}

function checkGov(event: object) {
  const text = JSON.stringify(event);
  if (!text.includes(`"pages":${JSON.stringify([GOV_PAGE])}`)) fail(`政府网站搜索结果不对：${text}`);
  const request = searchRequests[0];
  if (request?.headers.authorization !== 'Bearer smoke') fail('DeepSeek 搜索的请求没有带密钥');
  const query = String(request.body.query);
  if (!query.endsWith('site:gov.cn')) fail(`DeepSeek 搜索没有限定政府网站域名：${query}`);
  if (!query.includes('江苏省苏州市')) fail(`DeepSeek 搜索没有带上地域：${query}`);
  if ([...query].length > 128) fail(`DeepSeek 搜索的 query 超过 128 字：${query}`);
  sawGov = true;
}

function checkConclusion(event: object) {
  if (!sawStatutes) fail('结论先于法规原文到达副屏');
  const text = JSON.stringify(event);
  if (!text.includes(JSON.stringify(CONCLUSION))) fail(`结论内容不对：${text}`);
  const checks = [...text.matchAll(/"check":"([a-z-]+)"/g)].map((m) => m[1]);
  if (checks.join(',') !== 'verified,unverified') fail(`引用核对不对：${text}`);
  const request = requests.find((r) => r.response_format === undefined);
  if (!JSON.stringify(request?.messages).includes('每满一年支付一个月工资')) fail('结论请求里没有带法规原文');
  sawConclusion = true;
}
