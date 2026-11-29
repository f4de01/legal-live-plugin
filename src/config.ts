import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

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
  const config = JSON.parse(text) as Config;
  if (!config.llm?.backend || !config.llm.model) {
    throw new Error(`配置文件 ${path} 缺少 llm.backend 或 llm.model。`);
  }
  return config;
}
