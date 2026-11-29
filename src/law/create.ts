import type { Config } from '../config.ts';
import { createFaRuiLawSearch } from './farui.ts';
import type { LawSearch } from './search.ts';

/** 按配置文件选出法律检索源。以后接入元典，在这里加一个分支。 */
export function createLawSearch(config: Config): LawSearch {
  const { backend } = config.lawSearch;
  switch (backend) {
    case 'farui': {
      const settings = config.backends.farui;
      if (!settings?.apiKey) {
        throw new Error('配置文件里缺少 backends.farui.apiKey（法睿开放平台的 API Key，用 bash scripts/setup-farui.sh 填）。');
      }
      return createFaRuiLawSearch(settings);
    }
    default:
      throw new Error(`不认识的法律检索源：${String(backend)}`);
  }
}
