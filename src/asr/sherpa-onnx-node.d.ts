/**
 * sherpa-onnx-node 没有自带类型，这里只声明用到的部分。字段照包里 types.js 的 JSDoc 和实测（docs/接口/sherpa-onnx.md）。
 */
declare module 'sherpa-onnx-node' {
  export interface Waveform {
    samples: Float32Array;
    sampleRate: number;
  }

  interface TransducerFiles {
    encoder: string;
    decoder: string;
    joiner: string;
  }

  interface ModelConfig {
    transducer: TransducerFiles;
    tokens: string;
    numThreads?: number;
    provider?: string;
    debug?: number;
  }

  interface FeatureConfig {
    sampleRate: number;
    featureDim: number;
  }

  export interface OnlineRecognizerConfig {
    featConfig: FeatureConfig;
    modelConfig: ModelConfig;
    decodingMethod?: 'greedy_search' | 'modified_beam_search';
    maxActivePaths?: number;
    enableEndpoint?: number;
    rule1MinTrailingSilence?: number;
    rule2MinTrailingSilence?: number;
    rule3MinUtteranceLength?: number;
    hotwordsFile?: string;
    hotwordsScore?: number;
  }

  export interface OfflineRecognizerConfig {
    featConfig: FeatureConfig;
    modelConfig: ModelConfig;
    decodingMethod?: 'greedy_search' | 'modified_beam_search';
    maxActivePaths?: number;
    hotwordsFile?: string;
    hotwordsScore?: number;
  }

  /** 实测：start_time 是这一句在这路音频里开始的秒数；timestamps 是每个词元相对 start_time 的秒数。 */
  export interface OnlineRecognizerResult {
    text: string;
    timestamps: number[];
    start_time: number;
  }

  export interface OfflineRecognizerResult {
    text: string;
  }

  export interface OnlineStream {
    acceptWaveform(wave: Waveform): void;
    inputFinished(): void;
  }

  export interface OnlineRecognizer {
    createStream(): OnlineStream;
    isReady(stream: OnlineStream): boolean;
    decode(stream: OnlineStream): void;
    isEndpoint(stream: OnlineStream): boolean;
    reset(stream: OnlineStream): void;
    getResult(stream: OnlineStream): OnlineRecognizerResult;
  }

  export interface OfflineStream {
    acceptWaveform(wave: Waveform): void;
  }

  export interface OfflineRecognizer {
    createStream(): OfflineStream;
    /** 在后台线程上识别，不挡事件循环（另一路照常出字）。 */
    decodeAsync(stream: OfflineStream): Promise<OfflineRecognizerResult>;
  }

  /**
   * 包是 CommonJS，Node 的 ESM 认不出它的具名导出（实测 import { OnlineRecognizer } 启动就报错），
   * 所以值只有默认导出一个：import sherpa from 'sherpa-onnx-node'；具名的只是类型。
   */
  const sherpa: {
    OnlineRecognizer: new (config: OnlineRecognizerConfig) => OnlineRecognizer;
    OfflineRecognizer: new (config: OfflineRecognizerConfig) => OfflineRecognizer;
    readWave(filename: string): Waveform;
  };
  export default sherpa;
}
