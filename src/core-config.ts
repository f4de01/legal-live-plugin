/**
 * 核心的配置：只有核心用得到的四项（大模型、法规检索、政府网站搜索和它们的密钥）。
 * 电脑上的配置文件（src/config.ts）在这之上加电脑专用的字段；iPad 上由 Swift 外壳从钥匙串和设置页拼出这份 JSON。
 * 宿主给的配置核心不原样信任，先经 parseCoreConfig 校验；这里不能用 Node 独有的东西，核心包的测试会拦。
 */
import { isRecord } from './json.ts';

export interface CoreConfig {
  llm: {
    backend: 'deepseek';
    model: string;
  };
  lawSearch: {
    backend: 'farui';
  };
  /** 政府网站搜索：搜索源和限定的域名范围。DeepSeek 搜索用 backends.deepseek 的密钥。 */
  govSearch: {
    backend: 'deepseek';
    domains: string[];
  };
  backends: {
    deepseek?: {
      apiKey: string;
      baseUrl?: string;
    };
    /** 法睿开放平台：在法睿站点「API Key」页创建的 Key。 */
    farui?: {
      apiKey: string;
      endpoint?: string;
    };
  };
}

/** 报错里附的提示，只有电脑上给：示例文件、法睿密钥怎么填。 */
export interface CoreConfigHints {
  example?: string;
  faruiKey?: string;
}

const BACKENDS = ['deepseek'] as const;
const LAW_SEARCH_BACKENDS = ['farui'] as const;
const GOV_SEARCH_BACKENDS = ['deepseek'] as const;

/**
 * 校验宿主给的配置，取出核心用得到的四项，多余的字段不管。source 是配置从哪来（「配置文件 <路径>」「设置」），写在报错开头。
 * 缺项、后端不认识、domains 没有有效项、选中的后端没有密钥都报错，报错指名字段；domains 里个别认不出的项丢掉，其余照用。
 */
export function parseCoreConfig(raw: unknown, source: string, hints: CoreConfigHints = {}): CoreConfig {
  const fail = (what: string): never => {
    throw new Error(`${source}：${what}`);
  };
  const example = hints.example ? `，示例见 ${hints.example}` : '';
  const config = isRecord(raw) ? raw : fail('不是一个 JSON 对象');

  const llm = isRecord(config.llm) ? config.llm : fail('缺少 llm');
  const backend = BACKENDS.find((name) => name === llm.backend) ?? fail(`llm.backend 只能是 ${BACKENDS.join('、')}`);
  const model = typeof llm.model === 'string' && llm.model ? llm.model : fail('缺少 llm.model');

  const lawSearch = isRecord(config.lawSearch) ? config.lawSearch : fail(`缺少 lawSearch${example}`);
  const lawSearchBackend =
    LAW_SEARCH_BACKENDS.find((name) => name === lawSearch.backend) ??
    fail(`lawSearch.backend 只能是 ${LAW_SEARCH_BACKENDS.join('、')}`);

  const govSearch = isRecord(config.govSearch) ? config.govSearch : fail(`缺少 govSearch${example}`);
  const govSearchBackend =
    GOV_SEARCH_BACKENDS.find((name) => name === govSearch.backend) ??
    fail(`govSearch.backend 只能是 ${GOV_SEARCH_BACKENDS.join('、')}`);
  const rawDomains: unknown[] = Array.isArray(govSearch.domains) ? govSearch.domains : [];
  const domains = rawDomains.flatMap((d) => (typeof d === 'string' && d.trim() ? [d.trim()] : []));
  if (!domains.length) fail('govSearch.domains 要列出至少一个政府网站域名，如 ["gov.cn"]');

  const backends = isRecord(config.backends) ? config.backends : {};
  const deepseek = isRecord(backends.deepseek) ? backends.deepseek : undefined;
  const farui = isRecord(backends.farui) ? backends.farui : undefined;
  const str = (value: unknown) => (typeof value === 'string' ? value : '');
  const optionalStr = (value: unknown) => (typeof value === 'string' ? value : undefined);

  // 大模型和政府网站搜索现在都只有 DeepSeek，法规检索只有法睿；接入新后端时这里跟着按选中的后端查密钥
  if (!str(deepseek?.apiKey)) fail('缺少 backends.deepseek.apiKey（大模型和政府网站搜索都用它）');
  if (!str(farui?.apiKey)) {
    fail(`缺少 backends.farui.apiKey（法睿开放平台的 API Key${hints.faruiKey ? `，${hints.faruiKey}` : ''}）`);
  }

  return {
    llm: { backend, model },
    lawSearch: { backend: lawSearchBackend },
    govSearch: { backend: govSearchBackend, domains },
    backends: {
      deepseek: deepseek && { apiKey: str(deepseek.apiKey), baseUrl: optionalStr(deepseek.baseUrl) },
      farui: farui && { apiKey: str(farui.apiKey), endpoint: optionalStr(farui.endpoint) },
    },
  };
}
