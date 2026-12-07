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
  /** 语音识别只有 npm run listen 用，缺了不影响剧本回放，分开报。 */
  const asrProblems: string[] = [];
  try {
    const config = loadConfig(path);
    for (const create of [createLlmBackend, createLawSearch, createGovSearch]) {
      try {
        create(config, fetch);
      } catch (error) {
        problems.push(error instanceof Error ? error.message : String(error));
      }
    }
    // 只查路径在不在，不加载几百 MB 的模型
    if (!config.asr) {
      asrProblems.push('没有 asr，照 config.example.json 补上，模型用 npm run asr:models 下载');
    } else {
      const { streamingModel, offlineModel, hotwords } = config.asr;
      const paths: [string, string][] = [['流式模型', streamingModel], ['定稿模型', offlineModel], ['热词表', hotwords]];
      for (const [what, at] of paths) {
        if (!existsSync(at)) asrProblems.push(`asr 的${what}不存在：${at}${what === '热词表' ? '' : '（npm run asr:models 下载）'}`);
      }
    }
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  }
  if (problems.length) {
    console.warn(`⚠ 本机配置检查：${path} 跟不上当前代码，真实回放会启动失败（不影响提交）：`);
    for (const problem of problems) console.warn(`  - ${problem}`);
  }
  if (asrProblems.length) {
    console.warn(`⚠ 本机配置检查：${path} 的语音识别没配好，npm run listen 用不了，剧本回放不受影响（不影响提交）：`);
    for (const problem of asrProblems) console.warn(`  - ${problem}`);
  }
  if (!problems.length && !asrProblems.length) console.log('本机配置检查通过');
}
