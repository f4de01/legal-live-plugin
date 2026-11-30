/**
 * 本机语音识别（sherpa-onnx）：每路声音一个识别流，边说边出临时片段；流式模型判断一句话说完后，
 * 把这一句的音频交给非流式模型重新识别，结果作为定稿片段，副屏上替换这一句的临时文字。两个模型都挂法律术语热词表。
 *
 * 认出的字不确定，不进自动化测试（片段编号、临时片段和定稿的对应由 test/asr-recognizer.test.ts 用模型替身测）；质量用录音打分（npm run asr:score），接口实测见 docs/接口/sherpa-onnx.md。
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sherpa, { type OnlineRecognizerResult } from 'sherpa-onnx-node';
import type { Speaker, TranscriptSegment } from '../pipeline/types.ts';
import { parseHotwords, tokenizeHotword } from './hotwords.ts';

export interface RecognizerOptions {
  streamingModel: string;
  offlineModel: string;
  hotwords: string;
  hotwordsScore: number;
}

export interface ChannelHandlers {
  /**
   * 临时片段（同一句越认越长，每变一次给一次）和定稿片段，同一句的编号相同（`连麦者-3`）；
   * 同一个识别器给出的不同句，编号不重复，不论开了几路。
   * 同一路里一句的定稿给出之前，不会给下一句的临时片段；副屏按编号替换，不靠这个顺序。
   */
  onSegment(segment: TranscriptSegment): void;
  /** 每句定稿之后报一次：null 是定稿模型正常；否则是出错原因，这一句改用流式模型的字定稿。 */
  onFinalized(problem: string | null): void;
}

export interface Channel {
  /** 喂进这一路的一段音频（单声道，[-1, 1]）。从第一次喂进开始算这一次连麦的第 0 毫秒。 */
  accept(samples: Float32Array, sampleRate: number): void;
  /** 这一路的声音结束：还没说完的那一句也定稿，等所有定稿给出。 */
  finish(): Promise<void>;
}

export interface Recognizer {
  channel(speaker: Speaker, handlers: ChannelHandlers): Channel;
  /** 热词表里这个模型的词表拼不出来、因此没挂上的术语（流式模型、定稿模型分开）。 */
  skippedHotwords: { streaming: string[]; offline: string[] };
}

/**
 * 一句话说完的判断（秒）：认出字之后静了多久算说完；什么也没认出时静多久清一次；一句最长多久强制断开。
 * 尾静音越短定稿越快，但一句话中间换气也会被断开；断开只影响定稿的粒度，核心管线按句处理不受影响。
 */
const ENDPOINT = { afterSpeech: 0.8, silenceOnly: 2.4, maxUtterance: 20 };
/** 切一句音频交给定稿模型时，前后各多留一点（秒）：流式结果的开始时间偏晚、最后一个字的时间戳落在字的中间。 */
const LEAD_IN = 0.5;
const TAIL = 0.4;

