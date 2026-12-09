/**
 * 宿主接口（#78）：给 iPad 打的核心包配一个假宿主跑剧本。核心只经宿主发网络请求、写文字记录、读配置，
 * 假宿主的网络请求原样回放法睿和 DeepSeek 搜索的真实录制，大模型的回答按请求要不要 JSON 分辨。
 */
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import type { CoreConfig } from '../src/core-config.ts';
import type { Host } from '../src/host.ts';
import type { ScreenEvent } from '../src/pipeline/types.ts';
import { parseJsonObject } from '../src/json.ts';
import { buildIpadCore, classesBundledTwice } from '../tools/build-ipad.ts';

type CoreModule = typeof import('../src/core.ts');

let bundleDir = '';
let core: CoreModule;

beforeAll(async () => {
  bundleDir = mkdtempSync(join(tmpdir(), 'legal-live-ipad-'));
  await buildIpadCore(bundleDir);
  core = await import(pathToFileURL(join(bundleDir, 'core.js')).href);
}, 30_000);

const SCRIPT = readFileSync(new URL('../scenarios/劳动-口头辞退.txt', import.meta.url), 'utf8');
const fixture = (name: string) => parseJsonObject(readFileSync(new URL(`../tools/fixtures/${name}`, import.meta.url), 'utf8'), name);
const LAW_FIXTURE = fixture('farui-law-search.json');
const SEARCH_FIXTURE = fixture('deepseek-search.json');

/** 宿主给的配置只有核心用得到的四项，没有电脑专用的 records、capture 等。 */
const CONFIG: CoreConfig = {
  llm: { backend: 'deepseek', model: 'deepseek-flash' },
  lawSearch: { backend: 'farui' },
  govSearch: { backend: 'deepseek', domains: ['gov.cn'] },
  backends: {
    deepseek: { apiKey: 'fake-deepseek', baseUrl: 'https://deepseek.fake' },
    farui: { apiKey: 'fake-farui', endpoint: 'https://farui.fake' },
  },
};

const SUMMARY = JSON.stringify({
  gist: '连麦者被公司口头辞退，想知道能不能要赔偿',
  facts: ['干了三年'],
  caseType: '劳动争议',
  searchTerms: ['口头辞退', '赔偿'],
  followUps: [{ question: '您在哪个城市？', priority: 1 }],
});
const CONCLUSION = '能要赔偿。依照《中华人民共和国劳动合同法》第八十七条，违法解除要付赔偿金。';

/** 一段 SSE：把回答切成几块，每块一行 data。 */
function sse(answer: string): string[] {
  const lines: string[] = [];
  for (let i = 0; i < answer.length; i += 10) {
    lines.push(`data: ${JSON.stringify({ choices: [{ delta: { content: answer.slice(i, i + 10) } }] })}\n\n`);
  }
  return [...lines, 'data: [DONE]\n\n'];
}

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

interface FakeHost extends Host {
  records: { folder: string; file: string; text: string }[];
  urls: string[];
}

/** 假宿主。conclusionStream 给了就用它回结论请求（流式测试用），否则一次给完；config 是宿主给核心的配置，未经校验。 */
function fakeHost(conclusionStream?: () => ReadableStream<Uint8Array>, config: unknown = CONFIG): FakeHost {
  const records: FakeHost['records'] = [];
  const urls: string[] = [];
  return {
    records,
    urls,
    configSource: '设置',
    readConfig: () => Promise.resolve(config),
    writeRecord(folder, file, text) {
      records.push({ folder, file, text });
      return Promise.resolve(`${folder}/${file}`);
    },
    fetch(url, init) {
      const href = String(url);
      urls.push(href);
      const json = (value: unknown) => Promise.resolve(new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } }));
      if (href === 'https://farui.fake/open/v1/law/search') return json(LAW_FIXTURE.response);
      if (href === 'https://deepseek.fake/v1/tools/search') return json(SEARCH_FIXTURE.response);
      if (href === 'https://deepseek.fake/chat/completions') {
        const body = parseJsonObject(String(init.body), '核心发给大模型的请求');
        const stream = body.response_format === undefined
          ? (conclusionStream?.() ?? streamOf(sse(CONCLUSION)))
          : streamOf(sse(SUMMARY));
        return Promise.resolve(new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } }));
      }
      return Promise.reject(new Error(`假宿主不认识的地址：${href}`));
    },
  };
}

