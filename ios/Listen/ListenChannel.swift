import Foundation

/// 说话人，写法跟核心管线的 Speaker 一样。
enum Speaker: String, CaseIterable {
    case caller = "连麦者"
    case lawyer = "律师"
}

/// 转写片段，跟核心管线的 TranscriptSegment 同样的字段（src/pipeline/types.ts）。
struct TranscriptSegment: Equatable {
    let id: String
    let speaker: Speaker
    /// 在这一次连麦里的毫秒数：这一句最后一个字在这一路录音里的时刻。
    let atMs: Int
    let text: String
    /// 核心管线里叫 final：定稿片段为真，临时片段为假。
    let isFinal: Bool

    /// 交给网页里的核心管线（legalLive.core.pipeline.ingest）的样子。
    var json: [String: Any] { ["id": id, "speaker": speaker.rawValue, "atMs": atMs, "text": text, "final": isFinal] }
}

/// 流式模型这会儿认出的结果：sherpa-onnx 的 SherpaOnnxGetOnlineStreamResultAsJson 里用到的几项。
/// start_time 是这一句在这一路里开始的秒数（reset 之后接着算），timestamps 是每个词元相对它的秒数（docs/接口/sherpa-onnx.md）。
struct StreamingResult: Equatable {
    var text: String
    var startTime: Double
    var timestamps: [Double]

    static let empty = StreamingResult(text: "", startTime: 0, timestamps: [])

    /// 最后一个字在这一路里的秒数。
    var lastWordAt: Double { startTime + (timestamps.last ?? 0) }

    /// 认不出的项按空的算：结果只用来上屏，不能因为一项缺了就停下这一路。
    static func parse(json: String) -> StreamingResult {
        guard let data = json.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return .empty }
        let timestamps = (object["timestamps"] as? [Any] ?? []).compactMap { ($0 as? NSNumber)?.doubleValue }
        return StreamingResult(
            text: object["text"] as? String ?? "",
            startTime: (object["start_time"] as? NSNumber)?.doubleValue ?? 0,
            timestamps: timestamps
        )
    }
}

/// 流式模型的一个识别流（真机上是 sherpa-onnx，测试里是替身）。
protocol StreamingDecoder: AnyObject {
    func accept(_ samples: [Float], sampleRate: Int)
    /// 把能解的都解了，返回这一句到目前为止的结果。
    func decodeAvailable() -> StreamingResult
    func isEndpoint() -> Bool
    func reset()
    func inputFinished()
}

/// 定稿模型：对一整句重新识别。completion 要回到调这一路的那个队列上（ListenChannel 不加锁）。
protocol FinalDecoder: AnyObject {
    func decode(_ samples: [Float], sampleRate: Int, completion: @escaping (Result<String, Error>) -> Void)
}

/// 片段编号：在整个识别里往上数，不按路重来（跟电脑版一样，两路、重开一路都不会撞号）。
final class SegmentIds {
    private var count = 0

    func next(_ speaker: Speaker) -> String {
        count += 1
        return "\(speaker.rawValue)-\(count)"
    }
}

/// 一路声音的识别，照电脑版 src/asr/recognizer.ts 的 channel 一句一句翻过来：边说边出临时片段；
/// 流式模型判断一句说完（尾静音够 rules.afterSpeech 秒）后，切出这一句交给定稿模型，定稿片段用同一个编号就地替换临时文字。
/// 同一路里一句的定稿给出之前，下一句的临时片段先压着，只留最新的。
/// 不加锁：accept、finish 和定稿模型的 completion 都在同一个队列上调。
final class ListenChannel {
    private let speaker: Speaker
    private let streaming: StreamingDecoder
    private let finalDecoder: FinalDecoder
    private let rules: ListenRules
    private let ids: SegmentIds
    private let onSegment: (TranscriptSegment) -> Void
    /// 每句定稿之后报一次：nil 是定稿模型正常；否则是出错原因，这一句改用流式模型的字定稿。
    private let onFinalized: (String?) -> Void

    private var sampleRate = 16000
    /// 还没切走的音频，第一个样本在这一路的第 kept 个样本处。
    private var audio: [Float] = []
    private var kept = 0
    private var received = 0
    /// 这一句上过屏的最后一版流式结果（有字的）。断句时只要它不为空就定稿。
    private var heard: (text: String, result: StreamingResult)?
    private var queued = 0
    private var heldTemp: TranscriptSegment?
    private var whenDone: (() -> Void)?
    private var segmentId: String

