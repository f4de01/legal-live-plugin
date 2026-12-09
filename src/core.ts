/**
 * 核心：读配置、建大模型后端、法规检索和政府网站搜索、起核心管线、写文字记录，碰外界的全经宿主（src/host.ts）。
 * 电脑上 replay、listen、live 配 Node 宿主用它（src/cli/session.ts）；iPad 上由核心包（npm run build:ipad）配 Swift 外壳的宿主用它。
 * 这里和它引到的模块不能用 Node 独有的东西，核心包的测试会拦。
 */
import { parseCoreConfig, type CoreConfig } from './core-config.ts';
import { createGovSearch } from './gov/create.ts';
import type { Host } from './host.ts';
import { createLawSearch } from './law/create.ts';
import type { LawSearchRequest } from './law/search.ts';
import { createLlmBackend } from './llm/create.ts';
import { createPipeline, type Pipeline, type PipelineDeps } from './pipeline/pipeline.ts';
import { createRecordStore } from './record/store.ts';

export type { Host } from './host.ts';
/** 别的宿主经这里取，核心包里才只有一份这个类，核心的 instanceof 认得出（tools/build-ipad.ts 把副屏通道引的核心指向 core.js）。 */
export { HostFetchError } from './host.ts';
export { parseScript } from './script/parse.ts';
/** 副屏通道（src/ipad/transport.ts）经这里取：直接引 status.ts 会把 timeout.ts 的 TimeoutError 再打一份。 */
export { errorOrOk } from './pipeline/status.ts';

export interface CoreOptions {
  /** 核心管线发给副屏的每个事件。 */
  emit: PipelineDeps['emit'];
  /** 外部依赖出错或超时；副屏保持不动，只有检索指示变色。 */
  onError?: PipelineDeps['onError'];
  /** 每次真发出法规检索时调用；count 是这一场到目前为止的次数（积分按次扣）。 */
  onLawSearch?: (request: LawSearchRequest, count: number) => void;
  /** 给工程师看的一行：文字记录写到了哪、连接没建起来重试成功了（iPad 上经外壳记进 App 日志）。 */
  log: (line: string) => void;
  /** 给工程师看的出错行（文字记录没写进去）；不给时用 log。 */
  logError?: (line: string) => void;
}

export interface Core {
  config: CoreConfig;
  pipeline: Pipeline;
  /** 法规检索到目前为止的次数。 */
  lawCalls(): number;
  /** 直播结束：归档当前这一位，等所有文字记录都经宿主写完。 */
  end(): Promise<void>;
}

export async function startCore(host: Host, { emit, onError, onLawSearch, log, logError = log }: CoreOptions): Promise<Core> {
  // 宿主给的配置先校验：缺项或写错时不起来，报错以宿主的说法开头、指名字段
  const config = parseCoreConfig(await host.readConfig(), host.configSource);
  const law = createLawSearch(config, host.fetch, log);
  let lawCalls = 0;
  const countedLaw: typeof law = {
    search(request, signal) {
      lawCalls += 1;
      onLawSearch?.(request, lawCalls);
      return law.search(request, signal);
    },
  };
  const records = createRecordStore((folder, file, text) => host.writeRecord(folder, file, text), Date.now());
  /** 还没写完的文字记录，end() 要等它们。 */
  const writing = new Set<Promise<void>>();
  const pipeline = createPipeline({
    llm: createLlmBackend(config, host.fetch, log),
    law: countedLaw,
    gov: createGovSearch(config, host.fetch, log),
    clock: { now: () => Date.now() },
    emit,
    onError,
    archive(record) {
      // 记录写不进去不该打断直播，只报出来
      const write = records.save(record).then(
        (where) => log(`文字记录：${where}`),
        (error: unknown) => logError(`文字记录没写进去：${error instanceof Error ? error.message : String(error)}`),
      );
      writing.add(write);
      void write.finally(() => writing.delete(write));
    },
  });
  return {
    config,
    pipeline,
    lawCalls: () => lawCalls,
    async end() {
      pipeline.close();
      await Promise.all(writing);
    },
  };
}
