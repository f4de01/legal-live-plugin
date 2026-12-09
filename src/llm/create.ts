import type { ConnectRetry } from '../connect.ts';
import type { CoreConfig } from '../core-config.ts';
import type { Fetch } from '../host.ts';
import type { LlmBackend } from './backend.ts';
import { createDeepSeekBackend } from './deepseek.ts';

/** 按配置文件选出大模型后端，请求经宿主的 fetch 发出。以后接入新后端，在这里加一个分支。 */
export function createLlmBackend(config: CoreConfig, fetch: Fetch, onLog?: ConnectRetry['onLog']): LlmBackend {
  const { backend, model } = config.llm;
  switch (backend) {
    case 'deepseek': {
      const settings = config.backends.deepseek;
      if (!settings?.apiKey) throw new Error('配置文件里缺少 backends.deepseek.apiKey。');
      return createDeepSeekBackend({ apiKey: settings.apiKey, model, baseUrl: settings.baseUrl, fetch, onLog });
    }
    default:
      throw new Error(`不认识的大模型后端：${String(backend)}`);
  }
}
