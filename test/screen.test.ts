import { readFileSync } from 'node:fs';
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
    const controls = [...markup.matchAll(/<(a|button|input|select|textarea)\b[^>]*>([^<]*)/g)].map((m) => m[2]?.trim());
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