    init(speaker: Speaker, streaming: StreamingDecoder, finalDecoder: FinalDecoder, rules: ListenRules, ids: SegmentIds,
         onSegment: @escaping (TranscriptSegment) -> Void, onFinalized: @escaping (String?) -> Void) {
        self.speaker = speaker
        self.streaming = streaming
        self.finalDecoder = finalDecoder
        self.rules = rules
        self.ids = ids
        self.onSegment = onSegment
        self.onFinalized = onFinalized
        segmentId = ids.next(speaker)
    }

    /// 喂进这一路的一段音频。从第一次喂进开始算这一路的第 0 毫秒。
    func accept(_ samples: [Float], sampleRate rate: Int) {
        sampleRate = rate
        received += samples.count
        audio.append(contentsOf: samples)
        streaming.accept(samples, sampleRate: rate)
        decodeAvailable()
        guard streaming.isEndpoint() else { return }
        if let heard {
            finalize(heard)
        } else {
            // 一直没认出字（静音、杂音）：音频不留着
            audio = []
            kept = received
        }
        streaming.reset()
        heard = nil
    }

    /// 这一路的声音结束：还没说完的那一句也定稿，所有定稿给出后调 done。
    func finish(_ done: @escaping () -> Void) {
        // 补一段静音，让最后几个字从流式模型里出来
        streaming.accept([Float](repeating: 0, count: Int((Double(sampleRate) * rules.tail * 2).rounded())), sampleRate: sampleRate)
        streaming.inputFinished()
        decodeAvailable()
        if let heard { finalize(heard) }
        heard = nil
        if queued == 0 { done() } else { whenDone = done }
    }

    private func decodeAvailable() {
        let result = streaming.decodeAvailable()
        let text = tidy(result.text)
        guard !text.isEmpty, text != heard?.text else { return }
        heard = (text, result)
        let segment = TranscriptSegment(id: segmentId, speaker: speaker, atMs: Int((result.lastWordAt * 1000).rounded()), text: text, isFinal: false)
        if queued > 0 { heldTemp = segment } else { onSegment(segment) }
    }

    /// 这一句说完了：切出它的音频交给定稿模型，定稿给出前不给下一句的临时片段。
    private func finalize(_ sentence: (text: String, result: StreamingResult)) {
        let rate = Double(sampleRate)
        let from = max(kept, Int(((sentence.result.startTime - rules.leadIn) * rate).rounded()))
        let to = min(received, Int(((sentence.result.lastWordAt + rules.tail) * rate).rounded()))
        let lower = min(audio.count, from - kept)
        let upper = min(audio.count, max(from, to) - kept)
        let samples = Array(audio[lower..<max(lower, upper)])
        audio = Array(audio[min(audio.count, max(0, to - kept))...])
        kept = max(kept, to)
        let atMs = Int((sentence.result.lastWordAt * 1000).rounded())
        let id = segmentId
        segmentId = ids.next(speaker)
        queued += 1
        heldTemp = nil
        finalDecoder.decode(samples, sampleRate: sampleRate) { [self] result in
            var text = sentence.text
            var problem: String?
            switch result {
            case .success(let decoded):
                let tidied = tidy(decoded)
                if !tidied.isEmpty { text = tidied }
            case .failure(let error):
                problem = "定稿模型出错，这段转写用的是流式识别的字：\(error)"
            }
            queued -= 1
            let held = queued == 0 ? heldTemp : nil
            if held != nil { heldTemp = nil }
            onSegment(TranscriptSegment(id: id, speaker: speaker, atMs: atMs, text: text, isFinal: true))
            onFinalized(problem)
            if let held { onSegment(held) }
            if queued == 0, let done = whenDone {
                whenDone = nil
                done()
            }
        }
    }
}

/// 去掉汉字和标点旁边的空格（定稿模型会在标点后加空格），英文单词之间的空格留着。跟电脑版的 tidy 一样。
func tidy(_ text: String) -> String {
    let collapsed = text.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    let chars = Array(collapsed)
    var out = ""
    for (index, char) in chars.enumerated() {
        if char == " " {
            let before = index > 0 ? chars[index - 1] : nil
            let after = index + 1 < chars.count ? chars[index + 1] : nil
            let isWord = { (c: Character?) in c.map { $0.isASCII && ($0.isLetter || $0.isNumber) } ?? false }
            if !(isWord(before) && isWord(after)) { continue }
        }
        out.append(char)
    }
    return out
}
