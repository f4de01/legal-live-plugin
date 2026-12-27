import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ScreenEvent, TranscriptSegment } from '../src/pipeline/types.ts';
import { startScreenServer } from '../src/screen/server.ts';
import { EMPTY_ANALYSIS, KEEP_OLD_MS, analysisAfter, conclusionParts } from '../src/screen/analysis.js';
import { transcriptAfter } from '../src/screen/transcript.js';

const source = (name: string) => readFileSync(new URL(`../src/screen/${name}`, import.meta.url), 'utf8');

/**
 * 网页的脚本是 src/screen/*.js，tsc 和 eslint 查它们；冒烟检查不在浏览器里打开网页，
 * 网页引用了一个本机服务不提供的脚本时整块页面会空白，所以这里逐个取一遍，连同脚本里 import 的。
 */
async function expectScriptsServed(page: string, url: string) {
  const queue = [...page.matchAll(/<script type="module" src="\.?\/([^"]+)"><\/script>/g)].map((m) => m[1] ?? '');
  expect(queue.length).toBeGreaterThan(0);
  for (const name of queue) {
    const response = await fetch(new URL(name, url));
    expect(response.status, name).toBe(200);
    expect(response.headers.get('content-type')).toContain('javascript');
    const script = await response.text();
    expect(script).toBe(source(name));
    queue.push(...[...script.matchAll(/^import .* from '\.\/([^']+)';$/gm)].map((m) => m[1] ?? '').filter((n) => !queue.includes(n)));
  }
}

describe('副屏网页', () => {
  const html = source('index.html');

  it('网页用到的脚本，本机服务都提供', async () => {
    const screen = await startScreenServer(0);
    try {
      await expectScriptsServed(html, screen.url);
    } finally {
      await screen.close();
    }
  });

  it('「安装」标签平时收起：hidden 不被状态指示的 display 盖掉（#80 真机上一直显示「安装 正常」）', () => {
    expect(html).toMatch(/<span class="indicator ok" id="status-install" hidden>/);
    expect(html).toMatch(/\.indicator\[hidden\]\s*\{\s*display:\s*none;?\s*\}/);
  });

  it('发给核心的动作只有「重新查」和「切到下一位」；另外能点的只有本地换着看的「依据」「事实」「对话」', () => {
    const markup = html.replace(/<style>[\s\S]*?<\/style>/g, '');
    // 每个可操作元素取到下一个结束标签为止的文字（按钮里套着 span 和 kbd）
    const controlsOf = (part: string) => [...part.matchAll(/<(a|button|input|select|textarea)\b[^>]*>([\s\S]*?)<\/(?:a|button|select|textarea)>|<input\b[^>]*>/g)]
      .map((m) => (m[2] ?? '').replace(/<[^>]+>/g, '').trim());
    expect(controlsOf(markup)).toEqual([expect.stringContaining('重新查'), '依据', '事实', '对话', expect.stringContaining('切到下一位')]);
    const actions = [...markup.matchAll(/data-action="([^"]+)"/g)].map((m) => m[1]);
    expect(actions).toEqual(['recheck', 'next-caller']);
    // 脚本画出来的内容里也不加可点的东西：政府网站的来源只写地址，不做成链接。
    // 法规原文的展开收起是 details，只在副屏本地开合，不发给本机服务，不算律师的动作
    const script = source('screen.js');
    expect(script).not.toMatch(/el\(\s*'(a|button|input|select|textarea)'/);
    expect(script).not.toMatch(/contentEditable|createElement\(\s*'/);
    expect(markup).not.toMatch(/contenteditable/i);
  });

  it('先后顺序：问题总结、结论（带重新查）、追问、法规原文、政府网站', () => {
    const ids = [...html.matchAll(/<(?:div|section|button)\b[^>]*\bid="(summary|conclusion|follow-ups|recheck|statutes|gov)"/g)].map((m) => m[1]);
    expect(ids).toEqual(['summary', 'conclusion', 'recheck', 'follow-ups', 'statutes', 'gov']);
  });

  it('追问单独一块：问题总结那一块里不画追问', () => {
    const script = source('screen.js');
    const renderSummary = script.slice(script.indexOf('function renderSummary'), script.indexOf('function renderStatutes'));
    expect(renderSummary).toContain('followUpsEl.replaceChildren(');
    const start = renderSummary.indexOf('summaryEl.replaceChildren(');
    const summaryBlock = renderSummary.slice(start, renderSummary.indexOf(');\n', start));
    expect(summaryBlock).toContain('gist');
    expect(summaryBlock).not.toMatch(/追问|followUps/);
  });

  it('法规原文每条默认收起：只露名称、条号、时效、效力级别，点这一条展开、再点收起', () => {
    const script = source('screen.js');
    const renderStatutes = script.slice(script.indexOf('function renderStatutes'), script.indexOf('function renderGov'));
    // details 由浏览器自己开合，各条互不影响；每次上屏都新建，回到收起
    expect(renderStatutes).toMatch(/el\('details'/);
    expect(renderStatutes).not.toMatch(/open:\s*true/);
    expect(renderStatutes).toMatch(/el\('summary'[\s\S]*shortName[\s\S]*validity[\s\S]*level/);
  });
});

describe('副屏转写区：按片段编号放转写片段', () => {
  const temp = (id: string, speaker: TranscriptSegment['speaker'], text: string): TranscriptSegment => ({ id, speaker, atMs: 0, text, final: false });
  const final = (id: string, speaker: TranscriptSegment['speaker'], text: string): TranscriptSegment => ({ id, speaker, atMs: 0, text, final: true });
  const shown = (lines: readonly TranscriptSegment[]) => lines.map((l) => `${l.speaker}${l.final ? '' : '（灰）'}：${l.text}`);
  const asEvents = (segments: (TranscriptSegment | 'next-caller')[]): ScreenEvent[] =>
    segments.map((s) => (s === 'next-caller' ? { type: 'next-caller', at: 0 } : { type: 'transcript', at: 0, segment: s }));
  const play = (segments: (TranscriptSegment | 'next-caller')[], start: readonly TranscriptSegment[] = []) => asEvents(segments).reduce(transcriptAfter, start);

  it('同一句先临时后定稿，只占一行，最后是定稿的字', () => {
    expect(shown(play([temp('c1', '连麦者', '我被'), temp('c1', '连麦者', '我被辞退'), final('c1', '连麦者', '我被辞退了。')]))).toEqual(['连麦者：我被辞退了。']);
  });

  it('下一句的临时片段先于上一句的定稿到，两句各占一行，都是对的字，不留灰字', () => {
    const lines = play([temp('c1', '连麦者', '我被辞'), temp('c2', '连麦者', '老板'), final('c1', '连麦者', '我被辞退了。'), final('c2', '连麦者', '老板没给补偿。')]);
    expect(shown(lines)).toEqual(['连麦者：我被辞退了。', '连麦者：老板没给补偿。']);
  });

  it('两路交错到达，各句各占一行，不串行', () => {
    const lines = play([temp('c1', '连麦者', '我在'), temp('l1', '律师', '你'), final('c1', '连麦者', '我在苏州。'), temp('c2', '连麦者', '上班'), final('l1', '律师', '你说。')]);
    expect(shown(lines)).toEqual(['连麦者：我在苏州。', '律师：你说。', '连麦者（灰）：上班']);
  });

  it('重连后服务端从头重发这一位的历史，已显示的片段原样覆盖，不重复', () => {
    const history = [temp('c1', '连麦者', '我被'), final('c1', '连麦者', '我被辞退了。'), temp('l1', '律师', '签')];
    const before = play(history);
    expect(play(history, before)).toEqual(before);
  });

  it('重连时服务端历史为空（核心程序重启过），已有的转写不清', () => {
    const before = play([final('c1', '连麦者', '我被辞退了。')]);
    expect(play([], before)).toEqual(before);
  });

  it('切到下一位清空转写，新连麦者的转写照常显示', () => {
    const lines = play(['next-caller', temp('c1', '连麦者', '我'), final('c1', '连麦者', '我欠了钱。')], play([final('c1', '连麦者', '我被辞退了。')]));
    expect(shown(lines)).toEqual(['连麦者：我欠了钱。']);
  });
});

describe('副屏结论和依据：新的一版写完才换', () => {
  const statute = (article: string) => ({ lawName: '劳动合同法', article, text: '原文', validity: '现行有效', inForce: true, level: '法律' });
  const statutes = (at: number, article: string): ScreenEvent => ({ type: 'statutes', at, statutes: [statute(article)] });
  const writing = (at: number, text: string): ScreenEvent => ({ type: 'conclusion', at, text, done: false });
  const done = (at: number, text: string): ScreenEvent => ({ type: 'conclusion', at, text, done: true, citations: [] });
  const summary: ScreenEvent = { type: 'summary', at: 0, summary: { gist: '', facts: [], caseType: '', region: null }, regionLabel: '全国', followUps: [] };
  const play = (...events: ScreenEvent[]) => events.reduce(analysisAfter, EMPTY_ANALYSIS);
  const first = [summary, statutes(1_000, '第一条'), writing(1_100, '能'), done(2_000, '能要。')];

  it('第一版边写边出', () => {
    const { shown, next } = play(summary, statutes(1_000, '第一条'), writing(1_100, '能'));
    expect([shown.text, shown.done, next]).toEqual(['能', false, null]);
  });

  it('新一轮的法规到了、结论还在写时，屏上仍是上一版结论和它依据的法规，并标明正在更新', () => {
    const { shown, next } = play(...first, statutes(10_000, '第二条'), writing(10_100, '不'));
    expect([shown.text, shown.statutes?.[0]?.article]).toEqual(['能要。', '第一条']);
    expect(next).not.toBeNull();
  });

  it('新的一版写完，结论和法规一起换上', () => {
    const { shown, next } = play(...first, statutes(10_000, '第二条'), writing(10_100, '不'), done(12_000, '不能要。'));
    expect([shown.text, shown.statutes?.[0]?.article, next]).toEqual(['不能要。', '第二条', null]);
  });

  it('新的一版接连被更新的一轮取代、总写不完时，上一版最多留 KEEP_OLD_MS，之后边写边出', () => {
    const start = 10_000;
    const { shown, next } = play(...first, statutes(start, '第二条'), writing(start + 100, '不'), statutes(start + 9_000, '第三条'), writing(start + KEEP_OLD_MS, '要看'));
    expect([shown.text, shown.statutes?.[0]?.article, next]).toEqual(['要看', '第三条', null]);
  });

  it('切到下一位全部清空', () => {
    expect(play(...first, { type: 'next-caller', at: 20_000 })).toEqual(EMPTY_ANALYSIS);
  });
});

describe('副屏结论分段：先给结果，再说理由', () => {
  const parts = (text: string, isDone = true) => conclusionParts(text, isDone).map(({ kind, start, end }) => [kind, text.slice(start, end)]);

  it('「结论：」「分析：」两个开头标签不画，位置仍按原文算', () => {
    expect(parts('结论：能要，约四万八。\n分析：违法解除。\n\n注意时效。')).toEqual([['lead', '能要，约四万八。'], ['body', '违法解除。'], ['body', '注意时效。']]);
  });

  it('只有一段时第一句当结果', () => {
    expect(parts('能要。依照第八十七条，两倍。')).toEqual([['lead', '能要。'], ['body', '依照第八十七条，两倍。']]);
    expect(parts('能要。')).toEqual([['lead', '能要。']]);
  });

  it('还在写、「分析：」那段还没来时，整段先当结果', () => {
    expect(parts('结论：能要。先别辞职', false)).toEqual([['lead', '能要。先别辞职']]);
  });
});

describe('副屏服务：律师的两个动作', () => {
  async function serve() {
    const calls: string[] = [];
    const screen = await startScreenServer(0, {
      nextCaller: () => calls.push('nextCaller'),
      recheck: () => calls.push('recheck'),
    });
    return { screen, calls, origin: new URL(screen.url).origin };
  }

  it('副屏网页 POST 过来的切到下一位和重新查，交给管线', async () => {
    const { screen, calls, origin } = await serve();
    try {
      const next = await fetch(new URL('actions/next-caller', screen.url), { method: 'POST', headers: { Origin: origin } });
      const again = await fetch(new URL('actions/recheck', screen.url), { method: 'POST' });
      expect([next.status, again.status]).toEqual([204, 204]);
      expect(calls).toEqual(['nextCaller', 'recheck']);
    } finally {
      await screen.close();
    }
  });

  it('别的网页发来的、或不是 POST 的，不算律师的动作', async () => {
    const { screen, calls } = await serve();
    try {
      const foreign = await fetch(new URL('actions/next-caller', screen.url), { method: 'POST', headers: { Origin: 'https://example.com' } });
      const get = await fetch(new URL('actions/recheck', screen.url));
      expect([foreign.status, get.status]).toEqual([403, 403]);
      expect(calls).toEqual([]);
    } finally {
      await screen.close();
    }
  });
});

describe('副屏服务：快捷键绑定', () => {
  async function serve(keysFile: string) {
    const screen = await startScreenServer(0, { nextCaller: () => {}, recheck: () => {} }, { keysFile });
    return { screen, origin: new URL(screen.url).origin };
  }
  const tempKeysFile = () => join(mkdtempSync(join(tmpdir(), 'legal-live-keys-')), 'keybindings.local.json');

  it('没改过绑定时，切到下一位是 N，重新查是 R', async () => {
    const { screen } = await serve(tempKeysFile());
    try {
      const response = await fetch(new URL('keys', screen.url));
      expect(await response.json()).toEqual({
        nextCaller: { key: 'n', label: 'N' },
        recheck: { key: 'r', label: 'R' },
      });
    } finally {
      await screen.close();
    }
  });

  const save = (url: string, origin: string, body: unknown) =>
    fetch(new URL('keys', url), { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  it('配置页保存的新绑定存在本机，服务重启后还在', async () => {
    const keysFile = tempKeysFile();
    const first = await serve(keysFile);
    try {
      const response = await save(first.screen.url, first.origin, { nextCaller: 'PageDown', recheck: 'R' });
      expect(response.status).toBe(200);
    } finally {
      await first.screen.close();
    }

    const again = await serve(keysFile);
    try {
      expect(await (await fetch(new URL('keys', again.screen.url))).json()).toEqual({
        nextCaller: { key: 'PageDown', label: 'PageDown' },
        recheck: { key: 'r', label: 'R' },
      });
    } finally {
      await again.screen.close();
    }
  });

  it('两个动作绑同一个键、或只绑一个修饰键时，不保存，说明原因', async () => {
    const keysFile = tempKeysFile();
    const { screen, origin } = await serve(keysFile);
    try {
      const same = await save(screen.url, origin, { nextCaller: 'n', recheck: 'N' });
      const modifier = await save(screen.url, origin, { nextCaller: 'Shift', recheck: 'r' });
      expect([same.status, modifier.status]).toEqual([400, 400]);
      expect(await same.text()).toContain('同一个键');
      expect(await modifier.text()).toContain('Shift');
      expect((await (await fetch(new URL('keys', screen.url))).json()).nextCaller.key).toBe('n');
    } finally {
      await screen.close();
    }
  });

  it('别的网页不能改绑定', async () => {
    const { screen } = await serve(tempKeysFile());
    try {
      const response = await save(screen.url, 'https://example.com', { nextCaller: 'x', recheck: 'y' });
      expect(response.status).toBe(403);
      expect((await (await fetch(new URL('keys', screen.url))).json()).nextCaller.key).toBe('n');
    } finally {
      await screen.close();
    }
  });

  it('本机的绑定文件读不通时，用默认的 N 和 R', async () => {
    const keysFile = tempKeysFile();
    writeFileSync(keysFile, '不是 JSON');
    const { screen } = await serve(keysFile);
    try {
      expect((await (await fetch(new URL('keys', screen.url))).json()).recheck.key).toBe('r');
    } finally {
      await screen.close();
    }
  });

  it('副屏连上时收到当前的绑定，配置页保存后不用刷新就收到新的', async () => {
    const { screen, origin } = await serve(tempKeysFile());
    const controller = new AbortController();
    try {
      const response = await fetch(new URL('events', screen.url), { signal: controller.signal });
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let received = '';
      const keysEvents = () => [...received.matchAll(/event: keys\ndata: (.+)\n\n/g)].map((m): unknown => JSON.parse(m[1] ?? ''));
      const readUntil = async (count: number) => {
        while (keysEvents().length < count) received += decoder.decode((await reader.read()).value, { stream: true });
      };

      await readUntil(1);
      await save(screen.url, origin, { nextCaller: 'ArrowRight', recheck: ' ' });
      await readUntil(2);

      expect(keysEvents()).toEqual([
        { nextCaller: { key: 'n', label: 'N' }, recheck: { key: 'r', label: 'R' } },
        { nextCaller: { key: 'ArrowRight', label: 'ArrowRight' }, recheck: { key: ' ', label: '空格' } },
      ]);
    } finally {
      controller.abort();
      await screen.close();
    }
  });
});

describe('配置页', () => {
  const html = source('settings.html');

  it('本机服务在 /settings 提供配置页和它用到的脚本', async () => {
    const screen = await startScreenServer(0);
    try {
      const response = await fetch(new URL('settings', screen.url));
      expect(response.status).toBe(200);
      expect(await response.text()).toBe(html);
      await expectScriptsServed(html, screen.url);
    } finally {
      await screen.close();
    }
  });
});

describe('副屏服务：状态指示', () => {
  it('切到下一位不清掉状态指示：后连上的副屏先收到每个环节当前的状态，再收到这一位的内容', async () => {
    const screen = await startScreenServer(0);
    const controller = new AbortController();
    try {
      screen.publish({ type: 'status', at: 1, stage: 'search', level: 'error', reason: '法律检索出错：HTTP 500' });
      screen.publish({ type: 'transcript', at: 2, segment: { id: '连麦者-1', speaker: '连麦者', atMs: 0, text: '我被辞退了。', final: true } });
      screen.publish({ type: 'next-caller', at: 3 });
      screen.publish({ type: 'status', at: 4, stage: 'search', level: 'ok' });
      screen.publish({ type: 'status', at: 5, stage: 'search', level: 'error', reason: '政府网站搜索出错：HTTP 502' });

      const response = await fetch(new URL('events', screen.url), { signal: controller.signal });
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let received = '';
      // 只看管线的事件（不带 event: 的），快捷键绑定的 keys 事件不算
      const messages = () => received.split('\n\n').filter((block) => block.startsWith('data: ')).map((block): unknown => JSON.parse(block.slice(6)));
      while (messages().length < 2) received += decoder.decode((await reader.read()).value, { stream: true });

      expect(messages()).toEqual([
        { type: 'status', at: 5, stage: 'search', level: 'error', reason: '政府网站搜索出错：HTTP 502' },
        { type: 'next-caller', at: 3 },
      ]);
    } finally {
      controller.abort();
      await screen.close();
    }
  });
});
