import type { Config } from '../config.ts';
import { createFaRuiLawSearch } from './farui.ts';
import type { LawSearch } from './search.ts';

/** 按配置文件选出法律检索源。以后接入元典，在这里加一个分支。 */
export function createLawSearch(config: Config): LawSearch {
  const { backend } = config.lawSearch;
  switch (backend) {
    case 'farui': {
      const settings = config.backends.farui;
      const missing = (['accessKeyId', 'accessKeySecret', 'workspaceId'] as const).filter((key) => !settings?.[key]);
      if (!settings || missing.length) {
        throw new Error(`配置文件里缺少 ${missing.map((key) => `backends.farui.${key}`).join('、')}。`);
      }
      return createFaRuiLawSearch(settings);
    }
    default:
      throw new Error(`不认识的法律检索源：${String(backend)}`);
  }
}
