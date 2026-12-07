import type { Config } from '../config.ts';

/**
 * 这一版 iPad App 的配置：假后端（#80）。大模型后端、法规检索、政府网站搜索都指向一个不存在的地址（.invalid 保留域名，
 * 永远解析不到），所以回放剧本时转写照常上屏，检索指示报「大模型后端出错」，不花一分钱。
 * 安装包谁都能下载，这里也没有密钥。真实后端的密钥由设置页存进钥匙串，见 #81。
 */
export const FAKE_BACKEND = 'https://fake-backend.invalid';

export const FAKE_BACKEND_CONFIG: Config = {
  llm: { backend: 'deepseek', model: 'deepseek-chat' },
  lawSearch: { backend: 'farui' },
  govSearch: { backend: 'deepseek', domains: ['gov.cn'] },
  backends: {
    // 密钥要放进请求头，只能是 ASCII
    deepseek: { apiKey: 'fake-backend-no-key', baseUrl: FAKE_BACKEND },
    farui: { apiKey: 'fake-backend-no-key', endpoint: FAKE_BACKEND },
  },
  // 下面两项电脑上才用（#93）；iPad 上文字记录写到哪由外壳定
  records: { dir: '' },
  capture: { processName: '' },
};
