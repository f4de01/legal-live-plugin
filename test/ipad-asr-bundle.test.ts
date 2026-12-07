/**
 * 给 iPad 带上的识别资源（#85，npm run build:ipad-asr）：模型和法律热词表跟电脑版同一套，热词按各模型的词表分好，
 * 断句规矩和解码参数照电脑版写进清单，合成语音的两路录音一起带上。包里的文件名只用 ASCII（#80）。
 * 模型用空文件代替：这里只看选了哪些文件、写了什么清单。
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { buildIpadAsr } from '../tools/build-ipad-asr.ts';

const root = mkdtempSync(join(tmpdir(), 'ipad-asr-bundle-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function dir(name: string, files: Record<string, string>) {
  const path = join(root, name);
  mkdirSync(path, { recursive: true });
  for (const [file, text] of Object.entries(files)) writeFileSync(join(path, file), text);
  return path;
}

/** 流式模型的词表是原字，「讼」不在里面；定稿模型的词表是「▁字」。 */
function models() {
  return {
    streamingModel: dir('streaming-zh', {
      'encoder.onnx': 'fp32',
      'encoder.int8.onnx': 'int8',
      'decoder.onnx': 'decoder',
      'joiner.int8.onnx': 'joiner',
      'tokens.txt': ['<blk> 0', '诉 1', '时 2', '效 3', '定 4', '金 5'].join('\n'),
      'README.md': '不带',
    }),
    offlineModel: dir('offline-zh', {
      'encoder-epoch-99-avg-1.int8.onnx': 'int8',
      'decoder-epoch-99-avg-1.onnx': 'decoder',
      'joiner-epoch-99-avg-1.int8.onnx': 'joiner',
      'tokens.txt': ['<blk> 0', '▁诉 1', '▁讼 2', '▁时 3', '▁效 4', '▁定 5', '▁金 6'].join('\n'),
    }),
  };
}

const hotwords = () => dir('asr', { 'hotwords.txt': '# 注释\n诉讼时效\n定金\n' });

describe('iPad 的识别资源', () => {
  it('模型取 int8 的那几个文件、改成 ASCII 名字；热词按各自的词表分好，挂不上的列进清单', async () => {
    const out = join(root, 'out-1');
    const manifest = await buildIpadAsr({ ...models(), hotwords: join(hotwords(), 'hotwords.txt'), hotwordsScore: 1.5, audio: [], outDir: out });

    expect(manifest.streaming).toMatchObject({ name: 'streaming-zh', encoder: 'streaming/encoder.onnx', tokens: 'streaming/tokens.txt' });
    expect(readFileSync(join(out, 'streaming/encoder.onnx'), 'utf8')).toBe('int8');
    expect(readdirSync(join(out, 'streaming')).sort()).toEqual(['decoder.onnx', 'encoder.onnx', 'hotwords.txt', 'joiner.onnx', 'tokens.txt']);
    expect(readFileSync(join(out, 'streaming/hotwords.txt'), 'utf8')).toBe('定 金\n');
    expect(manifest.streaming.skippedHotwords).toEqual(['诉讼时效']);
    expect(readFileSync(join(out, 'offline/hotwords.txt'), 'utf8')).toBe('▁诉 ▁讼 ▁时 ▁效\n▁定 ▁金\n');
    expect(manifest.offline.skippedHotwords).toEqual([]);
    expect(manifest.hotwordsScore).toBe(1.5);
    expect(manifest.endpoint).toEqual({ afterSpeech: 0.8, silenceOnly: 2.4, maxUtterance: 20, leadIn: 0.5, tail: 0.4 });
    expect(manifest.decoder).toEqual({ sampleRate: 16000, featureDim: 80, numThreads: 2, decodingMethod: 'modified_beam_search', maxActivePaths: 4 });
    expect(JSON.parse(readFileSync(join(out, 'asr.json'), 'utf8'))).toEqual(manifest);
  });

  it('两路录音带上，清单里写中文名，包里的文件名只用 ASCII', async () => {
    const out = join(root, 'out-2');
    const audio = dir('audio-pair', { 'caller.wav': 'c', 'lawyer.wav': 'l', 'audio.json': JSON.stringify({ name: '劳动-口头辞退（合成语音）' }) });
    const manifest = await buildIpadAsr({ ...models(), hotwords: join(hotwords(), 'hotwords.txt'), hotwordsScore: 1.5, audio: [audio], outDir: out });

    expect(manifest.audio).toEqual([{ name: '劳动-口头辞退（合成语音）', caller: 'audio/1/caller.wav', lawyer: 'audio/1/lawyer.wav' }]);
    expect(readFileSync(join(out, 'audio/1/lawyer.wav'), 'utf8')).toBe('l');
    const files = (function list(at: string): string[] {
      return readdirSync(at, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? list(join(at, e.name)) : [relative(out, join(at, e.name))]));
    })(out);
    expect(files.filter((file) => /[^\x20-\x7e]/.test(file))).toEqual([]);
  });

  it('模型没下时说清楚缺哪个、怎么下，不写半套', async () => {
    const out = join(root, 'out-3');
    await expect(
      buildIpadAsr({ ...models(), offlineModel: join(root, 'nope'), hotwords: join(hotwords(), 'hotwords.txt'), hotwordsScore: 1.5, audio: [], outDir: out }),
    ).rejects.toThrow(/nope.*npm run asr:models/);
    expect(existsSync(join(out, 'asr.json'))).toBe(false);
  });
});
