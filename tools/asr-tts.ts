/**
 * 合成语音的两路录音（#85，只在 Windows 上）：用 Windows 自带的中文语音（Microsoft Huihui）把一段剧本逐句合成，
 * 按剧本的时间排成连麦者、律师两路单声道 16 kHz 16 位 WAV，给 iPad 的录音识别带上（npm run build:ipad-asr -- --audio <目录>），
 * 电脑上也能拿它跑 npm run listen。合成语音吐字标准、没有噪声，只验链路，不代表真实效果（docs/语音识别.md）。
 *
 *   npm run asr:tts -- scenarios/劳动-口头辞退.txt <输出目录>
 *
 * 输出目录里写 caller.wav、lawyer.wav 和 audio.json（{ "name": "<剧本名>（合成语音）" }）。
 * 合成出来的一句比剧本里留的时间长时，这一句和后面的都往后挪，两个人的话不重叠。
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Speaker } from '../src/pipeline/types.ts';
import { parseScript } from '../src/script/parse.ts';

const SAMPLE_RATE = 16000;

export interface SynthesizedLine {
  speaker: Speaker;
  /** 剧本里这一句的时刻。 */
  atMs: number;
  samples: Int16Array;
}

/**
 * 把合成好的每一句排进两路：放在剧本里的时刻，前面的句子还没说完时挪到它说完、再停 gapMs 之后，
 * 挪了多少，后面的句子都跟着挪。两路一样长，最后一句后面留 tailMs 静音，让识别判断这一句说完了。
 */
export function arrangeTracks(lines: readonly SynthesizedLine[], sampleRate: number, { gapMs, tailMs }: { gapMs: number; tailMs: number }) {
  const at = (ms: number) => Math.round((ms * sampleRate) / 1000);
  let shift = 0;
  let end = 0;
  const placed = lines.map((line) => {
    const start = Math.max(at(line.atMs) + shift, end === 0 ? 0 : end + at(gapMs));
    shift = start - at(line.atMs);
    end = start + line.samples.length;
    return { ...line, start };
  });
  const length = end + at(tailMs);
  const caller = new Int16Array(length);
  const lawyer = new Int16Array(length);
  for (const line of placed) (line.speaker === '连麦者' ? caller : lawyer).set(line.samples, line.start);
  return { caller, lawyer };
}

/** 单声道 16 位 PCM 的 WAV。 */
export function encodeWav(samples: Int16Array, sampleRate: number): Buffer {
  const header = Buffer.alloc(44);
  const dataBytes = samples.length * 2;
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // 单声道
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataBytes, 40);
  const data = Buffer.alloc(dataBytes);
  samples.forEach((sample, index) => data.writeInt16LE(sample, index * 2));
  return Buffer.concat([header, data]);
}

/** 读单声道 16 位 PCM 的 WAV（System.Speech 写出来的就是这样），按块找 fmt 和 data。 */
export function decodeWav(wav: Buffer, source: string): { samples: Int16Array; sampleRate: number } {
  if (wav.subarray(0, 4).toString('ascii') !== 'RIFF' || wav.subarray(8, 12).toString('ascii') !== 'WAVE') throw new Error(`${source} 不是 WAV`);
  let format: { channels: number; sampleRate: number; bits: number; pcm: boolean } | undefined;
  for (let offset = 12; offset + 8 <= wav.length; ) {
    const id = wav.subarray(offset, offset + 4).toString('ascii');
    const size = wav.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ') {
      format = { pcm: wav.readUInt16LE(body) === 1, channels: wav.readUInt16LE(body + 2), sampleRate: wav.readUInt32LE(body + 4), bits: wav.readUInt16LE(body + 14) };
    } else if (id === 'data') {
      if (!format || !format.pcm || format.channels !== 1 || format.bits !== 16) throw new Error(`${source} 不是单声道 16 位 PCM`);
      const count = Math.floor(Math.min(size, wav.length - body) / 2);
      const samples = new Int16Array(count);
      for (let i = 0; i < count; i += 1) samples[i] = wav.readInt16LE(body + i * 2);
      return { samples, sampleRate: format.sampleRate };
    }
    offset = body + size + (size % 2);
  }
  throw new Error(`${source} 里没有声音数据`);
}

