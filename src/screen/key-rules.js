// @ts-check
/**
 * 快捷键的写法规则：本机服务（keys.ts）、副屏和配置页共用这一份。
 * 键用浏览器 KeyboardEvent.key 的写法，如「n」「PageDown」「ArrowRight」「 」（空格）。
 */

/**
 * 默认绑定：切到下一位是 N，重新查是 R。
 * @type {Readonly<{ nextCaller: string; recheck: string }>}
 */
export const DEFAULT_KEYS = Object.freeze({ nextCaller: 'n', recheck: 'r' });

/**
 * 统一写法：单个字符转小写（按键不分大小写），其余原样。
 * @param {string} key
 * @returns {string}
 */
export function normalizeKey(key) {
  return [...key].length === 1 ? key.toLowerCase() : key;
}

/**
 * 按钮和配置页上显示的写法：字母大写，空格写成「空格」，其余原样。
 * @param {string} key
 * @returns {string}
 */
export function keyLabel(key) {
  if (key === ' ') return '空格';
  return [...key].length === 1 ? key.toUpperCase() : key;
}
