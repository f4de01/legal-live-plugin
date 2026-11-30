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
  /**
   * 本机语音识别（sherpa-onnx）。剧本回放用不到，可以不写；路径都按配置文件所在目录解析，模型由 npm run asr:models 下载。
   * streamingModel 是边说边出字的流式模型，offlineModel 是一句话说完后重新识别定稿的模型，两个都是 transducer 模型的目录。
   */
  asr?: {
    streamingModel: string;
    offlineModel: string;
    /** 法律术语热词表，一行一个术语。 */
    hotwords: string;
    /** 热词加分，越大越容易认成热词，也越容易把不是热词的话硬认成热词；0 是不加分，和挂热词对比时用。 */
    hotwordsScore: number;
  };
  /**
   * 实时采集（npm run live）：processName 是开播软件主程序的进程名，连麦者一路采它连同子进程树播放的声音。
   * 没写时是直播伴侣的 直播伴侣.exe（检查点 1W，#25）。
   */
  capture: {
    processName: string;
  };
}

const DEFAULT_CAPTURE_PROCESS = '直播伴侣.exe';

/** 热词加分的默认值，sherpa-onnx 文档的示例值。 */
const DEFAULT_HOTWORDS_SCORE = 1.5;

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
  const asr = isRecord(raw.asr) ? raw.asr : undefined;
  const capture = isRecord(raw.capture) ? raw.capture : undefined;
  const asrPath = (field: string) => {
    const value = asr?.[field];
    return typeof value === 'string' && value.trim() ? resolve(dirname(path), value.trim()) : fail(`缺少 asr.${field}，示例见 config.example.json`);
  };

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
    asr: asr && {
      streamingModel: asrPath('streamingModel'),
      offlineModel: asrPath('offlineModel'),
      hotwords: asrPath('hotwords'),
      hotwordsScore: typeof asr.hotwordsScore === 'number' && asr.hotwordsScore >= 0 ?asr.hotwordsScore : DEFAULT_HOTWORDS_SCORE,
    },
    capture: {
      processName: typeof capture?.processName === 'string' && capture.processName.trim() ? capture.processName.trim() : DEFAULT_CAPTURE_PROCESS,
    },
  };
}
