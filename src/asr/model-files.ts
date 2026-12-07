import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export interface TransducerPaths {
  encoder: string;
  decoder: string;
  joiner: string;
  tokens: string;
}

/** 在模型目录里找 transducer 的三个文件和词表；有 int8 量化版的用量化版。 */
export function transducerFiles(dir: string): TransducerPaths {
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

/** 词表文件里的词元：每行第一个空格前的部分。 */
export function readTokens(text: string): Set<string> {
  return new Set(text.split(/\r?\n/).map((line) => line.split(' ')[0] ?? ''));
}
