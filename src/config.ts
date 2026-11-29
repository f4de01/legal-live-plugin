import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isRecord, parseJsonObject } from './json.ts';

/**
 * 本机配置文件：密钥、默认后端和模型。由工程师填写，不进仓库。
 * 默认读仓库根目录的 config.local.json，不管从哪个目录启动；
 * 可用环境变量 LEGAL_LIVE_CONFIG 指向别处（相对路径按当前目录解析）。
 * 字段说明见 config.example.json。
 */
export interface Config {
  llm: {
    backend: 'deepseek';
    model: string;
  };
  backends: {
    deepseek?: {
      apiKey: string;
      baseUrl?: string;
    };
  };
  screen?: {
    port?: number;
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

function readConfig(raw: Record<string, unknown>, path: string): Config {
  const fail = (what: string): never => {
    throw new Error(`配置文件 ${path}：${what}`);
  };
  const llm = isRecord(raw.llm) ? raw.llm : fail('缺少 llm');
  const backend = BACKENDS.find((name) => name === llm.backend) ?? fail(`llm.backend 只能是 ${BACKENDS.join('、')}`);
  const model = typeof llm.model === 'string' && llm.model ? llm.model : fail('缺少 llm.model');

  const backends = isRecord(raw.backends) ? raw.backends : {};
  const deepseek = isRecord(backends.deepseek) ? backends.deepseek : undefined;
  const screen = isRecord(raw.screen) ? raw.screen : undefined;

  return {
    llm: { backend, model },
    backends: {
      deepseek: deepseek && {
        apiKey: typeof deepseek.apiKey === 'string' ? deepseek.apiKey : '',
        baseUrl: typeof deepseek.baseUrl === 'string' ? deepseek.baseUrl : undefined,
      },
    },
    screen: { port: typeof screen?.port === 'number' ? screen.port : undefined },
  };
}
