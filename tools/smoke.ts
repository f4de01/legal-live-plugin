/**
 * 冒烟检查：用本机假冒的 DeepSeek 和通义法睿接口跑一遍真实的回放命令，
 * 等副屏事件流里出现问题总结、法规原文、政府网站搜索结果和写完的结论就算通过。不联网、不花钱，npm run check 里也跑。
 * 它覆盖主接缝测试碰不到的部分：DeepSeek 的流式解析、通义法睿的请求和返回解析、DeepSeek 搜索的请求和返回解析、
 * 配置读取、副屏服务、回放命令本身，以及回放结束后写进本机的文字记录。
 * 开跑前先确认不加 --all 的 npm run eval 只报预估积分、不跑。
 * 假法睿第一次返回 500：整条真实链路在外部接口出错时不退出，检索指示先报错、下一轮成功后恢复。
 *
 *   npm run smoke
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isRecord, parseJsonObject } from '../src/json.ts';
import { sameLawName } from '../src/pipeline/conclude.ts';

const TIMEOUT_MS = 30_000;
const SCRIPT = 'scenarios/劳动-口头辞退.txt';

/** 假冒的结论：一条引用在检索结果里，一条不在。 */
const CONCLUSION = '能要赔偿。依照《劳动人事争议仲裁办案规则》第五十条，违法解除的赔偿金适用终局裁决；《中华人民共和国劳动法》第二十八条另有规定。';

/**
 * 假冒的法睿开放平台法规检索：原样回放一次真实返回（npm run probe:law-search -- --save 录的），不手编。
 * 手编的假接口和解析代码出自同一份假设，文档写错时两边一起错、冒烟照样通过（#17 就是这样）。
 * 录制是不带地域、不带地方级别的一次请求（#51），替身模型因此不给地域、检索词也和录制的一样，管线发出的请求和录制的对得上。
 * 录制里 30 条：有没有条号的整篇文件（应当被丢掉）、效力级别是 JSON 字符串、正文换行是字面的 \r\n、时效有「已被修改」。
 */
const LAW_FIXTURE = parseJsonObject(readFileSync(new URL('./fixtures/farui-law-search.json', import.meta.url), 'utf8'), '法睿的录制');
const LAW_FIXTURE_REQUEST = isRecord(LAW_FIXTURE.request) ? LAW_FIXTURE.request : {};
/** 替身模型给的检索词：照录制请求的检索问题拆开（录制没带地域，检索问题就是检索词用空格连起来）。 */
const SEARCH_TERMS = String(LAW_FIXTURE_REQUEST.query).split(' ');
const LAW_API_KEY = 'smoke-farui-key';
/** 假问题总结给的案由；法睿的检索问题里不该出现它。 */
const CASE_TYPE = '劳动争议';
const lawRequests: { path: string; headers: Record<string, string | string[] | undefined>; body: Record<string, unknown> }[] = [];
function answerLawSearch(path: string, headers: Record<string, string | string[] | undefined>, body: string, res: ServerResponse) {
  lawRequests.push({ path, headers, body: parseJsonObject(body, '回放命令发给法睿的请求') });
  // 第一次故意出错：回放命令不能退出，检索指示先报法律检索出错，下一轮检索成功后恢复正常
  if (lawRequests.length === 1) {
    res.writeHead(500, { 'Content-Type': 'text/plain' }).end('冒烟检查故意出错');
    return;
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(LAW_FIXTURE.response));
}

/**
 * 假冒的 DeepSeek 搜索：原样回放一次真实返回（npm run probe:gov-search -- "口头辞退能不能要赔偿" --save 录的，5 条都在 gov.cn 下），
 * 后面追加两条手编的坏数据，验证本地过滤：一条不在政府网站域名下，一条缺链接，都应当被丢掉。
 * 录制是不带地域、条数和管线一样的一次请求（#55），替身模型因此不给地域、问题总结就是录制请求里的那句，管线发出的请求和录制的对得上。
 */
