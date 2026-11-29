import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isRecord, parseJsonObject } from './json.ts';

/**
 * 本机配置文件：密钥、默认后端和模型、法律检索源。由工程师填写，不进仓库。
 * 默认读仓库根目录的 config.local.json，不管从哪个目录启动；
 * 可用环境变量 LEGAL_LIVE_CONFIG 指向别处（相对路径按当前目录解析）。
 * 字段说明见 config.example.json。
 */
export interface Config {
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
  screen?: {
    port?: number;
  };
  /** 文字记录写到哪个目录；相对路径按配置文件所在目录解析。没写时是仓库根目录的 records/。 */
  records: {
    dir: string;
  };
}

export function configPath(): string {
  const fromEnv = process.env.LEGAL_LIVE_CONFIG;
  return fromEnv ? resolve(fromEnv) : fileURLToPath(new URL('../config.local.json', import.meta.url));
}

export function loadConfig(path = configPath()): Config {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw new Error(`找不到配置文件 ${path}。请复制 config.example.json 为 config.local.json 并填好密钥。`);
  }
  return readConfig(parseJsonObject(text, `配置文件 ${path} `), path);
}

const BACKENDS = ['deepseek'] as const;
const LAW_SEARCH_BACKENDS = ['farui'] as const;
const GOV_SEARCH_BACKENDS = ['deepseek'] as const;

function readConfig(raw: Record<string, unknown>, path: string): Config {
  const fail = (what: string): never => {
    throw new Error(`配置文件 ${path}：${what}`);
  };
  const llm = isRecord(raw.llm) ? raw.llm : fail('缺少 llm');
  const backend = BACKENDS.find((name) => name === llm.backend) ?? fail(`llm.backend 只能是 ${BACKENDS.join('、')}`);
  const model = typeof llm.model === 'string' && llm.model ? llm.model : fail('缺少 llm.model');

  const lawSearch = isRecord(raw.lawSearch) ? raw.lawSearch : fail('缺少 lawSearch，示例见 config.example.json');
  const lawSearchBackend =
    LAW_SEARCH_BACKENDS.find((name) => name === lawSearch.backend) ??
    fail(`lawSearch.backend 只能是 ${LAW_SEARCH_BACKENDS.join('、')}`);

  const govSearch = isRecord(raw.govSearch) ? raw.govSearch : fail('缺少 govSearch，示例见 config.example.json');
  const govSearchBackend =
    GOV_SEARCH_BACKENDS.find((name) => name === govSearch.backend) ??
    fail(`govSearch.backend 只能是 ${GOV_SEARCH_BACKENDS.join('、')}`);
  const rawDomains: unknown[] = Array.isArray(govSearch.domains) ? govSearch.domains : [];
  const domains = rawDomains.flatMap((d) => (typeof d === 'string' && d.trim() ? [d.trim()] : []));
  if (!domains.length) fail('govSearch.domains 要列出至少一个政府网站域名，如 ["gov.cn"]');

  const backends = isRecord(raw.backends) ? raw.backends : {};
  const deepseek = isRecord(backends.deepseek) ? backends.deepseek : undefined;
  const farui = isRecord(backends.farui) ? backends.farui : undefined;
  const screen = isRecord(raw.screen) ? raw.screen : undefined;
  const records = isRecord(raw.records) ? raw.records : undefined;
  const recordsDir =
    typeof records?.dir === 'string' && records.dir.trim()
      ? resolve(dirname(path), records.dir.trim())
      : fileURLToPath(new URL('../records/', import.meta.url));
  const str = (value: unknown) => (typeof value === 'string' ? value : '');
  const optionalStr = (value: unknown) => (typeof value === 'string' ? value : undefined);

  return {
    llm: { backend, model },
    lawSearch: { backend: lawSearchBackend },
    govSearch: { backend: govSearchBackend, domains },
    backends: {
      deepseek: deepseek && {
        apiKey: str(deepseek.apiKey),
        baseUrl: optionalStr(deepseek.baseUrl),
      },
      farui: farui && {
        apiKey: str(farui.apiKey),
        endpoint: optionalStr(farui.endpoint),
      },
    },
    screen: { port: typeof screen?.port === 'number' ? screen.port : undefined },
    records: { dir: recordsDir },
  };
}
