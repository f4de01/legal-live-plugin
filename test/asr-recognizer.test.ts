import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Speaker, TranscriptSegment } from '../src/pipeline/types.ts';

/**
 * sherpa-onnx-node 的替身：每路一个流，测试往流里写「流式模型这会儿认出了什么、是不是一句说完了」，
 * 定稿模型原样回一句固定的字。只看识别器交出的片段，不管它怎么切音频。
 */
const fake = vi.hoisted(() => {
  class FakeStream {
    text = '';
    endpoint = false;
    acceptWaveform() {}
    inputFinished() {}
  }
  const streams: FakeStream[] = [];
  class OnlineRecognizer {
    createStream() {
      const stream = new FakeStream();
      streams.push(stream);
      return stream;
    }
    isReady() {
      return false;
    }
    decode() {}
    isEndpoint(stream: FakeStream) {
      return stream.endpoint;
    }
    reset(stream: FakeStream) {
      stream.text = '';
      stream.endpoint = false;
    }
    getResult(stream: FakeStream) {
      return { text: stream.text, timestamps: [0.1], start_time: 0 };
    }
  }
  class OfflineRecognizer {
    createStream() {
      return { acceptWaveform() {} };
    }
    decodeAsync() {
      return Promise.resolve({ text: '定稿' });
    }
  }
  return { streams, OnlineRecognizer, OfflineRecognizer };
});

vi.mock('sherpa-onnx-node', () => ({
  default: { OnlineRecognizer: fake.OnlineRecognizer, OfflineRecognizer: fake.OfflineRecognizer, readWave() {} },
}));

const { createRecognizer } = await import('../src/asr/recognizer.ts');

const root = mkdtempSync(join(tmpdir(), 'recognizer-test-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function modelDir() {
  const dir = mkdtempSync(join(root, 'model-'));
  for (const name of ['encoder.onnx', 'decoder.onnx', 'joiner.onnx']) writeFileSync(join(dir, name), '');
  writeFileSync(join(dir, 'tokens.txt'), '');
  return dir;
}

function makeRecognizer() {
  const hotwords = join(root, 'hotwords.txt');
  writeFileSync(hotwords, '');
  return createRecognizer({ streamingModel: modelDir(), offlineModel: modelDir(), hotwords, hotwordsScore: 1 });
}

/** 开一路，返回这一路交出的片段和「说一句」：先出临时片段，再断句定稿。 */
function open(recognizer: ReturnType<typeof makeRecognizer>, speaker: Speaker) {
  const segments: TranscriptSegment[] = [];
  const channel = recognizer.channel(speaker, { onSegment: (s) => segments.push(s), onFinalized() {} });
  const stream = fake.streams.at(-1)!;
  const samples = new Float32Array(1600);
  return {
    segments,
    /** 说一句并等它定稿：上一句定稿前，下一句的临时片段会先压着。 */
    async say(text: string) {
      stream.text = text;
      channel.accept(samples, 16000);
      stream.endpoint = true;
      channel.accept(samples, 16000);
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    finish: () => channel.finish(),
  };
}

const ids = (segments: TranscriptSegment[]) => [...new Set(segments.map((s) => s.id))];

/** 每个编号底下的片段是不是正好一条临时片段、接着一条定稿。 */
const pairedById = (segments: TranscriptSegment[]) =>
  ids(segments).map((id) => segments.filter((s) => s.id === id).map((s) => s.final));

describe('识别器的片段编号', () => {
  beforeEach(() => {
    fake.streams.length = 0;
  });

  it('同一路里每一句的临时片段和定稿编号相同，不同句编号不同（回归保护）', async () => {
    const line = open(makeRecognizer(), '连麦者');
    await line.say('我被公司辞退了');
    await line.say('没有签劳动合同');
    await line.finish();
    expect(pairedById(line.segments)).toEqual([
      [false, true],
      [false, true],
    ]);
  });

  it('同一个说话人先后开两路，两路的片段编号不重复', async () => {
    const recognizer = makeRecognizer();
    const first = open(recognizer, '连麦者');
    await first.say('我被公司辞退了');
    await first.say('没有签劳动合同');
    await first.finish();
    const second = open(recognizer, '连麦者');
    await second.say('工资也没结');
    await second.finish();
    const firstIds = ids(first.segments);
    expect(firstIds).toHaveLength(2);
    expect(pairedById(second.segments)).toEqual([[false, true]]);
    expect(ids(second.segments).filter((id) => firstIds.includes(id))).toEqual([]);
  });

  it('同一个说话人同时开着两路，两路的片段编号不重复', async () => {
    const recognizer = makeRecognizer();
    const first = open(recognizer, '连麦者');
    const second = open(recognizer, '连麦者');
    await first.say('我被公司辞退了');
    await second.say('工资也没结');
    await Promise.all([first.finish(), second.finish()]);
    const firstIds = ids(first.segments);
    expect(ids(second.segments).filter((id) => firstIds.includes(id))).toEqual([]);
  });

  // 改动前编号就带说话人，两个说话人本来不撞；工单验收要求写下来防以后改坏
  it('不同说话人同时开着的两路，片段编号不重复（回归保护）', async () => {
    const recognizer = makeRecognizer();
    const caller = open(recognizer, '连麦者');
    const lawyer = open(recognizer, '律师');
    await caller.say('我被公司辞退了');
    await lawyer.say('您在哪个城市');
    await caller.say('没有签劳动合同');
    await Promise.all([caller.finish(), lawyer.finish()]);
    const callerIds = ids(caller.segments);
    expect(ids(lawyer.segments).filter((id) => callerIds.includes(id))).toEqual([]);
  });

  it('编号里看得出说话人（回归保护）', async () => {
    const recognizer = makeRecognizer();
    const lawyer = open(recognizer, '律师');
    await lawyer.say('您在哪个城市');
    await lawyer.finish();
    expect(lawyer.segments[0]?.id).toContain('律师');
  });
});
