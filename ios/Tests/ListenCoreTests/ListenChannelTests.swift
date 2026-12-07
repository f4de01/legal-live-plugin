import XCTest
@testable import ListenCore

/// 一路声音的识别（#85）：模型换成替身，测试写「流式模型这会儿认出了什么、是不是一句说完了」，
/// 定稿模型等测试放行才给结果。只看这一路交出的片段，跟电脑版 test/asr-recognizer.test.ts 同样的规矩。
final class ListenChannelTests: XCTestCase {
    final class FakeStreaming: StreamingDecoder {
        var text = ""
        var endpoint = false
        var lastWordAt = 1.0
        func accept(_ samples: [Float], sampleRate: Int) {}
        func decodeAvailable() -> StreamingResult { StreamingResult(text: text, startTime: 0, timestamps: [lastWordAt]) }
        func isEndpoint() -> Bool { endpoint }
        func reset() { text = ""; endpoint = false }
        func inputFinished() {}
    }

    final class FakeFinal: FinalDecoder {
        var pending: [(Result<String, Error>) -> Void] = []
        var answer: Result<String, Error> = .success("定稿")
        func decode(_ samples: [Float], sampleRate: Int, completion: @escaping (Result<String, Error>) -> Void) { pending.append(completion) }
        /// 放行最早的一句。
        func release() { pending.removeFirst()(answer) }
    }

    struct Broken: Error, CustomStringConvertible { var description: String { "模型文件坏了" } }

    let rules = ListenRules(afterSpeech: 0.8, silenceOnly: 2.4, maxUtterance: 20, leadIn: 0.5, tail: 0.4)
    let streaming = FakeStreaming()
    let finalModel = FakeFinal()
    var segments: [TranscriptSegment] = []
    var problems: [String?] = []
    lazy var channel = ListenChannel(speaker: .caller, streaming: streaming, finalDecoder: finalModel, rules: rules, ids: SegmentIds(),
                                     onSegment: { [unowned self] in self.segments.append($0) },
                                     onFinalized: { [unowned self] in self.problems.append($0) })

    let chunk = [Float](repeating: 0, count: 1600)

    /// 说一句：先认出字（出临时片段），再断句（交给定稿模型）。
    func say(_ text: String) {
        streaming.text = text
        channel.accept(chunk, sampleRate: 16000)
        streaming.endpoint = true
        channel.accept(chunk, sampleRate: 16000)
    }

    func testTempThenFinalWithSameId() {
        say("我被公司 辞退了")
        finalModel.release()
        XCTAssertEqual(segments.map(\.isFinal), [false, true])
        XCTAssertEqual(segments[0].id, segments[1].id)
        XCTAssertEqual(segments[0].text, "我被公司辞退了")
        XCTAssertEqual(segments[1].text, "定稿")
        XCTAssertEqual(segments[1].atMs, 1000)
        XCTAssertEqual(problems, [nil])
    }

    func testNextTempHeldUntilPreviousFinal() {
        say("第一句")
        streaming.text = "第二句"
        channel.accept(chunk, sampleRate: 16000)
        XCTAssertEqual(segments.map(\.text), ["第一句"])
        finalModel.release()
        XCTAssertEqual(segments.map(\.text), ["第一句", "定稿", "第二句"])
        XCTAssertNotEqual(segments[0].id, segments[2].id)
    }

    func testFinalModelErrorKeepsStreamingTextAndSaysWhy() {
        finalModel.answer = .failure(Broken())
        say("没签劳动合同")
        finalModel.release()
        XCTAssertEqual(segments.last?.text, "没签劳动合同")
        XCTAssertEqual(segments.last?.isFinal, true)
        XCTAssertEqual(problems, ["定稿模型出错，这段转写用的是流式识别的字：模型文件坏了"])
    }

    func testFinishFinalizesUnfinishedSentenceAndWaits() {
        streaming.text = "工资也没结"
        channel.accept(chunk, sampleRate: 16000)
        var done = false
        channel.finish { done = true }
        XCTAssertFalse(done)
        finalModel.release()
        XCTAssertTrue(done)
        XCTAssertEqual(segments.map(\.isFinal), [false, true])
    }

    func testSilenceOnlyGivesNothing() {
        streaming.endpoint = true
        channel.accept(chunk, sampleRate: 16000)
        var done = false
        channel.finish { done = true }
        XCTAssertTrue(done)
        XCTAssertEqual(segments, [])
    }

    func testTidyLikeDesktop() {
        XCTAssertEqual(tidy(" 他帮邻居修了屋顶， 这属于无因管理。 "), "他帮邻居修了屋顶，这属于无因管理。")
        XCTAssertEqual(tidy("用 iPhone 13 直播"), "用iPhone 13直播")
    }

    func testStreamingResultFromSherpaJson() {
        let json = #"{"text":"竞业限制","tokens":["竞","业"],"timestamps":[0.12,0.48],"start_time":3.2,"is_final":false}"#
        XCTAssertEqual(StreamingResult.parse(json: json), StreamingResult(text: "竞业限制", startTime: 3.2, timestamps: [0.12, 0.48]))
        XCTAssertEqual(StreamingResult.parse(json: json).lastWordAt, 3.68, accuracy: 1e-9)
        XCTAssertEqual(StreamingResult.parse(json: "不是 JSON"), .empty)
    }
}