describe('宿主接口：iPad 核心包配假宿主', () => {
  it('喂一段剧本，副屏收到问题总结、法规原文、政府网站和写完的结论，文字记录经宿主写出', async () => {
    const host = fakeHost();
    const events: ScreenEvent[] = [];
    const live = await core.startCore(host, { emit: (event) => events.push(event), log: () => {} });
    for (const segment of core.parseScript(SCRIPT)) live.pipeline.ingest(segment);
    await live.pipeline.idle();
    await live.end();

    const summary = events.find((e) => e.type === 'summary');
    expect(summary?.type === 'summary' && summary.summary.gist).toBe('连麦者被公司口头辞退，想知道能不能要赔偿');
    const statutes = events.findLast((e) => e.type === 'statutes');
    expect(statutes?.type === 'statutes' && statutes.statutes.length).toBeGreaterThan(0);
    const gov = events.findLast((e) => e.type === 'gov');
    expect(gov?.type === 'gov' && gov.pages.length).toBeGreaterThan(0);
    const done = events.findLast((e) => e.type === 'conclusion' && e.done);
    expect(done?.type === 'conclusion' && done.text).toBe(CONCLUSION);

    expect(host.records).toHaveLength(1);
    const [record] = host.records;
    expect(record?.file).toMatch(/^第1位 .*\.md$/);
    expect(record?.text).toContain('就是口头说的，在办公室当面说的');
    expect(record?.text).toContain(CONCLUSION);
    // 三个外部依赖都经宿主发出
    expect(new Set(host.urls)).toEqual(new Set([
      'https://deepseek.fake/chat/completions',
      'https://farui.fake/open/v1/law/search',
      'https://deepseek.fake/v1/tools/search',
    ]));
  });

  it('结论的流式返回经宿主逐段到达，副屏上结论边写边出', async () => {
    const [head, tail] = ['能要赔偿。依照《中华人民共和国劳动合同法》', '第八十七条，违法解除要付赔偿金。'];
    const encoder = new TextEncoder();
    let send: ReadableStreamDefaultController<Uint8Array> | undefined;
    const host = fakeHost(() => new ReadableStream({ start: (controller) => void (send = controller) }));
    const events: ScreenEvent[] = [];
    const live = await core.startCore(host, { emit: (event) => events.push(event), log: () => {} });
    for (const segment of core.parseScript(SCRIPT)) live.pipeline.ingest(segment);

    // 结论请求发出后只给前半段：副屏先看到前半段，还没写完
    await until(() => send !== undefined);
    for (const line of sse(head).slice(0, -1)) send?.enqueue(encoder.encode(line));
    await until(() => events.some((e) => e.type === 'conclusion' && e.text === head));
    expect(events.some((e) => e.type === 'conclusion' && e.done)).toBe(false);

    for (const line of sse(tail)) send?.enqueue(encoder.encode(line));
    send?.close();
    await live.pipeline.idle();
    await live.end();
    const done = events.findLast((e) => e.type === 'conclusion' && e.done);
    expect(done?.type === 'conclusion' && done.text).toBe(head + tail);
  });
});