export function createRecognizer(options: RecognizerOptions): Recognizer {
  const streaming = transducerFiles(options.streamingModel);
  const offline = transducerFiles(options.offlineModel);
  const terms = parseHotwords(readFileSync(options.hotwords, 'utf8'));
  const hotwordsDir = mkdtempSync(join(tmpdir(), 'legal-live-hotwords-'));
  const skippedHotwords: Recognizer['skippedHotwords'] = { streaming: [], offline: [] };
  const hotwordsFor = (name: keyof Recognizer['skippedHotwords'], tokensPath: string) => {
    const tokens = new Set(readFileSync(tokensPath, 'utf8').split(/\r?\n/).map((line) => line.split(' ')[0] ?? ''));
    const lines = terms.flatMap((term) => {
      const tokenized = tokenizeHotword(term, tokens);
      if (tokenized === null) skippedHotwords[name].push(term);
      return tokenized === null ? [] : [tokenized];
    });
    const path = join(hotwordsDir, `${name}.txt`);
    writeFileSync(path, `${lines.join('\n')}\n`);
    return path;
  };
  const featConfig = { sampleRate: 16000, featureDim: 80 };
  const modelConfig = (files: TransducerPaths) => ({
    transducer: { encoder: files.encoder, decoder: files.decoder, joiner: files.joiner },
    tokens: files.tokens,
    numThreads: 2,
    provider: 'cpu',
    debug: 0,
  });
  const online = new sherpa.OnlineRecognizer({
    featConfig,
    modelConfig: modelConfig(streaming),
    decodingMethod: 'modified_beam_search',
    maxActivePaths: 4,
    enableEndpoint: 1,
    rule1MinTrailingSilence: ENDPOINT.silenceOnly,
    rule2MinTrailingSilence: ENDPOINT.afterSpeech,
    rule3MinUtteranceLength: ENDPOINT.maxUtterance,
    hotwordsFile: hotwordsFor('streaming', streaming.tokens),
    hotwordsScore: options.hotwordsScore,
  });
  const offlineRecognizer = new sherpa.OfflineRecognizer({
    featConfig,
    modelConfig: modelConfig(offline),
    decodingMethod: 'modified_beam_search',
    maxActivePaths: 4,
    hotwordsFile: hotwordsFor('offline', offline.tokens),
    hotwordsScore: options.hotwordsScore,
  });

  /** 两路共用一个定稿模型，一次只识别一句，免得两个后台线程同时用一个模型。 */
  let decoding: Promise<unknown> = Promise.resolve();
  const decodeFinal = (samples: Float32Array, sampleRate: number) => {
    const run = decoding.then(async () => {
      const stream = offlineRecognizer.createStream();
      stream.acceptWaveform({ samples, sampleRate });
      return (await offlineRecognizer.decodeAsync(stream)).text;
    });
    decoding = run.catch(() => {});
    return run;
  };

  /**
   * 片段编号的序号在整个识别器里往上数，不按路重来：同一个说话人重开一路（如采集中断后恢复），
   * 编号也不会和之前的撞上，副屏不会把旧的一句当成要替换的那一句。
   */
  let segmentCount = 0;
  const nextSegmentId = (speaker: Speaker) => {
    segmentCount += 1;
    return `${speaker}-${segmentCount}`;
  };

  return {
    skippedHotwords,
    channel(speaker, { onSegment, onFinalized }) {
      const stream = online.createStream();
      let sampleRate = 16000;
      /** 还没切走的音频，第一个样本在这一路的第 kept 个样本处。 */
      let audio = new Float32Array(0);
      let kept = 0;
      let received = 0;
      /**
       * 这一句上过屏的最后一版流式结果（有字的）。断句时只要它不为空就定稿：
       * 流式结果偶尔回退成空串，已上屏的临时片段也得有定稿替换它。
       */
      let heard: { text: string; result: OnlineRecognizerResult } | null = null;
      /** 排着队等定稿的片段数；不为 0 时新一句的临时片段先压着，只留最新的。 */
      let queued = 0;
      let heldTemp: TranscriptSegment | null = null;
      let finals: Promise<void> = Promise.resolve();
      /** 正在说的这一句的片段编号：临时片段和它的定稿用同一个，断句后换下一个。 */
      let segmentId = nextSegmentId(speaker);

      /** 最后一个字在这一路音频里的秒数。 */
      const lastWordAt = (result: OnlineRecognizerResult) => result.start_time + (result.timestamps.at(-1) ?? 0);

      function showTemp(segment: TranscriptSegment) {
        if (queued > 0) heldTemp = segment;
        else onSegment(segment);
      }

      /** 这一句说完了：切出它的音频交给定稿模型，定稿给出前不给下一句的临时片段。 */
      function finalize({ text: streamingText, result }: { text: string; result: OnlineRecognizerResult }) {
        const from = Math.max(kept, Math.round((result.start_time - LEAD_IN) * sampleRate));
        const to = Math.min(received, Math.round((lastWordAt(result) + TAIL) * sampleRate));
        const samples = audio.slice(from - kept, Math.max(from, to) - kept);
        audio = audio.slice(Math.max(0, to - kept));
        kept = Math.max(kept, to);
        const atMs = Math.round(lastWordAt(result) * 1000);
        const id = segmentId;
        segmentId = nextSegmentId(speaker);
        queued += 1;
        heldTemp = null;
        finals = finals.then(async () => {
          let text = streamingText;
          let problem: string | null = null;
          try {
            text = tidy(await decodeFinal(samples, sampleRate)) || streamingText;
          } catch (error) {
            problem = `定稿模型出错，这段转写用的是流式识别的字：${error instanceof Error ? error.message : String(error)}`;
          }
          // 下游（核心管线、副屏）出错也不能卡住这一路后面的定稿：先记账，再交出去
          queued -= 1;
          const held = queued === 0 ? heldTemp : null;
          if (held) heldTemp = null;
          try {
            onSegment({ id, speaker, atMs, text, final: true });
            onFinalized(problem);
            if (held) onSegment(held);
          } catch (error) {
            console.error(`${speaker}一路的转写片段交给核心管线时出错：`, error);
          }
        });
      }

      function decodeAvailable() {
        while (online.isReady(stream)) online.decode(stream);
        const result = online.getResult(stream);
        const text = tidy(result.text);
        if (text && text !== heard?.text) {
          heard = { text, result };
          showTemp({ id: segmentId, speaker, atMs: Math.round(lastWordAt(result) * 1000), text, final: false });
        }
      }

      return {
        accept(samples, rate) {
          sampleRate = rate;
          received += samples.length;
          const grown = new Float32Array(audio.length + samples.length);
          grown.set(audio);
          grown.set(samples, audio.length);
          audio = grown;
          stream.acceptWaveform({ samples, sampleRate: rate });
          decodeAvailable();
          if (!online.isEndpoint(stream)) return;
          if (heard) finalize(heard);
          else {
            // 一直没认出字（静音、杂音）：音频不留着
            audio = new Float32Array(0);
            kept = received;
          }
          online.reset(stream);
          heard = null;
        },
        async finish() {
          // 补一段静音，让最后几个字从流式模型里出来
          stream.acceptWaveform({ samples: new Float32Array(Math.round(sampleRate * TAIL * 2)), sampleRate });
          stream.inputFinished();
          decodeAvailable();
          if (heard) finalize(heard);
          heard = null;
          await finals;
        },
      };
    },
  };
}

