import XCTest
@testable import ListenCore

/// 录音识别报告（#85）：逐字写成 test/fixtures/ipad-listen-report.txt。电脑上 test/asr-score.test.ts 拿同一份样例
/// 确认整份报告能直接交给识别打分工具，两边对的是同一份文字。
final class ListenReportTests: XCTestCase {
    func testReportMatchesSharedSample() throws {
        let header = ListenReportHeader(
            audioName: "劳动-口头辞退（合成语音）", audioSeconds: 322, loop: false, passes: 1, wallSeconds: 325,
            startedAt: "2026-12-08 10:00:00", device: "iPad13,16", system: "iPadOS 16.6.1", app: "0.1.0（构建 42）", cores: 6,
            streamingModel: "sherpa-onnx-streaming-zipformer-zh-int8-2025-06-30",
            offlineModel: "sherpa-onnx-x-asr-zipformer-transducer-zh-en-punct-int8-2026-06-03", hotwordsScore: 1.5,
            afterSpeech: 0.8
        )
        var m = ListenMeasurements()
        m.lags = [
            .init(at: 1, speaker: .lawyer, isFinal: false, lagMs: 300),
            .init(at: 2, speaker: .lawyer, isFinal: true, lagMs: 1200),
            .init(at: 4, speaker: .caller, isFinal: false, lagMs: 400),
            .init(at: 4.5, speaker: .caller, isFinal: false, lagMs: 600),
            .init(at: 6, speaker: .caller, isFinal: true, lagMs: 1500),
            .init(at: 320, speaker: .caller, isFinal: true, lagMs: 1700),
        ]
        m.cpu = [(1, 1.2), (2, 0.8), (301, 2.0)]
        m.thermal(.nominal, at: 0)
        m.thermal(.nominal, at: 100)
        m.thermal(.fair, at: 310)
        m.finals = [
            TranscriptSegment(id: "连麦者-2", speaker: .caller, atMs: 5500, text: "喂？喂，律师，能听到吗？", isFinal: true),
            TranscriptSegment(id: "律师-1", speaker: .lawyer, atMs: 1800, text: "好，下一位连麦的朋友，你好，能听到吗？", isFinal: true),
        ]

        let sample = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("test/fixtures/ipad-listen-report.txt")
        let expected = try String(contentsOf: sample, encoding: .utf8).replacingOccurrences(of: "\r\n", with: "\n")
        XCTAssertEqual(ListenReport.text(header, m), expected)
    }

    func testProblemsListedOnce() {
        var m = ListenMeasurements()
        m.problem("安装包里没有语音识别模型")
        m.problem("安装包里没有语音识别模型")
        XCTAssertEqual(m.problems, ["安装包里没有语音识别模型"])
    }

    func testLatencyStatsLikeDesktop() throws {
        // 十个数：九成取排好序后的第 9 个（下标 floor(0.9 × 10) = 9），跟 npm run listen 一样
        let stats = try XCTUnwrap(LatencyStats([10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map { $0 * 100 }))
        XCTAssertEqual(stats.count, 10)
        XCTAssertEqual(stats.meanMs, 550)
        XCTAssertEqual(stats.p90Ms, 1000)
        XCTAssertEqual(stats.maxMs, 1000)
        XCTAssertNil(LatencyStats([]))
    }

    func testScriptTimeLikeFormatScript() {
        XCTAssertEqual(ListenReport.scriptTime(65_999), "01:05")
        XCTAssertEqual(ListenReport.scriptTime(3_725_000), "1:02:05")
    }
}

final class WaveFileTests: XCTestCase {
    /// 单声道 16 位 PCM 的 WAV，中间夹一个别的块（System.Speech 写的有时带 LIST 块）。
    func wav(channels: UInt16 = 1, bits: UInt16 = 16, samples: [Int16]) -> Data {
        var data = Data()
        func u16(_ v: UInt16) { data.append(contentsOf: [UInt8(v & 0xff), UInt8(v >> 8)]) }
        func u32(_ v: UInt32) { u16(UInt16(v & 0xffff)); u16(UInt16(v >> 16)) }
        data.append(contentsOf: Array("RIFF".utf8)); u32(0); data.append(contentsOf: Array("WAVE".utf8))
        data.append(contentsOf: Array("fmt ".utf8)); u32(16); u16(1); u16(channels); u32(16000); u32(32000); u16(2); u16(bits)
        data.append(contentsOf: Array("LIST".utf8)); u32(3); data.append(contentsOf: [1, 2, 3, 0])
        data.append(contentsOf: Array("data".utf8)); u32(UInt32(samples.count * 2))
        for s in samples { u16(UInt16(bitPattern: s)) }
        return data
    }

    func testMono16() throws {
        let wave = try WaveFile.parse(wav(samples: [0, 16384, -32768]), source: "caller.wav")
        XCTAssertEqual(wave.sampleRate, 16000)
        XCTAssertEqual(wave.samples, [0, 0.5, -1])
    }

    func testStereoSaysWhy() {
        XCTAssertThrowsError(try WaveFile.parse(wav(channels: 2, samples: [0, 0]), source: "caller.wav")) { error in
            XCTAssertEqual(error as? WaveError, .unsupported("caller.wav"))
        }
    }

    func testManifestFromBuildTool() throws {
        let json = #"""
        {"streaming":{"name":"s","encoder":"streaming/encoder.onnx","decoder":"streaming/decoder.onnx","joiner":"streaming/joiner.onnx",
          "tokens":"streaming/tokens.txt","hotwords":"streaming/hotwords.txt","skippedHotwords":["诉讼时效"]},
         "offline":{"name":"o","encoder":"offline/encoder.onnx","decoder":"offline/decoder.onnx","joiner":"offline/joiner.onnx",
          "tokens":"offline/tokens.txt","hotwords":"offline/hotwords.txt","skippedHotwords":[]},
         "hotwordsScore":1.5,
         "endpoint":{"afterSpeech":0.8,"silenceOnly":2.4,"maxUtterance":20,"leadIn":0.5,"tail":0.4},
         "decoder":{"sampleRate":16000,"featureDim":80,"numThreads":2,"decodingMethod":"modified_beam_search","maxActivePaths":4},
         "audio":[{"name":"劳动-口头辞退（合成语音）","caller":"audio/1/caller.wav","lawyer":"audio/1/lawyer.wav"}]}
        """#
        let manifest = try AsrManifest.parse(Data(json.utf8))
        XCTAssertEqual(manifest.endpoint.afterSpeech, 0.8)
        XCTAssertEqual(manifest.decoder, DecoderRules(sampleRate: 16000, featureDim: 80, numThreads: 2, decodingMethod: "modified_beam_search", maxActivePaths: 4))
        XCTAssertEqual(manifest.streaming.skippedHotwords, ["诉讼时效"])
        XCTAssertEqual(manifest.audio.first?.lawyer, "audio/1/lawyer.wav")
    }
}
