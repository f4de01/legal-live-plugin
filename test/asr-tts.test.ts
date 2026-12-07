/**
 * 合成语音的两路录音（npm run asr:tts，#85）：剧本逐句合成后排进两路，谁说的放进谁那一路，按剧本的先后、不重叠。
 * 合成本身（Windows 自带的中文语音）不进测试，这里拿手造的「每句合成出来多长」看怎么排、WAV 怎么写。
 */
import { describe, expect, it } from 'vitest';
import { arrangeTracks, decodeWav, encodeWav } from '../tools/asr-tts.ts';

const RATE = 1000; // 1 个样本 = 1 毫秒，好算
const voice = (ms: number, value: number) => new Int16Array(ms).fill(value);

describe('合成语音排成两路', () => {
  it('每句放在剧本里的时刻，放进说话人那一路，另一路这段时间静音', () => {
    const { caller, lawyer } = arrangeTracks(
      [
        { speaker: '律师', atMs: 0, samples: voice(300, 1) },
        { speaker: '连麦者', atMs: 1000, samples: voice(200, 2) },
      ],
      RATE,
      { gapMs: 500, tailMs: 1000 },
    );
    expect(caller.length).toBe(lawyer.length);
    expect(caller.length).toBe(1000 + 200 + 1000);
    expect([lawyer[0], lawyer[299], lawyer[300], caller[0]]).toEqual([1, 1, 0, 0]);
    expect([caller[999], caller[1000], caller[1199], caller[1200], lawyer[1000]]).toEqual([0, 2, 2, 0, 0]);
  });

  it('上一句合成出来比剧本留的长：这一句往后挪到上一句说完再停一会儿，后面的句子跟着挪', () => {
    const { caller, lawyer } = arrangeTracks(
      [
        { speaker: '律师', atMs: 0, samples: voice(1500, 1) },
        { speaker: '连麦者', atMs: 1000, samples: voice(100, 2) },
        { speaker: '律师', atMs: 3000, samples: voice(100, 3) },
      ],
      RATE,
      { gapMs: 500, tailMs: 0 },
    );
    // 连麦者那句从 1500 + 500 开始，挪了 1000；律师第二句也挪 1000，从 4000 开始
    expect([caller[1999], caller[2000]]).toEqual([0, 2]);
    expect([lawyer[3999], lawyer[4000], lawyer.length]).toEqual([0, 3, 4100]);
  });
});

describe('WAV', () => {
  it('写成单声道 16 位 PCM，读回来样本和采样率不变', () => {
    const samples = new Int16Array([0, 1, -1, 32767, -32768]);
    const wav = encodeWav(samples, 16000);
    expect(wav.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(wav.length).toBe(44 + samples.length * 2);
    const back = decodeWav(wav, 'x.wav');
    expect(back.sampleRate).toBe(16000);
    expect([...back.samples]).toEqual([...samples]);
  });

  it('不是单声道 16 位 PCM 时说清楚', () => {
    const wav = encodeWav(new Int16Array(4), 16000);
    wav.writeUInt16LE(2, 22); // 声道数
    expect(() => decodeWav(wav, 'x.wav')).toThrow('x.wav 不是单声道 16 位 PCM');
  });
});
