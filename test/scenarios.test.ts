import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseScript } from '../src/script/parse.ts';

const dir = 'scenarios';
const scripts = readdirSync(dir).filter((name) => name.endsWith('.txt'));

describe('剧本', () => {
  it('scenarios 目录里有剧本', () => {
    expect(scripts.length).toBeGreaterThan(0);
  });

  it.each(scripts)('%s 格式正确，有连麦者说的话', (name) => {
    const segments = parseScript(readFileSync(join(dir, name), 'utf8'), name);
    expect(segments.some((s) => s.speaker === '连麦者')).toBe(true);
  });
});
