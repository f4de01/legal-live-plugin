import Foundation

/// 一个状态指示的样子，跟核心管线的 Indicator 一样（src/pipeline/types.ts）：正常、提醒、出错；正常时 reason 是空的。
struct CaptureIndicator: Equatable {
    enum Level: String {
        case ok, warning, error
    }

    var level: Level
    var reason: String

    static let ok = CaptureIndicator(level: .ok, reason: "")

    /// 交给网页（legalLive.capture）的样子。
    var json: [String: Any] { level == .ok ? ["level": "ok"] : ["level": level.rawValue, "reason": reason] }
}

/// 采集工具送来的一帧：一路的一段声音，或一路的状态。
enum CaptureFrame: Equatable {
    case audio(Speaker, [Float])
    /// device 是律师一路在采的麦克风名，没有时为空。
    case status(Speaker, CaptureIndicator, device: String)
}

/// 收到的不是采集工具写的帧，后面的都读不了了。
struct BrokenCaptureFrames: Error, CustomStringConvertible {
    let description: String
}

/// 从字节流里读帧，格式写在 src/capture/capture.ts 开头，规矩跟那边的 createFrameReader 一样：
/// 字节分几次到都行；认不出的类型（含心跳）、认不出的状态跳过。两边都拿 test/fixtures/capture-frames.json 对。
struct CaptureFrameReader {
    static let sampleRate = 16000
    /// iPad 发给采集工具的「被另一个采集工具顶替了」：类型 4，正文空。
    static let replaced = Data([4, 0, 0, 0, 0])
    private static let header = 5
    private static let maxFrame = 1 << 20

    private var pending: [UInt8] = []

    mutating func read(_ data: Data) throws -> [CaptureFrame] {
        pending.append(contentsOf: data)
        var frames: [CaptureFrame] = []
        var at = 0
        defer { pending.removeFirst(at) }
        while pending.count - at >= Self.header {
            let kind = pending[at]
            let length = (0..<4).reduce(0) { $0 | Int(pending[at + 1 + $1]) << (8 * $1) }
            guard length <= Self.maxFrame else {
                throw BrokenCaptureFrames(description: "采集工具送来的格式不对（类型 \(kind)、长度 \(length)），它和 App 的版本可能对不上")
            }
            guard pending.count - at >= Self.header + length else { break }
            let body = pending[(at + Self.header)..<(at + Self.header + length)]
            at += Self.header + length
            switch kind {
            case 1: frames.append(.audio(.caller, Self.samples(body)))
            case 2: frames.append(.audio(.lawyer, Self.samples(body)))
            case 3: if let status = Self.status(body) { frames.append(status) }
            default: break
            }
        }
        return frames
    }

    /// 16 位小端 PCM 换成 [-1, 1)。
    private static func samples(_ body: ArraySlice<UInt8>) -> [Float] {
        (0..<body.count / 2).map { index in
            let at = body.startIndex + index * 2
            return Float(Int16(bitPattern: UInt16(body[at]) | UInt16(body[at + 1]) << 8)) / 32768
        }
    }

    private static func status(_ body: ArraySlice<UInt8>) -> CaptureFrame? {
        guard let value = (try? JSONSerialization.jsonObject(with: Data(body))) as? [String: Any],
              let speaker = ["caller": Speaker.caller, "lawyer": .lawyer][value["channel"] as? String ?? ""]
        else { return nil }
        let level: CaptureIndicator.Level
        if let known = (value["level"] as? String).flatMap(CaptureIndicator.Level.init(rawValue:)) {
            level = known
        } else if let ok = value["ok"] as? Bool {
            level = ok ? .ok : .error
        } else {
            return nil
        }
        let text = { (key: String) in (value[key] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines) }
        let message = text("message")
        let reason = level == .ok ? "" : message.isEmpty ? "出错了，采集工具没写原因" : message
        return .status(speaker, CaptureIndicator(level: level, reason: reason), device: text("device"))
    }
}
