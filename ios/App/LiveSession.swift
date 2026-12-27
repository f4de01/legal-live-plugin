import Foundation
import UIKit

/// 开播时的副屏（#88）：开播电脑上的采集工具经数据线送来两路声音（CaptureReceiver），喂进本机语音识别，
/// 转写片段交给副屏网页里的核心管线，跟电脑版 npm run live 一样；采集、识别两个指示由这里报。
///
/// 线程：收声音、识别、算采集指示都在 queue 上，下面没标的状态只在 queue 上碰；定稿模型在自己的队列上跑，结果送回 queue。
/// 交给网页、改页面上的字用 toMain 按先后送到主线程，临时片段不会跑到定稿后面。
final class LiveSession: ObservableObject, @unchecked Sendable {
    /// 副屏网页的外壳；只在主线程上用。
    let bridge: ShellBridge
    /// 页面顶上的一行。只在主线程上改。
    @Published private(set) var status = "加载语音识别模型…"
    /// 识别模型还在加载，采集指示还没报出来。只在主线程上改。
    @Published private(set) var loading = true

    private let queue = DispatchQueue(label: "app.legallive.live", qos: .userInitiated)
    private lazy var receiver = CaptureReceiver(queue: queue) { [unowned self] event in self.handle(event) }
    private var monitor = CaptureMonitor()
    private var channels: [Speaker: ListenChannel] = [:]
    /// 识别器用着的模型：识别流不能比它活得久。
    private var models: SherpaModels?
    private var recognitionProblem: String?
    private var webReady = false
    private var shownCapture: CaptureIndicator?
    private var timer: DispatchSourceTimer?
    private var stopped = false
    /// 断开以后按真实时间补静音补到了哪一刻；接着的时候为 nil。
    private var silentSince: Double?
    /// 这次接上的时刻，和接上后两路各收到多少个样本：每分钟记进日志，识别跟不上时看得出来。
    private var connectedAt = 0.0
    private var received: [Speaker: Int] = [:]
    private var finals = 0
    private var ticks = 0

    /// 只在主线程上碰。
    private var observers: [NSObjectProtocol] = []

    private static let tickSeconds = 0.1
    private static let ticksPerLog = 600

    @MainActor
    init() {
        bridge = ShellBridge()
    }

