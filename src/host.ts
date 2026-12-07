/**
 * 宿主：核心对运行环境的全部要求，只有三件事（ADR-0003）。核心管线、大模型后端、法规检索、政府网站搜索只经这里碰外界，
 * 所以核心能原样在电脑的 Node 里跑（src/cli/host.ts），也能打成核心包在 iPad 的 WebView 里跑（由 Swift 外壳实现）。
 */
import type { Config } from './config.ts';

/**
 * 发一次网络请求，形状同标准 fetch。流式返回从 response.body 逐段读出，宿主要边收边转，不能收齐了再给。
 * 连接没建起来时核心自动重试一次，只认 Node fetch 的错误形状（src/connect.ts 的 notConnected）；
 * 别的宿主报的连接错误不是这个形状时不重试，照常报错。
 */
export type Fetch = (url: string | URL, init: RequestInit) => Promise<Response>;

export interface Host {
  fetch: Fetch;
  /**
   * 写一份文字记录。folder 是这一场直播的文件夹名，file 是这一位连麦者那份的文件名（不含路径），
   * 文件夹由宿主按需建在它的记录目录下。返回写到了哪，给人看。
   */
  writeRecord(folder: string, file: string, text: string): Promise<string>;
  /** 读密钥和配置。 */
  readConfig(): Promise<Config>;
}
