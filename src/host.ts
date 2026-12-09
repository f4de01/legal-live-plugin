/**
 * 宿主：核心对运行环境的全部要求（ADR-0003）：发网络请求、写文字记录、读配置，外加一句配置从哪来，报错时用。
 * 核心管线、大模型后端、法规检索、政府网站搜索只经这里碰外界，
 * 所以核心能原样在电脑的 Node 里跑（src/cli/host.ts），也能打成核心包在 iPad 的 WebView 里跑（由 Swift 外壳实现）。
 */
/**
 * 发一次网络请求，形状同标准 fetch。流式返回从 response.body 逐段读出，宿主要边收边转，不能收齐了再给。
 * 连接没建起来时核心自动重试一次（src/connect.ts 的 notConnected）。Node 宿主就是 Node 的 fetch，按它的错误形状认；
 * 别的宿主在拿到回应之前失败时抛 HostFetchError，带上系统报的 domain 和 code，核心按这两个字段认。
 */
export type Fetch = (url: string | URL, init: RequestInit) => Promise<Response>;

/**
 * 别的宿主（iPad 外壳，src/ipad/bridge.ts）代发请求、还没拿到回应就失败时抛的错。message 给人看；
 * domain、code 是系统报的原样（iPad 上是 URLSession 的 NSError），给程序判断，不从 message 里解析。
 */
export class HostFetchError extends Error {
  readonly domain: string | undefined;
  readonly code: number | undefined;

  constructor(message: string, domain: string | undefined, code: number | undefined) {
    super(message);
    this.name = 'HostFetchError';
    this.domain = domain;
    this.code = code;
  }
}

export interface Host {
  fetch: Fetch;
  /**
   * 写一份文字记录。folder 是这一场直播的文件夹名，file 是这一位连麦者那份的文件名（不含路径），
   * 文件夹由宿主按需建在它的记录目录下。返回写到了哪，给人看。
   */
  writeRecord(folder: string, file: string, text: string): Promise<string>;
  /**
   * 读密钥和配置：一个 JSON 对象，形状见 src/core-config.ts 的 CoreConfig，多余的字段不管。
   * 核心不原样信任，起来前先校验，缺项或写错时不起来。
   */
  readConfig(): Promise<unknown>;
  /** 配置从哪来，写在配置报错的开头，如「配置文件 <路径>」「设置」。 */
  configSource: string;
}
