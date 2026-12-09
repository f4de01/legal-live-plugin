import type { ConnectRetry } from '../connect.ts';
import type { CoreConfig } from '../core-config.ts';
import type { Fetch } from '../host.ts';
import { createDeepSeekGovSearch } from './deepseek.ts';
import type { GovSearch } from './search.ts';

/** 按配置文件选出政府网站搜索源，请求经宿主的 fetch 发出。以后换火山豆包搜索，在这里加一个分支。 */
export function createGovSearch(config: CoreConfig, fetch: Fetch, onLog?: ConnectRetry['onLog']): GovSearch {
  const { backend, domains } = config.govSearch;
  switch (backend) {
    case 'deepseek': {
      const settings = config.backends.deepseek;
      if (!settings?.apiKey) throw new Error('配置文件里缺少 backends.deepseek.apiKey，政府网站搜索要用它。');
      return createDeepSeekGovSearch({ apiKey: settings.apiKey, domains, baseUrl: settings.baseUrl, fetch, onLog });
    }
    default:
      throw new Error(`不认识的政府网站搜索源：${String(backend)}`);
  }
}
