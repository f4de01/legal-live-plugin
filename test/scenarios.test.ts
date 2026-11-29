import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseExpectations, SITUATIONS } from '../src/script/expectations.ts';
import { parseScript } from '../src/script/parse.ts';

const dir = 'scenarios';
const scripts = readdirSync(dir)
  .filter((name) => name.endsWith('.txt'))
  .map((name) => ({ name, text: readFileSync(join(dir, name), 'utf8') }));
/** 整套剧本的预期；某一段写得不对时，在「写齐了预期」那条里点名。 */
const allExpectations = () => scripts.map(({ name, text }) => parseExpectations(text, name));

describe('剧本', () => {
  it('scenarios 目录里有 15～20 段剧本', () => {
    expect(scripts.length).toBeGreaterThanOrEqual(15);
    expect(scripts.length).toBeLessThanOrEqual(20);
  });

  it.each(scripts)('$name 格式正确，有连麦者说的话', ({ name, text }) => {
    const segments = parseScript(text, name);
    expect(segments.some((s) => s.speaker === '连麦者')).toBe(true);
  });

  it.each(scripts)('$name 是一次 3～10 分钟的连麦', ({ name, text }) => {
    const lastAtMs = parseScript(text, name).at(-1)?.atMs ?? 0;
    expect(lastAtMs).toBeGreaterThanOrEqual(3 * 60_000);
    expect(lastAtMs).toBeLessThanOrEqual(10 * 60_000);
  });

  it.each(scripts)('$name 写齐了预期', ({ name, text }) => {
    expect(() => parseExpectations(text, name)).not.toThrow();
  });

  it('整套剧本覆盖至少六类案由', () => {
    const caseTypes = new Set(allExpectations().flatMap((e) => e.caseTypes));
    expect(caseTypes.size).toBeGreaterThanOrEqual(6);
  });

  it('每种情况至少出现在一段剧本里', () => {
    const situations = new Set(allExpectations().flatMap((e) => e.situations));
    expect(SITUATIONS.filter((situation) => !situations.has(situation))).toEqual([]);
  });
});
