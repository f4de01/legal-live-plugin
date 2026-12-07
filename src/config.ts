import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCoreConfig, type CoreConfig } from './core-config.ts';
import { isRecord, parseJsonObject } from './json.ts';

/**
 * 本机配置文件：核心的配置（src/core-config.ts，密钥、默认后端和模型、法律检索源）加上电脑专用的字段。由工程师填写，不进仓库。
 * 默认读仓库根目录的 config.local.json，不管从哪个目录启动；
 * 可用环境变量 LEGAL_LIVE_CONFIG 指向别处（相对路径按当前目录解析）。
 * 字段说明见 config.example.json。
 */
export interface Config extends CoreConfig {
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

/** 报错开头怎么称呼配置文件，核心起来时也用它（src/cli/host.ts）。 */
export function configSource(path: string): string {
  return `配置文件 ${path}`;
}

/** 电脑上的报错附带的提示。 */
export const DESKTOP_HINTS = { example: 'config.example.json', faruiKey: '用 bash scripts/setup-farui.sh 填' };

function readConfig(raw: Record<string, unknown>, path: string): Config {
  const fail = (what: string): never => {
    throw new Error(`${configSource(path)}：${what}`);
  };
  const core = parseCoreConfig(raw, configSource(path), DESKTOP_HINTS);
  const screen = isRecord(raw.screen) ? raw.screen : undefined;
  const records = isRecord(raw.records) ? raw.records : undefined;
  const recordsDir =
    typeof records?.dir === 'string' && records.dir.trim()
      ? resolve(dirname(path), records.dir.trim())
      : fileURLToPath(new URL('../records/', import.meta.url));
  const asr = isRecord(raw.asr) ? raw.asr : undefined;
  const capture = isRecord(raw.capture) ? raw.capture : undefined;
  const asrPath = (field: string) => {
    const value = asr?.[field];
    return typeof value === 'string' && value.trim() ? resolve(dirname(path), value.trim()) : fail(`缺少 asr.${field}，示例见 config.example.json`);
  };

  return {
    ...core,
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
