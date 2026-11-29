import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { createGovSearch } from '../src/gov/create.ts';
import { createLawSearch } from '../src/law/create.ts';
import { createLlmBackend } from '../src/llm/create.ts';

// 工程师照 config.example.json 抄一份填密钥；示例跟不上读配置的代码，回放命令一启动就报错
describe('配置示例', () => {
  it('config.example.json 读得通，选出的大模型后端、法律检索源和政府网站搜索源都建得起来', () => {
    const config = loadConfig(fileURLToPath(new URL('../config.example.json', import.meta.url)));

    expect(() => createLlmBackend(config)).not.toThrow();
    expect(() => createLawSearch(config)).not.toThrow();
    expect(() => createGovSearch(config)).not.toThrow();
  });
});