/** 用 Windows 自带的中文语音把每句合成成一个 WAV，返回样本。 */
function synthesize(texts: string[]): Int16Array[] {
  const dir = mkdtempSync(join(tmpdir(), 'asr-tts-'));
  try {
    writeFileSync(join(dir, 'lines.json'), JSON.stringify(texts));
    // Windows PowerShell 5.1 把不带 BOM 的脚本当 ANSI 读，中文会解析失败（tools/live-selftest.ts 踩过）
    const script = join(dir, 'speak.ps1');
    const bom = String.fromCharCode(0xfeff);
    writeFileSync(script, `${bom}${[
      'param($dir)',
      'Add-Type -AssemblyName System.Speech',
      '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
      "$v = $s.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.Name -eq 'zh-CN' } | Select-Object -First 1",
      "if (-not $v) { Write-Error '没有装中文语音（zh-CN）'; exit 1 }",
      '$s.SelectVoice($v.VoiceInfo.Name)',
      `$format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(${SAMPLE_RATE}, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)`,
      "$lines = Get-Content -Raw -Encoding UTF8 (Join-Path $dir 'lines.json') | ConvertFrom-Json",
      'for ($i = 0; $i -lt $lines.Count; $i++) {',
      '  $s.SetOutputToWaveFile((Join-Path $dir "line-$i.wav"), $format)',
      '  $s.Speak($lines[$i])',
      '}',
      '$s.SetOutputToNull()',
      'Write-Output $v.VoiceInfo.Name',
    ].join('\r\n')}\r\n`);
    const result = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, dir], { encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`合成失败：${result.stderr || result.error?.message || `退出码 ${String(result.status)}`}`);
    console.log(`用的语音：${result.stdout.trim()}`);
    return texts.map((_, i) => {
      const { samples, sampleRate } = decodeWav(readFileSync(join(dir, `line-${i}.wav`)), `第 ${i + 1} 句`);
      if (sampleRate !== SAMPLE_RATE) throw new Error(`合成出来的采样率是 ${sampleRate}，不是 ${SAMPLE_RATE}`);
      return samples;
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [scriptPath, outDir] = process.argv.slice(2);
  if (!scriptPath || !outDir) {
    console.error('用法：npm run asr:tts -- <剧本> <输出目录>');
    process.exit(1);
  }
  if (process.platform !== 'win32') {
    console.error('合成语音用的是 Windows 自带的中文语音，只在 Windows 上跑。');
    process.exit(1);
  }
  const segments = parseScript(readFileSync(scriptPath, 'utf8'), scriptPath);
  const voiced = synthesize(segments.map((s) => s.text));
  const { caller, lawyer } = arrangeTracks(
    segments.map((s, i) => ({ speaker: s.speaker, atMs: s.atMs, samples: voiced[i] ?? new Int16Array(0) })),
    SAMPLE_RATE,
    { gapMs: 500, tailMs: 2000 },
  );
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'caller.wav'), encodeWav(caller, SAMPLE_RATE));
  writeFileSync(join(outDir, 'lawyer.wav'), encodeWav(lawyer, SAMPLE_RATE));
  const name = `${basename(scriptPath).replace(/\.txt$/, '')}（合成语音）`;
  writeFileSync(join(outDir, 'audio.json'), JSON.stringify({ name }));
  const seconds = caller.length / SAMPLE_RATE;
  console.log(`${name}：${segments.length} 句，两路各 ${Math.floor(seconds / 60)} 分 ${Math.round(seconds % 60)} 秒，写进 ${outDir}`);
}
