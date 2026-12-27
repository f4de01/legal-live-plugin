import XCTest
@testable import ListenCore

/// 采集工具送来的帧（#88）：拿电脑那边测试用的同一份样例帧（test/fixtures/capture-frames.json）对。
final class CaptureFramesTests: XCTestCase {
    private struct Sample: Decodable {
        struct Expected: Decodable {
            let speaker: String
            let samples: [Float]?
            let level: String?
            let reason: String?
            let device: String?
        }

        let base64: String
        let expected: [Expected]
    }

    private func sample() throws -> (Data, [CaptureFrame]) {
        let root = (0..<4).reduce(URL(fileURLWithPath: #filePath)) { url, _ in url.deletingLastPathComponent() }
        let sample = try JSONDecoder().decode(Sample.self, from: Data(contentsOf: root.appendingPathComponent("test/fixtures/capture-frames.json")))
        let expected = try sample.expected.map { item -> CaptureFrame in
            let speaker = try XCTUnwrap(Speaker(rawValue: item.speaker))
            if let samples = item.samples { return .audio(speaker, samples) }
            let level = try XCTUnwrap(item.level.flatMap(CaptureIndicator.Level.init(rawValue:)))
            return .status(speaker, CaptureIndicator(level: level, reason: item.reason ?? ""), device: item.device ?? "")
        }
        return (try XCTUnwrap(Data(base64Encoded: sample.base64)), expected)
    }

    func testSampleFramesHoweverTheyAreSplit() throws {
        let (bytes, expected) = try sample()
        for size in [1, 7, bytes.count] {
            var reader = CaptureFrameReader()
            var frames: [CaptureFrame] = []
            for at in stride(from: 0, to: bytes.count, by: size) {
                frames += try reader.read(bytes.subdata(in: at..<min(bytes.count, at + size)))
            }
            XCTAssertEqual(frames, expected, "每次 \(size) 字节")
        }
    }

    func testAbsurdLengthIsBroken() {
        var reader = CaptureFrameReader()
        XCTAssertThrowsError(try reader.read(Data([1, 0xFF, 0xFF, 0xFF, 0x7F])))
    }
}
