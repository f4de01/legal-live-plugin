/**
 * 给 iPad 带上的识别资源（#85）：两个模型、按各模型词表分好的法律热词、识别的规矩、合成语音的两路录音，
 * 写进 dist/ipad-asr/，iOS 工程把它原样放进安装包（ios/project.yml）。模型随安装包带，不在 iPad 上首次下载，理由见 docs/语音识别.md。
 *
 *   npm run build:ipad-asr [-- --audio <目录> ...]
 *
 * 模型、热词表和热词加分取 config.example.json 的 asr 一段，跟电脑版同一套；模型先用 npm run asr:models 下好。
 * --audio 的目录里放 caller.wav（连麦者）、lawyer.wav（律师）和 audio.json（{ "name": 显示名 }），npm run asr:tts 生成。
 * 包里的文件名只用 ASCII（#80：中文文件名让 AltStore 解包写盘失败），中文名只写在清单 asr.json 里。
 */
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { parseHotwords, tokenizeHotword } from '../src/asr/hotwords.ts';
import { readTokens, transducerFiles } from '../src/asr/model-files.ts';
import { ENDPOINT, LEAD_IN, TAIL } from '../src/asr/rules.ts';
import { isRecord, parseJsonObject } from '../src/json.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

export interface IpadAsrOptions {
  streamingModel: string;
  offlineModel: string;
  hotwords: string;
  hotwordsScore: number;
  /** 每个目录一对录音。 */
  audio: string[];
  outDir: string;
}

/** 一个模型在包里的样子，路径都相对 outDir。 */
export interface BundledModel {
  /** 模型目录原来的名字，报告里写明用的哪个模型。 */
  name: string;
  encoder: string;
  decoder: string;
  joiner: string;
  tokens: string;
  hotwords: string;
  /** 这个模型的词表拼不出来、因此没挂上的术语。 */
  skippedHotwords: string[];
}

/** 写进 asr.json 的清单，Swift 照它加载（ios/Listen/AsrManifest.swift）。 */
export interface IpadAsrManifest {
  streaming: BundledModel;
  offline: BundledModel;
  hotwordsScore: number;
  /** 断句的规矩（秒），见 src/asr/rules.ts。 */
  endpoint: typeof ENDPOINT & { leadIn: number; tail: number };
  audio: { name: string; caller: string; lawyer: string }[];
}

export async function buildIpadAsr(options: IpadAsrOptions): Promise<IpadAsrManifest> {
  // 先把要用的都找齐，缺了就报错，不写半套
  const sources = { streaming: transducerFiles(options.streamingModel), offline: transducerFiles(options.offlineModel) };
  const terms = parseHotwords(readFileSync(options.hotwords, 'utf8'));
  const audio = options.audio.map((dir) => {
    const info = parseJsonObject(readFileSync(join(dir, 'audio.json'), 'utf8'), join(dir, 'audio.json'));
    if (typeof info.name !== 'string' || !info.name) throw new Error(`${dir}/audio.json 里没有 name`);
    return { dir, name: info.name };
  });

  rmSync(options.outDir, { recursive: true, force: true });
  const bundle = (kind: 'streaming' | 'offline', modelDir: string): BundledModel => {
    const files = sources[kind];
    const dir = join(options.outDir, kind);
    mkdirSync(dir, { recursive: true });
    for (const part of ['encoder', 'decoder', 'joiner'] as const) copyFileSync(files[part], join(dir, `${part}.onnx`));
    copyFileSync(files.tokens, join(dir, 'tokens.txt'));
    const tokens = readTokens(readFileSync(files.tokens, 'utf8'));
    const skippedHotwords: string[] = [];
    const lines = terms.flatMap((term) => {
      const tokenized = tokenizeHotword(term, tokens);
      if (tokenized === null) skippedHotwords.push(term);
      return tokenized === null ? [] : [tokenized];
    });
    writeFileSync(join(dir, 'hotwords.txt'), `${lines.join('\n')}\n`);
    const name = resolve(modelDir).split(/[\\/]/).pop() ?? kind;
    return {
      name,
      encoder: `${kind}/encoder.onnx`,
      decoder: `${kind}/decoder.onnx`,
      joiner: `${kind}/joiner.onnx`,
      tokens: `${kind}/tokens.txt`,
      hotwords: `${kind}/hotwords.txt`,
      skippedHotwords,
    };
  };
  const manifest: IpadAsrManifest = {
    streaming: bundle('streaming', options.streamingModel),
    offline: bundle('offline', options.offlineModel),
    hotwordsScore: options.hotwordsScore,
    endpoint: { ...ENDPOINT, leadIn: LEAD_IN, tail: TAIL },
    audio: audio.map(({ dir, name }, index) => {
      const to = `audio/${index + 1}`;
      mkdirSync(join(options.outDir, to), { recursive: true });
      for (const file of ['caller.wav', 'lawyer.wav']) copyFileSync(join(dir, file), join(options.outDir, to, file));
      return { name, caller: `${to}/caller.wav`, lawyer: `${to}/lawyer.wav` };
    }),
  };
  writeFileSync(join(options.outDir, 'asr.json'), JSON.stringify(manifest, null, 2));
  return manifest;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { audio: { type: 'string', multiple: true, default: [] } } });
  const example = parseJsonObject(readFileSync(join(ROOT, 'config.example.json'), 'utf8'), 'config.example.json');
  const asr = example.asr;
  if (!isRecord(asr) || typeof asr.streamingModel !== 'string' || typeof asr.offlineModel !== 'string' || typeof asr.hotwords !== 'string') {
    throw new Error('config.example.json 里的 asr 一段不全');
  }
  const outDir = join(ROOT, 'dist/ipad-asr');
  const manifest = await buildIpadAsr({
    streamingModel: join(ROOT, asr.streamingModel),
    offlineModel: join(ROOT, asr.offlineModel),
    hotwords: join(ROOT, asr.hotwords),
    hotwordsScore: typeof asr.hotwordsScore === 'number' ? asr.hotwordsScore : 0,
    audio: values.audio.map((dir) => resolve(dir)),
    outDir,
  });
  console.log(`识别资源写进 ${outDir}：流式 ${manifest.streaming.name}，定稿 ${manifest.offline.name}，录音 ${manifest.audio.length} 对`);
  for (const kind of ['streaming', 'offline'] as const) {
    const skipped = manifest[kind].skippedHotwords;
    if (skipped.length) console.log(`  ${kind === 'streaming' ? '流式' : '定稿'}模型的词表拼不出来、没挂上的术语 ${skipped.length} 个：${skipped.join('、')}`);
  }
}
