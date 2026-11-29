/**
 * 律师两个动作的快捷键绑定：在配置页里改，存在本机的一个文件里，不进仓库。
 * 键用浏览器 KeyboardEvent.key 的写法，如「n」「PageDown」「ArrowRight」「 」（空格）；单个字符一律存小写。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { isRecord, parseJsonObject } from '../json.ts';

const LAWYER_ACTIONS = ['nextCaller', 'recheck'] as const;
export type LawyerAction = (typeof LAWYER_ACTIONS)[number];
export type KeyBindings = Record<LawyerAction, string>;

export const ACTION_NAMES: Record<LawyerAction, string> = { nextCaller: '切到下一位', recheck: '重新查' };
export const DEFAULT_KEYS: KeyBindings = { nextCaller: 'n', recheck: 'r' };

/** 单独按下不算一个键的修饰键，不能绑。 */
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'Fn', 'Dead', 'Unidentified']);

/** 统一写法：单个字符转小写，其余原样。 */
export function normalizeKey(key: string): string {
  return [...key].length === 1 ? key.toLowerCase() : key;
}

/** 按钮和配置页上显示的写法：字母大写，空格写成「空格」，其余原样。 */
export function keyLabel(key: string): string {
  if (key === ' ') return '空格';
  return [...key].length === 1 ? key.toUpperCase() : key;
}

/** 校验配置页提交的绑定；不合格时返回给律师看的原因。 */
export function parseKeyBindings(value: unknown): KeyBindings | { error: string } {
  if (!isRecord(value)) return { error: '绑定的格式不对' };
  const bindings = { ...DEFAULT_KEYS };
  for (const action of LAWYER_ACTIONS) {
    const key = value[action];
    if (typeof key !== 'string' || !key || [...key].length > 20) return { error: `「${ACTION_NAMES[action]}」没有绑键` };
    if (MODIFIERS.has(key)) return { error: `${key} 单独按不算一个键，「${ACTION_NAMES[action]}」请换一个` };
    bindings[action] = normalizeKey(key);
  }
  if (bindings.nextCaller === bindings.recheck) return { error: '两个动作不能绑同一个键' };
  return bindings;
}

/** 读本机的绑定；没有文件、或文件读不通时用默认的 N 和 R。 */
export function readKeyBindings(file: string): KeyBindings {
  try {
    const parsed = parseKeyBindings(parseJsonObject(readFileSync(file, 'utf8'), '快捷键绑定'));
    return 'error' in parsed ? { ...DEFAULT_KEYS } : parsed;
  } catch {
    return { ...DEFAULT_KEYS };
  }
}

export function writeKeyBindings(file: string, bindings: KeyBindings): void {
  writeFileSync(file, `${JSON.stringify(bindings, null, 2)}\n`);
}

/** 发给副屏和配置页的样子：每个动作的键和显示的写法。 */
export function describeKeyBindings(bindings: KeyBindings): Record<LawyerAction, { key: string; label: string }> {
  return {
    nextCaller: { key: bindings.nextCaller, label: keyLabel(bindings.nextCaller) },
    recheck: { key: bindings.recheck, label: keyLabel(bindings.recheck) },
  };
}
