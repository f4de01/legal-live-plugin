import Foundation

/// 一组延迟的统计（毫秒），算法跟电脑版 npm run listen 一样：九成取排好序后第 floor(0.9n) 个。
struct LatencyStats: Equatable {
    let count: Int
    let meanMs: Double
    let p90Ms: Double
    let maxMs: Double

    init?(_ lags: [Double]) {
        guard !lags.isEmpty else { return nil }
        let sorted = lags.sorted()
        count = lags.count
        meanMs = lags.reduce(0, +) / Double(lags.count)
        p90Ms = sorted[min(sorted.count - 1, Int((0.9 * Double(sorted.count)).rounded(.down)))]
        maxMs = sorted[sorted.count - 1]
    }
}

/// 「循环跑」（#85）：录音一遍接一遍喂多久，看发热会不会降速。开关、日志、报告上的说法都从这里来。
enum ListenLoop {
    static let seconds = 30.0 * 60
    /// 如「循环跑 30 分钟」。
    static var label: String { "循环跑 \(Int(seconds / 60)) 分钟" }
}

/// iPad 上一次录音识别量到的东西。时刻都是从开始喂录音算起的秒数。
struct ListenMeasurements {
    struct Lag {
        let at: Double
        let speaker: Speaker
        let isFinal: Bool
        let lagMs: Double
    }

    var lags: [Lag] = []
    /// 每秒一次：这一秒本 App 进程用了几个核（1.0 = 一个核用满）。
    var cpu: [(at: Double, cores: Double)] = []
    /// 发热状态变了才记，第一条是开始时的状态。
    var thermal: [(at: Double, state: ProcessInfo.ThermalState)] = []
    /// 识别指示报过的出错原因，按先后，重复的只留一个。
    var problems: [String] = []
    /// 第一遍录音的定稿片段，写进报告给识别打分工具。
    var finals: [TranscriptSegment] = []

    mutating func thermal(_ state: ProcessInfo.ThermalState, at: Double) {
        if thermal.last?.state != state { thermal.append((at, state)) }
    }

    mutating func problem(_ reason: String) {
        if !problems.contains(reason) { problems.append(reason) }
    }
}

/// 报告抬头的几项：录音、设备、模型、跑了多久。
struct ListenReportHeader {
    let audioName: String
    /// 一遍录音有多长（秒，两路里长的那一路）。
    let audioSeconds: Double
    let loop: Bool
    let passes: Int
    /// 从开始喂录音到最后一句定稿给出（秒）。
    let wallSeconds: Double
    let startedAt: String
    let device: String
    let system: String
    let app: String
    let cores: Int
    let streamingModel: String
    let offlineModel: String
    let hotwordsScore: Double
    /// 认出字后静多久算说完（秒，清单里的 afterSpeech）；模型没加载时没有。定稿延迟里含着这一段。
    let afterSpeech: Double?
}

/// iPad 录音识别报告（#85）：一份纯文字。数字都写在 # 开头的行里，后面是第一遍的定稿片段，按剧本格式一句一行；
/// 识别打分工具读剧本时跳过 # 开头的行，所以整份报告可以直接交给 npm run asr:score。
enum ListenReport {
    /// 分段看发热会不会降速：每段多少秒。
    static let interval = 300.0

