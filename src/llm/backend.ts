/** 大模型后端：可替换的接口。DeepSeek 是第一个实现，以后接 Codex app server、Claude 订阅。 */

export interface LlmRequest {
  system: string;
  user: string;
  /** 要求后端只输出一个 JSON 对象。 */
  json: boolean;
}

export interface LlmBackend {
  /**
   * 流式输出文字片段，拼起来就是完整回答。
   * signal 触发时这次请求不再有人等：超时、结论被更新一轮取代、切到下一位或直播结束。实现应随之中止请求。
   */
  stream(request: LlmRequest, signal?: AbortSignal): AsyncIterable<string>;
}