    @MainActor
    func start() {
        guard observers.isEmpty else { return }
        bridge.onReady = { [weak self] in self?.webIsReady() }
        // 退到后台后系统会挂起 App、收走端口：干脆先断开，回到前台再等，采集工具自己会重连
        observers = [
            NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
                self?.listen(false)
            },
            NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
                self?.listen(true)
            },
        ]
        queue.async { [self] in load() }
    }

    /// 离开这一页：断开采集工具，不再识别。最后一位的文字记录由关副屏时的收尾写出（ScreenWebView）。
    @MainActor
    func stop() {
        observers.forEach(NotificationCenter.default.removeObserver)
        observers = []
        queue.async { [self] in
            stopped = true
            receiver.stop()
            timer?.cancel()
            timer = nil
            channels = [:]
        }
    }

    private func listen(_ on: Bool) {
        queue.async { [self] in
            // 模型还没加载好时不等：load 完了会自己开始
            guard !stopped, models != nil else { return }
            if on { receiver.start() } else { receiver.stop() }
        }
    }

    private func load() {
        do {
            let models = try SherpaModels()
            guard !stopped else { return }
            self.models = models
            let ids = SegmentIds()
            for speaker in Speaker.allCases {
                channels[speaker] = ListenChannel(
                    speaker: speaker, streaming: models.stream(), finalDecoder: models.finalDecoder(replyOn: queue),
                    rules: models.manifest.endpoint, ids: ids,
                    onSegment: { [weak self] in self?.segment($0) },
                    onFinalized: { [weak self] in self?.recognition($0) }
                )
            }
            AppLog.info("直播副屏：识别模型加载好了，等采集工具来连")
            receiver.start()
        } catch {
            recognition("\(error)")
        }
        // 模型加载不了时也要报采集、识别指示
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + Self.tickSeconds, repeating: Self.tickSeconds)
        timer.setEventHandler { [weak self] in self?.tick() }
        timer.resume()
        self.timer = timer
        showCapture()
    }

    /// 网页里的核心起来了；退到后台收尾后新的一场起来时会再来一次。
    private func webIsReady() {
        queue.async { [self] in
            webReady = true
            shownCapture = nil
            sendRecognition()
            showCapture()
        }
    }

    private func handle(_ event: CaptureReceiver.Event) {
        let now = Self.now
        switch event {
        case .connected(let replacing):
            fillSilence(until: now)
            silentSince = nil
            connectedAt = now
            received = [:]
            finals = 0
            ticks = 0
            monitor.connected(replacing: replacing, at: now)
            AppLog.info(replacing ? "采集工具接上了，顶替了先前那个" : "采集工具接上了")
        case .frames(let frames):
            for frame in frames {
                switch frame {
                case .audio(let speaker, let samples):
                    received[speaker, default: 0] += samples.count
                    channels[speaker]?.accept(samples, sampleRate: CaptureFrameReader.sampleRate)
                case .status(let speaker, let indicator, let device):
                    monitor.status(speaker, indicator, device: device, at: now)
                    let state = indicator.level == .ok ? "正常\(device.isEmpty ? "" : "，在采「\(device)」")" : indicator.reason
                    AppLog.info("采集工具：\(speaker.rawValue)一路\(state)")
                }
            }
        case .disconnected(let why):
            silentSince = now
            monitor.disconnected(why: why)
            AppLog.error("采集工具断开了\(why.isEmpty ? "" : "：\(why)")")
        case .listenFailed(let why):
            AppLog.error("等不了采集工具来连，稍后再试：\(why)")
        }
        showCapture()
    }

    private func tick() {
        let now = Self.now
        fillSilence(until: now)
        showCapture()
        ticks += 1
        guard ticks % Self.ticksPerLog == 0, silentSince == nil, connectedAt > 0 else { return }
        let seconds = { (speaker: Speaker) in String(format: "%.0f", Double(self.received[speaker] ?? 0) / Double(CaptureFrameReader.sampleRate)) }
        AppLog.info("接上 \(String(format: "%.0f", now - connectedAt)) 秒：收到连麦者 \(seconds(.caller)) 秒、律师 \(seconds(.lawyer)) 秒，定稿 \(finals) 句")
    }

    /// 断开期间按真实时间往两路补静音：识别的时间接得上，说到一半的那句因为静音而定稿。
    /// 一次最多补 2 秒：在后台挂起很久再回来，也不一下塞一大段。
    private func fillSilence(until now: Double) {
        guard let since = silentSince else { return }
        silentSince = now
        let samples = [Float](repeating: 0, count: Int(min(2, now - since) * Double(CaptureFrameReader.sampleRate)))
        guard !samples.isEmpty else { return }
        for speaker in Speaker.allCases { channels[speaker]?.accept(samples, sampleRate: CaptureFrameReader.sampleRate) }
    }

    private func segment(_ segment: TranscriptSegment) {
        if segment.isFinal {
            finals += 1
            monitor.heard(segment.speaker, at: Self.now)
        }
        let json = segment.json
        toMain { bridge, _ in bridge.ingest(json) }
    }

    private func recognition(_ problem: String?) {
        guard problem != recognitionProblem else { return }
        recognitionProblem = problem
        if let problem { AppLog.error("识别：\(problem)") }
        sendRecognition()
    }

    private func sendRecognition() {
        guard webReady else { return }
        let problem = recognitionProblem
        toMain { bridge, _ in bridge.recognition(problem) }
    }

    /// 采集指示只在变了时报；网页还没起来时先只改页面顶上那一行。
    private func showCapture() {
        let indicator = monitor.indicator(at: Self.now)
        guard indicator != shownCapture else { return }
        shownCapture = indicator
        let line = indicator.level == .ok ? "正在听：两路声音正常" : indicator.reason
        let ready = webReady
        toMain { bridge, session in
            session.status = line
            session.loading = false
            if ready { bridge.capture(indicator) }
        }
    }

    /// 主队列先进先出，按先后送到。
    private func toMain(_ work: @escaping @MainActor (ShellBridge, LiveSession) -> Void) {
        DispatchQueue.main.async { [self] in
            MainActor.assumeIsolated { work(bridge, self) }
        }
    }

    private static var now: Double { ProcessInfo.processInfo.systemUptime }
}
