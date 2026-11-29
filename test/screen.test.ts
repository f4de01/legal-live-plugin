import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';
import { describe, expect, it } from 'vitest';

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

  it('脚本里写坏的地方能被查出来', () => {
    expect(() => new Script("el('span', { className:  }, [])")).toThrow(SyntaxError);
  });
});