const SEARCH_FIXTURE = parseJsonObject(readFileSync(new URL('./fixtures/deepseek-search.json', import.meta.url), 'utf8'), 'DeepSeek 搜索的录制');
const SEARCH_FIXTURE_REQUEST = isRecord(SEARCH_FIXTURE.request) ? SEARCH_FIXTURE.request : {};
const recordedResults: unknown[] = isRecord(SEARCH_FIXTURE.response) && Array.isArray(SEARCH_FIXTURE.response.results) ? SEARCH_FIXTURE.response.results : [];
/** 替身模型给的问题总结：录制请求的查询去掉末尾的 site: 限定（录制没带地域，查询就是问题总结加 site: 限定）。 */
const GIST = String(SEARCH_FIXTURE_REQUEST.query).replace(/ site:.*$/, '');
const searchRequests: { headers: Record<string, string | string[] | undefined>; body: Record<string, unknown> }[] = [];
function answerSearch(headers: Record<string, string | string[] | undefined>, body: string, res: ServerResponse) {
  searchRequests.push({ headers, body: parseJsonObject(body, '回放命令发给 DeepSeek 搜索的请求') });
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(
    JSON.stringify({
      results: [
        ...recordedResults,
        { rerank_score: 1.9, title: '手编：某律所的工伤赔偿标准', url: 'https://www.example.com/gs', snippet: '不在政府网站域名下' },
        { rerank_score: 1.5, title: '手编：缺链接的一条' },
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
      gist: GIST,
      facts: ['干了三年'],
      caseType: CASE_TYPE,
      // 不给地域：剧本里连麦者没说所在地，法睿的录制也是不带地域的请求
      searchTerms: SEARCH_TERMS,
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
checkEvalGate();
const configFile = join(dir, 'config.json');
const recordsDir = join(dir, 'records');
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
    records: { dir: recordsDir },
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

/**
 * 整套评测的把关（#33）：不给剧本名、不加 --all 时只报预估积分，退出码 1。
 * 配置指向不存在的文件：把关一旦退化，评测会因读不到配置而退出，不会真的去检索、花掉约 5,000 积分。
 * 只看退出码分不出这两种退出，所以还要看提示只写在 stderr、stdout 是空的（放行时 stdout 打印预估后才读配置）。
 */
function checkEvalGate() {
  const run = spawnSync(process.execPath, ['--import', 'tsx', 'tools/eval.ts', '--out', join(dir, 'evals')], {
    env: { ...process.env, LEGAL_LIVE_CONFIG: join(dir, 'no-such-config.json') },
    encoding: 'utf8',
  });
  if (run.status === 1 && run.stdout === '' && run.stderr.includes('积分') && run.stderr.includes('--all')) return;
  fakeApis.close();
  console.error(`冒烟检查失败：不加 --all 的 npm run eval 应当只在 stderr 报预估积分、退出码 1。实际退出码 ${run.status}\nstdout：${run.stdout}\nstderr：${run.stderr}`);
  process.exit(1);
}

/** 通过和失败分成两个函数：失败必须写原因，漏写是类型错误，不会被当成通过。 */
function pass(): never {
  checkRecords();
  stopAll();
  console.log('冒烟检查通过');
  process.exit(0);
}

function fail(reason: string): never {
  stopAll();
  console.error(`冒烟检查失败：${reason || '（没写原因）'}`);
  process.exit(1);
}
setTimeout(
  () =>
    fail(
      sawAll()
        ? `${TIMEOUT_MS / 1000} 秒内回放命令没有退出：带 --no-open 时跑完应当自己退出，不留进程占着副屏端口`
        : `${TIMEOUT_MS / 1000} 秒内副屏没有收到问题总结、法规原文、政府网站搜索结果和结论`,
    ),
  TIMEOUT_MS,
).unref();
// 回放命令跑完会关掉副屏、退出；退出前发出的事件都已写进事件流，收齐了才算通过
let replayExited = false;
replay.on('exit', (code) => {
  if (code !== 0) fail(`回放命令退出码 ${code}`);
  replayExited = true;
  if (sawAll()) pass();
});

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
    // 只读完整的行：一条事件大过一块时（如 30 条法规），最后一段还没收完
    const complete = buffer.slice(0, buffer.lastIndexOf('\n') + 1);
    for (const line of complete.split('\n')) {
      if (!line.startsWith('data:')) continue;
      const event: unknown = JSON.parse(line.slice('data:'.length));
      if (typeof event === 'object' && event !== null && 'type' in event) {
        if (event.type === 'summary') checkSummary(event);
        if (event.type === 'statutes') checkStatutes(event);
        if (event.type === 'gov') checkGov(event);
        if (event.type === 'conclusion' && 'done' in event && event.done === true) checkConclusion(event);
        if (event.type === 'status') checkStatus(event);
      }
      if (sawAll() && replayExited) pass();
    }
    buffer = buffer.slice(buffer.lastIndexOf('\n') + 1);
  }
  if (!sawAll()) fail('副屏事件流结束了，还没收齐问题总结、法规原文、政府网站搜索结果和结论');
}

function sawAll() {
  return sawSummary && sawStatutes && sawGov && sawConclusion && sawRecovery;
}

/** 检索指示：先是法律检索出错（假法睿第一次返回 500），再恢复正常，之间没有别的变化。 */
const statusSeen: string[] = [];
let sawRecovery = false;
function checkStatus(event: object) {
  if (!('stage' in event) || event.stage !== 'search') fail(`核心管线只该报检索指示：${JSON.stringify(event)}`);
  statusSeen.push('reason' in event ? String(event.reason) : '正常');
  const [failed, recovered, ...rest] = statusSeen;
  if (!failed?.startsWith('法律检索出错')) fail(`检索指示应当先报法律检索出错：${JSON.stringify(statusSeen)}`);
  if (recovered !== undefined && recovered !== '正常') fail(`法律检索恢复后检索指示应当回到正常：${JSON.stringify(statusSeen)}`);
  if (rest.length) fail(`检索指示多变了几次：${JSON.stringify(statusSeen)}`);
  sawRecovery = recovered === '正常';
}

let sawSummary = false;
let sawStatutes = false;
let sawConclusion = false;
let sawGov = false;

function checkSummary(event: object) {
  const text = JSON.stringify(event);
  if (!text.includes(GIST)) fail(`问题总结内容不对：${text}`);
  // 没识别出地域：问所在地排第一，模型给的追问按重要性排在后面
  if (!text.includes('"followUps":["您在哪个城市？","最重要的追问","第二重要的追问"]')) fail(`追问没有按重要性排序，或没把问所在地排第一：${text}`);
  const request = requests[0];
  if (request?.model !== 'deepseek-flash') fail(`请求里的模型不对：${String(request?.model)}`);
  if (JSON.stringify(request.thinking) !== '{"type":"disabled"}') fail('请求没有关闭思考');
  if (request.stream !== true) fail('请求没有开流式输出');
  sawSummary = true;
}

function checkStatutes(event: object) {
  // 期望值是从录制的原始 JSON 里读出来的字段，不是解析代码的输出。
  // 录制是不带地域、不带地方级别的 30 条（#51），其中 8 篇没有条号的整篇文件应当丢掉；
  // 排序：现行有效的在前，再按法律、司法解释、行政法规、部门规章，同级的保持返回的顺序
  const law = (lawName: string, article: string, validity: string, level: string) => ({ lawName, article, validity, inForce: validity === '现行有效', level });
  const expected = [
    law('中华人民共和国劳动合同法（2012年修正）', '第四十八条', '现行有效', '法律'),
    law('中华人民共和国劳动合同法（2012年修正）', '第八十七条', '现行有效', '法律'),
    law('中华人民共和国劳动合同法（2012年修正）', '第八十五条', '现行有效', '法律'),
    law('中华人民共和国劳动法（2018年修正）', '第九十一条', '现行有效', '法律'),
    law('最高人民法院关于发布第32批指导性案例的通知', '第五条', '现行有效', '司法解释'),
    law('中华人民共和国劳动合同法实施条例', '第二十五条', '现行有效', '行政法规'),
    law('劳动保障监察条例', '第二十六条', '现行有效', '行政法规'),
    law('劳动人事争议仲裁办案规则', '第五十条', '现行有效', '部门规章'),
    law('中华人民共和国劳动合同法', '第四十八条', '已被修改', '法律'),
    law('中华人民共和国劳动合同法', '第八十七条', '已被修改', '法律'),
    law('中华人民共和国劳动合同法', '第八十五条', '已被修改', '法律'),
    law('中华人民共和国劳动法（2009年修正）', '第九十一条', '已被修改', '法律'),
    law('中华人民共和国劳动法', '第九十一条', '已被修改', '法律'),
    law('最高人民法院关于审理劳动争议案件适用法律问题的解释（一）', '第四十七条', '已被修改', '司法解释'),
    law('最高人民法院关于审理劳动争议案件适用法律若干问题的解释（四）', '第十二条', '已废止/失效', '司法解释'),
    law('最高人民法院关于审理劳动争议案件适用法律问题的解释（一）', '第一条', '已被修改', '司法解释'),
    law('最高人民法院关于审理劳动争议案件适用法律问题的解释（一）', '第四十六条', '已被修改', '司法解释'),
    law('最高人民法院关于审理劳动争议案件适用法律若干问题的解释（四）', '第五条', '已废止/失效', '司法解释'),
    law('最高人民法院关于审理劳动争议案件适用法律问题的解释（一）', '第四十五条', '已被修改', '司法解释'),
    law('最高人民法院关于审理劳动争议案件适用法律若干问题的解释', '第十五条', '已废止/失效', '司法解释'),
    law('最高人民法院关于审理劳动争议案件适用法律若干问题的解释（三）', '第十条', '已废止/失效', '司法解释'),
    law('劳动保障监察条例', '第二十六条', '已被修改', '行政法规'),
  ];
  const statutes: unknown = 'statutes' in event ? event.statutes : undefined;
  const shown = Array.isArray(statutes) ? statutes.map((s: unknown) => (isRecord(s) ? s : {})) : [];
  const summary = shown.map(({ lawName, article, validity, inForce, level }) => ({ lawName, article, validity, inForce, level }));
  if (JSON.stringify(summary) !== JSON.stringify(expected)) fail(`法规原文不对：${JSON.stringify(summary)}`);
  // 仲裁办案规则第五十条的录制正文里有字面的 \r\n
  const arbitration = String(shown.find((s) => sameLawName(String(s.lawName), '劳动人事争议仲裁办案规则'))?.text);
  if (!arbitration.startsWith('仲裁庭裁决案件时') || arbitration.includes('\\r\\n') || !arbitration.includes('\n')) {
    fail(`条文没有原样上屏，或字面的 \\r\\n 没还原成换行：${JSON.stringify(arbitration.slice(0, 80))}`);
  }
  const request = lawRequests[0];
  if (request?.path !== '/open/v1/law/search') fail(`法睿的请求路径不对：${String(request?.path)}`);
  if (request.headers.authorization !== LAW_API_KEY) fail(`法睿的请求没有原样带 API Key：${String(request.headers.authorization)}`);
  if (request.headers['x-acs-version'] !== '2026-10-19') fail(`法睿的请求版本不对：${String(request.headers['x-acs-version'])}`);
  const date = String(request.headers['x-acs-date']);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(date)) fail(`法睿的请求 x-acs-date 不是精确到秒的 UTC 时间：${date}`);
  const query = String(request.body.query);
  if (query.includes(CASE_TYPE)) fail(`法睿的检索问题不该拼上案由（会把劳动案带偏到仲裁程序）：${query}`);
  if (query.includes(GIST)) fail(`模型给了检索词，法睿的检索问题却还带着问题总结那句话：${query}`);
  if (request.body.queryKeywords !== undefined) fail(`法睿的请求不该带 queryKeywords（会把结果筛得几乎不剩）：${JSON.stringify(request.body.queryKeywords)}`);
  // 回放的返回要和发出的请求对得上：除了每次新编的 searchId，请求体和录制的一样（检索问题、每页条数、不带地方级别的效力级别）
  const withoutSearchId = (body: Record<string, unknown>) => JSON.stringify({ ...body, searchId: undefined });
  if (withoutSearchId(request.body) !== withoutSearchId(LAW_FIXTURE_REQUEST)) {
    fail(`法睿的请求和录制的请求对不上：${withoutSearchId(request.body)}，录制的是 ${withoutSearchId(LAW_FIXTURE_REQUEST)}`);
  }
  sawStatutes = true;
}

function checkGov(event: object) {
  // 期望值来自录制的原始返回：5 条都在 gov.cn 下，第一条的标题和来源如下；两条手编的坏数据应当被丢掉
  const pages: unknown = 'pages' in event ? event.pages : undefined;
  const shown = Array.isArray(pages) ? pages.map((p: unknown) => (isRecord(p) ? p : {})) : [];
  if (shown.length !== 5) fail(`政府网站搜索结果应为录制里的 5 条，实际 ${shown.length} 条：${JSON.stringify(shown.map((p) => p.title))}`);
  if (shown.some((p) => String(p.title).startsWith('手编'))) fail('不在政府网站域名下或缺链接的结果没有被丢掉');
  const first = shown[0];
  if (
    first?.title !== '“你被开除了”，能随便说吗？-山西省忻州市忻府区人民法院 - “你被开除了”，能随便说吗' ||
    !String(first.url).startsWith('https://xzxffy.shanxify.gov.cn/') ||
    !String(first.snippet).startsWith('无解除权限人员能否')
  ) {
    fail(`政府网站搜索第一条的标题、链接或摘要不对：${JSON.stringify(first)}`);
  }
  const request = searchRequests[0];
  if (request?.headers.authorization !== 'Bearer smoke') fail('DeepSeek 搜索的请求没有带密钥');
  // 回放的返回要和发出的请求对得上：请求体和录制的一样（只用问题总结、不带地名、限定 site:gov.cn、条数）
  if (JSON.stringify(request.body) !== JSON.stringify(SEARCH_FIXTURE_REQUEST)) {
    fail(`DeepSeek 搜索的请求和录制的请求对不上：${JSON.stringify(request.body)}，录制的是 ${JSON.stringify(SEARCH_FIXTURE_REQUEST)}`);
  }
  // 录制也是用 searchQuery 拼的，拼错了重录会跟着错；这两条不靠录制
  const query = String(request.body.query);
  if (!query.endsWith('site:gov.cn')) fail(`DeepSeek 搜索没有限定政府网站域名：${query}`);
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
  if (!JSON.stringify(request?.messages).includes('对单项裁决数额不超过当地月最低工资标准十二个月')) fail('结论请求里没有带法规原文');
  sawConclusion = true;
}

/** 回放结束时这一位连麦者的文字记录已经写下：一场直播一个文件夹，一位一份 Markdown，只有文字。 */
function checkRecords() {
  const files = readdirSync(recordsDir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
  if (files.length !== 1) fail(`文字记录应当是一位连麦者一份，实际 ${files.length} 份：${files.map((f) => f.name).join('、')}`);
  const file = files[0];
  if (!file?.name.endsWith('.md') || !file.name.startsWith('第1位') || !file.name.includes(GIST)) {
    fail(`文字记录的文件名不对，应当是「第1位 时间 问题总结.md」：${String(file?.name)}`);
  }
  const text = readFileSync(join(file.parentPath, file.name), 'utf8');
  const script = readFileSync(SCRIPT, 'utf8');
  const firstLine = /连麦者[：:]\s*(.+)/.exec(script)?.[1]?.trim() ?? '';
  const expected = [firstLine, '最重要的追问', '劳动人事争议仲裁办案规则 第五十条', CONCLUSION, '未核实'];
  const missing = expected.filter((part) => !part || !text.includes(part));
  if (missing.length) fail(`文字记录里缺了转写、追问、法规或结论：${missing.join('、')}`);
}