/** 去掉汉字和标点旁边的空格（定稿模型会在标点后加空格），英文单词之间的空格留着。 */
function tidy(text: string): string {
  return text.trim().replace(/\s+/g, ' ').replace(/ (?![A-Za-z0-9])|(?<![A-Za-z0-9]) /g, '');
}

interface TransducerPaths {
  encoder: string;
  decoder: string;
  joiner: string;
  tokens: string;
}

/** 在模型目录里找 transducer 的三个文件和词表；有 int8 量化版的用量化版。 */
function transducerFiles(dir: string): TransducerPaths {
  if (!existsSync(dir)) throw new Error(`找不到语音识别模型 ${dir}，先跑 npm run asr:models 下载`);
  const files = readdirSync(dir);
  const pick = (part: string) => {
    const candidates = files.filter((name) => name.startsWith(part) && name.endsWith('.onnx'));
    const chosen = candidates.find((name) => name.includes('.int8.')) ?? candidates[0];
    if (!chosen) throw new Error(`语音识别模型 ${dir} 里没有 ${part}*.onnx，配置的应当是 transducer 模型的目录`);
    return join(dir, chosen);
  };
  const tokens = join(dir, 'tokens.txt');
  if (!existsSync(tokens)) throw new Error(`语音识别模型 ${dir} 里没有 tokens.txt`);
  return { encoder: pick('encoder'), decoder: pick('decoder'), joiner: pick('joiner'), tokens };
}
