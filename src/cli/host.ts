/**
 * 电脑上的宿主（src/host.ts）：Node 自带的 fetch、配置文件 config.local.json、写进配置里 records.dir 的文字记录。
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { configPath, configSource, loadConfig, type Config } from '../config.ts';
import type { Host } from '../host.ts';

export interface NodeHost extends Host {
  /** 配置在启动时读一次；电脑上别处（采集、识别、副屏端口）也要用它。 */
  config: Config;
}

export function createNodeHost(path = configPath()): NodeHost {
  const config = loadConfig(path);
  return {
    config,
    fetch: (url, init) => fetch(url, init),
    async writeRecord(folder, file, text) {
      const dir = join(config.records.dir, folder);
      await mkdir(dir, { recursive: true });
      const where = join(dir, file);
      await writeFile(where, text);
      return where;
    },
    // 读配置时已按同一套规矩校验过，核心再校验一遍不会出错
    readConfig: () => Promise.resolve(config),
    configSource: configSource(path),
  };
}
