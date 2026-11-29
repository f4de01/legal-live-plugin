/** 读外部 JSON（模型回答、接口返回、配置文件）时用的类型守卫。 */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 解析 JSON，顶层不是对象时报错。 */
export function parseJsonObject(text: string, what: string): Record<string, unknown> {
  const value: unknown = JSON.parse(text);
  if (!isRecord(value)) throw new Error(`${what}不是一个 JSON 对象`);
  return value;
}
