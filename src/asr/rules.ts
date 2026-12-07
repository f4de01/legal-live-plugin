/**
 * 识别的规矩：电脑版（src/asr/recognizer.ts）照它用，iPad 版由 npm run build:ipad-asr 写进识别资源的清单，
 * Swift 照清单用（#85），两边是同一套。
 */

/**
 * 一句话怎么断、怎么切（秒）。
 * - afterSpeech、silenceOnly、maxUtterance：认出字之后静了多久算说完；什么也没认出时静多久清一次；一句最长多久强制断开。
 *   尾静音越短定稿越快，但一句话中间换气也会被断开；断开只影响定稿的粒度，核心管线按句处理不受影响。
 * - leadIn、tail：切一句音频交给定稿模型时，前后各多留一点：流式结果的开始时间偏晚、最后一个字的时间戳落在字的中间。
 */
export const ENDPOINT = { afterSpeech: 0.8, silenceOnly: 2.4, maxUtterance: 20, leadIn: 0.5, tail: 0.4 };

/** 两个模型（流式、定稿）共用的解码参数：特征、每个模型的线程数、解码方法（热词要 modified_beam_search）。 */
export const DECODER = {
  sampleRate: 16000,
  featureDim: 80,
  numThreads: 2,
  decodingMethod: 'modified_beam_search',
  maxActivePaths: 4,
} as const;
