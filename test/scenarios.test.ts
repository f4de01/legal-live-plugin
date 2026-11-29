import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseExpectations, SITUATIONS } from '../src/script/expectations.ts';
import { parseScript } from '../src/script/parse.ts';

const dir = 'scenarios';
const scripts = readdirSync(dir).filter((name) => name.endsWith('.txt'));
const read = (name: string): string => readFileSync(join(dir, name), 'utf8');

describe('剧本', () => {
  it('scenarios 目录里有 15～20 段剧本', () => {
    expect(scripts.length).toBeGreaterThanOrEqual(15);
    expect(scripts.length).toBeLessThanOrEqual(20);
  });

  it.each(scripts)('%s 格式正确，有连麦者说的话', (name) => {
    const segments = parseScript(read(name), name);
    expect(segments.some((s) => s.speaker === '连麦者')).toBe(true);
  });

  it.each(scripts)('%s 写齐了预期', (name) => {
    const expectations = parseExpectations(read(name), name);
    expect(expectations.statutes.length).toBeGreaterThan(0);
  });

  it('整套剧本覆盖至少六类案由', () => {
    const caseTypes = new Set(scripts.flatMap((name) => parseExpectations(read(name), name).caseTypes));
    expect(caseTypes.size).toBeGreaterThanOrEqual(6);
  });

  it('每种情况至少出现在一段剧本里', () => {
    const situations = new Set(scripts.flatMap((name) => parseExpectations(read(name), name).situations));
    expect([...SITUATIONS].filter((situation) => !situations.has(situation))).toEqual([]);
  });
});
