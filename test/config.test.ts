import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseJsonObject } from '../src/json.ts';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { createGovSearch } from '../src/gov/create.ts';
import { createLawSearch } from '../src/law/create.ts';
import { createLlmBackend } from '../src/llm/create.ts';

// 工程师照 config.example.json 抄一份填密钥；示例跟不上读配置的代码，回放命令一启动就报错
describe('配置示例', () => {
  it('config.example.json 读得通，选出的大模型后端、法律检索源和政府网站搜索源都建得起来', () => {
    const config = loadConfig(fileURLToPath(new URL('../config.example.json', import.meta.url)));

    expect(() => createLlmBackend(config, fetch)).not.toThrow();
    expect(() => createLawSearch(config, fetch)).not.toThrow();
    expect(() => createGovSearch(config, fetch)).not.toThrow();
  });

  it('语音识别的模型目录和热词表按配置文件所在目录解析，指向仓库里的法律术语热词表', () => {
    const config = loadConfig(fileURLToPath(new URL('../config.example.json', import.meta.url)));

    expect(config.asr?.hotwords).toBe(fileURLToPath(new URL('../asr/热词-法律术语.txt', import.meta.url)));
    expect(config.asr?.streamingModel).toBe(fileURLToPath(new URL('../models/sherpa-onnx-streaming-zipformer-zh-int8-2025-06-30', import.meta.url)));
    expect(existsSync(config.asr?.hotwords ?? '')).toBe(true);
  });
});

describe('配置：语音识别', () => {
  const write = (asr: unknown) => {
    const path = join(mkdtempSync(join(tmpdir(), 'legal-live-config-')), 'config.json');
    const example = parseJsonObject(readFileSync(new URL('../config.example.json', import.meta.url), 'utf8'), '配置示例');
    writeFileSync(path, JSON.stringify({ ...example, asr }));
    return path;
  };

  it('没写 asr 时照样读得通：剧本回放用不到语音识别', () => {
    expect(loadConfig(write(undefined)).asr).toBeUndefined();
  });

  it('热词加分没写时取默认值', () => {
    const config = loadConfig(write({ streamingModel: 's', offlineModel: 'o', hotwords: 'h.txt' }));

    expect(config.asr?.hotwordsScore).toBeGreaterThan(0);
  });

  it('热词加分写 0 就是不加分（拿来和挂热词对比），不被换成默认值', () => {
    const config = loadConfig(write({ streamingModel: 's', offlineModel: 'o', hotwords: 'h.txt', hotwordsScore: 0 }));

    expect(config.asr?.hotwordsScore).toBe(0);
  });

  it('缺模型目录或热词表时说清楚缺哪一项', () => {
    expect(() => loadConfig(write({ streamingModel: 's', hotwords: 'h.txt' }))).toThrow(/asr\.offlineModel/);
    expect(() => loadConfig(write({ streamingModel: 's', offlineModel: 'o' }))).toThrow(/asr\.hotwords/);
  });
});

describe('配置：密钥', () => {
  it('选中的法规检索源没填密钥时读配置就报错，以「配置文件 <路径>：」开头、指名字段', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'legal-live-config-')), 'config.json');
    const example = parseJsonObject(readFileSync(new URL('../config.example.json', import.meta.url), 'utf8'), '配置示例');
    writeFileSync(path, JSON.stringify({ ...example, backends: { deepseek: { apiKey: 'k' }, farui: { apiKey: '' } } }));

    expect(() => loadConfig(path)).toThrow(`配置文件 ${path}：缺少 backends.farui.apiKey`);
  });
});

describe('配置：实时采集', () => {
  const write = (capture: unknown) => {
    const path = join(mkdtempSync(join(tmpdir(), 'legal-live-config-')), 'config.json');
    const example = parseJsonObject(readFileSync(new URL('../config.example.json', import.meta.url), 'utf8'), '配置示例');
    writeFileSync(path, JSON.stringify({ ...example, capture }));
    return path;
  };

  it('没写 capture 时按直播伴侣主程序的进程名采连麦者', () => {
    expect(loadConfig(write(undefined)).capture.processName).toBe('直播伴侣.exe');
  });

  it('换了开播软件时按配置的进程名采', () => {
    expect(loadConfig(write({ processName: ' OBS64.exe ' })).capture.processName).toBe('OBS64.exe');
  });
});
