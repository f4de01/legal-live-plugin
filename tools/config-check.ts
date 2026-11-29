/**
 * 本机配置检查：读一遍本机配置（config.local.json 或 LEGAL_LIVE_CONFIG），并试着建起各个后端。
 * 读不通只打印警告，不让 npm run check 失败：配置是本机的事，不该拦提交；
 * 但冒烟检查用的是假配置，本机配置跟不上新加的字段时，只有这里会说。
 *
 *   npm run config:check
 */
import { existsSync } from 'node:fs';
import { configPath, loadConfig } from '../src/config.ts';
import { createGovSearch } from '../src/gov/create.ts';
import { createLawSearch } from '../src/law/create.ts';
import { createLlmBackend } from '../src/llm/create.ts';

const path = configPath();
if (!existsSync(path)) {
  console.log(`本机配置检查：没有 ${path}，跳过。要跑真实回放，照 config.example.json 抄一份。`);
} else {
  const problems: string[] = [];
  try {
    const config = loadConfig(path);
    for (const create of [createLlmBackend, createLawSearch, createGovSearch]) {
      try {
        create(config);
      } catch (error) {
        problems.push(error instanceof Error ? error.message : String(error));
      }
    }
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  }
  if (problems.length) {
    console.warn(`⚠ 本机配置检查：${path} 跟不上当前代码，真实回放会启动失败（不影响提交）：`);
    for (const problem of problems) console.warn(`  - ${problem}`);
  } else {
    console.log('本机配置检查通过');
  }
}