    static func text(_ header: ListenReportHeader, _ m: ListenMeasurements) -> String {
        var lines: [String] = []
        lines.append("# iPad 录音识别报告")
        let looped = header.loop ? "是" : "否"
        lines.append("# 录音：\(header.audioName)，一遍 \(duration(header.audioSeconds))；\(ListenLoop.label)：\(looped)（喂了 \(header.passes) 遍，用时 \(duration(header.wallSeconds))）")
        lines.append("# 开始：\(header.startedAt)（本机时间）")
        lines.append("# 设备：\(header.device)，\(header.system)，\(header.cores) 个核；App \(header.app)")
        lines.append("# 模型：流式 \(header.streamingModel)，定稿 \(header.offlineModel)；热词加分 \(number(header.hotwordsScore))")
        lines.append("#")
        lines.append("# 识别延迟（片段给出时刻 − 录音里对应时刻）：")
        for speaker in Speaker.allCases {
            for isFinal in [false, true] {
                let kind = isFinal ? "定稿片段" : "临时片段"
                let lags = m.lags.filter { $0.speaker == speaker && $0.isFinal == isFinal }.map(\.lagMs)
                var line = "#   \(speaker.rawValue) \(kind)：\(stats(lags))"
                if isFinal, !lags.isEmpty, let silence = header.afterSpeech { line += "（含判断说完要等的 \(number(silence)) 秒尾静音）" }
                lines.append(line)
            }
        }
        let busy = m.cpu.map(\.cores)
        let cpuText = busy.isEmpty ? "没量到" : "平均 \(percent(busy.reduce(0, +) / Double(busy.count)))，最高 \(percent(busy.max() ?? 0))"
        lines.append("# 处理器（本 App 进程，100% = 一个核；副屏网页在另外的进程里，不算在内）：\(cpuText)")
        if let first = m.thermal.first {
            let highest = m.thermal.map(\.state).max(by: { $0.rawValue < $1.rawValue }) ?? first.state
            lines.append("# 发热：开始时\(thermalName(first.state))，最高\(thermalName(highest))")
            for change in m.thermal { lines.append("#   \(clock(change.at)) \(thermalName(change.state))") }
        } else {
            lines.append("# 发热：没量到")
        }
        lines.append("# 每 \(Int(interval / 60)) 分钟（看发热会不会降速）：")
        let end = max(header.wallSeconds, m.lags.last?.at ?? 0)
        var from = 0.0
        repeat {
            let to = min(from + interval, end)
            // 最后一段连同终点
            let inside = { (at: Double) in at >= from && (at < to || (to == end && at <= end)) }
            let finals = m.lags.filter { $0.isFinal && inside($0.at) }.map(\.lagMs)
            let cpu = m.cpu.filter { inside($0.at) }.map(\.cores)
            let cpuText = cpu.isEmpty ? "没量到" : percent(cpu.reduce(0, +) / Double(cpu.count))
            let state = m.thermal.last(where: { $0.at <= to })?.state
            lines.append("#   \(clock(from))–\(clock(to)) 定稿 \(stats(finals))；处理器平均 \(cpuText)；结束时\(state.map(thermalName) ?? "没量到")")
            from += interval
        } while from < end
        lines.append(m.problems.isEmpty ? "# 识别指示：一直正常" : "# 识别指示出过错：\(m.problems.joined(separator: "；"))")
        lines.append("#")
        lines.append("# 下面是第一遍录音的定稿片段，按剧本格式一句一行，整份报告可以直接打分：")
        lines.append("#   npm run asr:score -- scenarios/<剧本>.txt <这份报告>")
        for segment in m.finals.sorted(by: { $0.atMs < $1.atMs }) {
            lines.append("\(scriptTime(segment.atMs)) \(segment.speaker.rawValue)：\(segment.text)")
        }
        return lines.joined(separator: "\n") + "\n"
    }

    static func stats(_ lags: [Double]) -> String {
        guard let s = LatencyStats(lags) else { return "没有" }
        return "\(s.count) 个，平均 \(seconds(s.meanMs))，九成 \(seconds(s.p90Ms))，最慢 \(seconds(s.maxMs))"
    }

    static func thermalName(_ state: ProcessInfo.ThermalState) -> String {
        switch state {
        case .nominal: return "正常"
        case .fair: return "偏热"
        case .serious: return "很热"
        case .critical: return "过热"
        @unknown default: return "未知（\(state.rawValue)）"
        }
    }

    /// 剧本格式的时间，跟电脑版 formatScript 一样：不满一小时写「分:秒」，否则「时:分:秒」，按秒取整（舍去）。
    static func scriptTime(_ atMs: Int) -> String {
        let total = atMs / 1000
        let (h, m, s) = (total / 3600, total / 60 % 60, total % 60)
        return h > 0 ? "\(h):\(pad(m)):\(pad(s))" : "\(pad(m)):\(pad(s))"
    }

    private static func clock(_ seconds: Double) -> String {
        let total = Int(seconds.rounded(.down))
        return "\(pad(total / 60)):\(pad(total % 60))"
    }

    private static func duration(_ seconds: Double) -> String {
        let total = Int(seconds.rounded())
        return total >= 60 ? "\(total / 60) 分 \(total % 60) 秒" : "\(total) 秒"
    }

    private static func seconds(_ ms: Double) -> String { String(format: "%.2f 秒", ms / 1000) }
    private static func percent(_ cores: Double) -> String { "\(Int((cores * 100).rounded()))%" }
    private static func number(_ value: Double) -> String { value == value.rounded() ? String(Int(value)) : String(value) }
    private static func pad(_ n: Int) -> String { n < 10 ? "0\(n)" : "\(n)" }
}
