import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Script } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { startScreenServer } from '../src/screen/server.ts';

/**
 * 副屏网页的内嵌脚本不经过 tsc 和 eslint，冒烟检查也不在浏览器里打开它；
 * 脚本有语法错误时整块副屏会空白，所以在这里至少解析一遍。
 */
function inlineScripts(html: string): string[] {
  return [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1] ?? '');
}

describe('副屏网页', () => {
  const html = readFileSync(new URL('../src/screen/index.html', import.meta.url), 'utf8');

  it('有内嵌脚本，并且每段都没有语法错误', () => {
    const scripts = inlineScripts(html);
    expect(scripts.length).toBeGreaterThan(0);
    for (const script of scripts) expect(() => new Script(script)).not.toThrow();
  });

  it('副屏上能操作的只有「切到下一位」和「重新查」两个按钮', () => {
    const markup = html.replace(/<script>[\s\S]*?<\/script>/g, '').replace(/<style>[\s\S]*?<\/style>/g, '');
    // 每个可操作元素取到下一个结束标签为止的文字（按钮里套着 span 和 kbd）
    const controls = [...markup.matchAll(/<(a|button|input|select|textarea)\b[^>]*>([\s\S]*?)<\/(?:a|button|select|textarea)>|<input\b[^>]*>/g)]
      .map((m) => (m[2] ?? '').replace(/<[^>]+>/g, '').trim());
    expect(controls).toEqual([expect.stringContaining('切到下一位'), expect.stringContaining('重新查')]);
    // 脚本画出来的内容里也不加可点的东西：政府网站的来源只写地址，不做成链接
    for (const script of inlineScripts(html)) {
      expect(script).not.toMatch(/el\(\s*'(a|button|input|select|textarea)'/);
      expect(script).not.toMatch(/contentEditable|createElement\(\s*'/);
    }
    expect(markup).not.toMatch(/contenteditable/i);
  });

  it('脚本里写坏的地方能被查出来', () => {
    expect(() => new Script("el('span', { className:  }, [])")).toThrow(SyntaxError);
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
  const html = readFileSync(new URL('../src/screen/settings.html', import.meta.url), 'utf8');

  it('有内嵌脚本，并且每段都没有语法错误', () => {
    const scripts = inlineScripts(html);
    expect(scripts.length).toBeGreaterThan(0);
    for (const script of scripts) expect(() => new Script(script)).not.toThrow();
  });

  it('本机服务在 /settings 提供配置页', async () => {
    const screen = await startScreenServer(0);
    try {
      const response = await fetch(new URL('settings', screen.url));
      expect(response.status).toBe(200);
      expect(await response.text()).toBe(html);
    } finally {
      await screen.close();
    }
  });
});