describe('宿主给的配置：核心先校验再起来', () => {
  const start = (config: unknown) => core.startCore(fakeHost(undefined, config), { emit: () => {}, log: () => {} });
  /** 拒绝的报错以宿主的说法开头、指名字段，不提电脑上的配置文件。 */
  const rejects = async (config: unknown, field: RegExp) => {
    const error: unknown = await start(config).then(() => undefined, (e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    const message = error instanceof Error ? error.message : '';
    expect(message).toMatch(/^设置：/);
    expect(message).toMatch(field);
    expect(message).not.toContain('配置文件');
  };

  it('缺 llm 时拒绝，指名 llm', async () => {
    await rejects({ ...CONFIG, llm: undefined }, /\bllm\b/);
  });

  it('llm.backend 不认识时拒绝，指名 llm.backend', async () => {
    await rejects({ ...CONFIG, llm: { backend: 'gpt', model: 'x' } }, /llm\.backend/);
  });

  it('govSearch.domains 为空时拒绝，指名 govSearch.domains', async () => {
    await rejects({ ...CONFIG, govSearch: { backend: 'deepseek', domains: [] } }, /govSearch\.domains/);
  });

  it('backends.deepseek.apiKey 是空串时拒绝，指名 backends.deepseek.apiKey', async () => {
    await rejects({ ...CONFIG, backends: { ...CONFIG.backends, deepseek: { apiKey: '', baseUrl: 'https://deepseek.fake' } } }, /backends\.deepseek\.apiKey/);
  });

  it('带着电脑专用的多余字段照常起来，核心拿到的配置只留它用得到的四项', async () => {
    const live = await start({ ...CONFIG, records: { dir: 'records' }, capture: { processName: '直播伴侣.exe' } });
    expect(live.config).toEqual(CONFIG);
  });
});

describe('iPad 核心包里的副屏网页', () => {
  it('网页引的脚本都在包里，用相对路径，不靠本机服务', () => {
    const screenDir = join(bundleDir, 'screen');
    const page = readFileSync(join(screenDir, 'index.html'), 'utf8');
    const queue = [...page.matchAll(/<script[^>]* src="([^"]+)"/g)].map((m) => m[1] ?? '');
    expect(queue).toEqual(['./screen.js']);
    for (const name of queue) {
      const script = readFileSync(join(screenDir, name), 'utf8');
      expect(script, name).not.toMatch(/EventSource|['"`]\/(events|actions)/);
      queue.push(...[...script.matchAll(/^import .* from '(\.\/[^']+)';$/gm)].map((m) => m[1] ?? '').filter((n) => !queue.includes(n)));
    }
    expect(queue).toContain('./transport.js');
  });

  it('副屏经页内通道连上核心：外壳放好宿主，事件直接到副屏，「切到下一位」交给核心、文字记录经宿主写出', async () => {
    const host = fakeHost();
    globalThis.legalLiveHost = host;
    const transport: typeof import('../src/screen/transport.js') = await import(pathToFileURL(join(bundleDir, 'screen/transport.js')).href);
    const events: ScreenEvent[] = [];
    transport.connect({ onEvent: (event) => events.push(event), onKeys: () => {} });
    await until(() => globalThis.legalLive !== undefined);
    const live = globalThis.legalLive;
    for (const segment of live?.parseScript(SCRIPT) ?? []) live?.core.pipeline.ingest(segment);
    await live?.core.pipeline.idle();

    expect(events.some((e) => e.type === 'conclusion' && e.done)).toBe(true);
    expect(await transport.sendAction('next-caller')).toBe(true);
    await until(() => host.records.length === 1);
    expect(events.at(-1)?.type).toBe('next-caller');
    expect(await transport.sendAction('没有这个动作')).toBe(false);
  });
});

describe('iPad 核心包', () => {
  it('剧本合成一个 scenarios.json 带进包里，包里的文件名只用 ASCII（AltStore 解包时中文文件名写不进去）', () => {
    const scenarios = readdirSync(fileURLToPath(new URL('../scenarios/', import.meta.url))).filter((name) => name.endsWith('.txt'));
    const bundled: unknown = JSON.parse(readFileSync(join(bundleDir, 'scenarios.json'), 'utf8'));
    expect(bundled).toContainEqual({ name: '劳动-口头辞退', text: SCRIPT });
    expect(Array.isArray(bundled) && bundled.length).toBe(scenarios.length);
    const files = readdirSync(bundleDir, { recursive: true, encoding: 'utf8' });
    expect(files.filter((file) => /[^\x20-\x7e]/.test(file))).toEqual([]);
  });

  it('导出类的模块两个包里都打了一份时认得出（#92：bridge 引 host.ts，HostFetchError 多出一份，核心的 instanceof 认不出）', () => {
    const core = ['src/core.ts', 'src/host.ts', 'src/json.ts'];
    const screen = ['src/ipad/transport.ts', 'src/ipad/bridge.ts', 'src/host.ts', 'src/json.ts'];
    expect(classesBundledTwice(core, screen)).toEqual(['src/host.ts']);
  });

  it('包里没有 Node 独有的引用，核心管线和三个外部依赖都打进去了', async () => {
    // 按浏览器打包时引了 node: 模块就打不出来（beforeAll 已经打成了）；全局的 Node 对象打包不拦，看产物
    const { inputs } = await buildIpadCore(bundleDir);
    expect(inputs.filter((input) => input.startsWith('node:') || input.includes('node_modules'))).toEqual([]);
    for (const module of ['src/pipeline/pipeline.ts', 'src/llm/deepseek.ts', 'src/law/farui.ts', 'src/gov/deepseek.ts', 'src/record/store.ts']) {
      expect(inputs).toContain(module);
    }
    for (const file of ['core.js', 'screen/transport.js']) {
      const code = readFileSync(join(bundleDir, file), 'utf8');
      for (const nodeOnly of [/\bprocess\./, /\brequire\(/, /\bBuffer\b/, /__dirname|__filename/, /\bimport\.meta\.url\b/, /\bsetImmediate\b/]) {
        expect(code, file).not.toMatch(nodeOnly);
      }
    }
  });
});

/** 等到条件成立，最多 5 秒。 */
async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('等了 5 秒条件还不成立');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
