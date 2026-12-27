import Foundation

/// 采集指示（#88）：采集工具接没接上、两路各自的状态、律师一路多久没出字，合成副屏上的一个指示。
/// 两路怎么合、「没出字」怎么算跟电脑版 src/capture/capture.ts 一样，多了连接这一层。
/// 不看钟：时刻（秒，单调递增）都由调用的人给，过一会儿、有事发生时各问一次 indicator(at:)。
struct CaptureMonitor {
    /// 律师一路正常、却这么久没有定稿片段时报提醒，多半是默认麦克风选错了（#46）。
    static let lawyerQuietSeconds = 120.0
    /// 顶替了先前的采集工具以后，提醒挂这么久。
    static let replacedNoticeSeconds = 15.0

    private enum Link {
        case never, up, down(String)
    }

    private var link = Link.never
    private var channels: [Speaker: CaptureIndicator] = [:]
    private var microphone = ""
    /// 从什么时候起在等律师一路的定稿片段；律师一路不正常、没接上时为 nil。
    private var waitingForLawyerSince: Double?
    private var replacedAt: Double?

    /// 采集工具接上了。上一次连接里的状态都不算，等它重新报。
    mutating func connected(replacing: Bool, at now: Double) {
        link = .up
        channels = [:]
        waitingForLawyerSince = nil
        replacedAt = replacing ? now : nil
    }

    /// 断开了；why 是额外的原因，没有时为空。
    mutating func disconnected(why: String) {
        link = .down(why)
        waitingForLawyerSince = nil
        replacedAt = nil
    }

    mutating func status(_ speaker: Speaker, _ indicator: CaptureIndicator, device: String, at now: Double) {
        channels[speaker] = indicator
        guard speaker == .lawyer else { return }
        if indicator.level == .ok {
            microphone = device
            if waitingForLawyerSince == nil { waitingForLawyerSince = now }
        } else {
            waitingForLawyerSince = nil
        }
    }

    /// 这一路出了一句定稿片段。
    mutating func heard(_ speaker: Speaker, at now: Double) {
        if speaker == .lawyer, waitingForLawyerSince != nil { waitingForLawyerSince = now }
    }

    func indicator(at now: Double) -> CaptureIndicator {
        switch link {
        case .never:
            return CaptureIndicator(level: .error, reason: "没找到采集工具：用数据线把 iPad 接到开播的电脑，在电脑上打开采集工具（live-capture.exe）")
        case .down(let why):
            let because = why.isEmpty ? "" : "（\(why)）"
            return CaptureIndicator(level: .error, reason: "采集工具断开了\(because)：看数据线插好没有、电脑上的采集工具还开着没有，接上后自己恢复")
        case .up:
            break
        }
        var problems: [CaptureIndicator] = []
        for speaker in Speaker.allCases {
            guard let state = state(speaker, at: now) else {
                problems.append(CaptureIndicator(level: .error, reason: "\(speaker.rawValue)一路正在启动"))
                continue
            }
            if state.level != .ok { problems.append(CaptureIndicator(level: state.level, reason: "\(speaker.rawValue)一路：\(state.reason)")) }
        }
        if let replacedAt, now - replacedAt < Self.replacedNoticeSeconds {
            problems.append(CaptureIndicator(level: .warning, reason: "另一个采集工具接上了，顶替了先前那个"))
        }
        guard !problems.isEmpty else { return .ok }
        return CaptureIndicator(
            level: problems.contains { $0.level == .error } ? .error : .warning,
            reason: problems.map(\.reason).joined(separator: "；")
        )
    }

    private func state(_ speaker: Speaker, at now: Double) -> CaptureIndicator? {
        guard let reported = channels[speaker] else { return nil }
        guard speaker == .lawyer, reported.level == .ok, let since = waitingForLawyerSince, now - since >= Self.lawyerQuietSeconds else { return reported }
        return CaptureIndicator(
            level: .warning,
            reason: "连续 2 分钟没出字，在采「\(microphone.isEmpty ? "默认麦克风" : microphone)」：选错了就在电脑声音设置的输入里换一支，没在说话可不管"
        )
    }
}
