import Foundation
import UIKit

/// iPad 上的录音识别（#85，检查点 3i 用）：两路 WAV 按真实速度喂进 sherpa-onnx，转写片段交给副屏网页里的核心管线，
/// 跟电脑版 npm run listen 一样；同时量两路的临时片段滞后、定稿延迟、本 App 进程的处理器占用和发热，跑完写一份报告。
/// 「循环跑 30 分钟」时录音一遍接一遍（中间留 2 秒静音），喂满 30 分钟为止，用来看发热会不会降速。
///
/// 线程：加载模型、两路识别、计时、量处理器都在 queue 上，下面没标的状态只在 queue 上碰；定稿模型在自己的队列上跑，
/// 结果送回 queue（SherpaModels）。交给网页、改页面上的字都回到主线程（toMain），按先后送，临时片段不会跑到定稿后面。
final class ListenSession: ObservableObject, @unchecked Sendable {
    /// 「循环跑」喂多久（秒）。
    static let loopSeconds = 30.0 * 60
    /// 循环时两遍之间留的静音（秒），让最后一句断句定稿。
    static let gapSeconds = 2.0
    private static let chunkSeconds = 0.1

    let pair: AsrManifest.AudioPair
    let loop: Bool
    /// 副屏网页的外壳；只在主线程上用。
    let bridge: ShellBridge

    /// 页面顶上的一行：在做什么、喂到哪了。只在主线程上改。
    @Published private(set) var status = "准备中…"
    @Published private(set) var running = false
    @Published private(set) var report: URL?

    private let queue = DispatchQueue(label: "app.legallive.listen", qos: .userInitiated)
    private var started = false
    private var webReady = false
    private var loaded: (models: SherpaModels, caller: Wave, lawyer: Wave)?
    private var failed: String?
    private var measurements = ListenMeasurements()
    private var channels: [(wave: Wave, channel: ListenChannel)] = []
    private var feedStart = 0.0
    private var stopRequested = false
    private var lastCpu = 0.0
    private var lastCpuAt = 0.0
    private var passes = 0
    private var timer: DispatchSourceTimer?
    /// 报告抬头里的设备和系统，开始时在主线程上读好。
    private var device = (machine: "", system: "", app: "")

    /// 要送到主线程的事，按先后排着（加锁：queue 上放，主线程上取）。
    private let outbox = NSLock()
    private var outgoing: [@MainActor (ShellBridge, ListenSession) -> Void] = []

    @MainActor
    init(pair: AsrManifest.AudioPair, loop: Bool) {
        self.pair = pair
        self.loop = loop
        bridge = ShellBridge()
    }

    @MainActor
    func start() {
        guard !running, report == nil else { return }
        running = true
        UIApplication.shared.isIdleTimerDisabled = true
        let info = (Self.machine(), "\(UIDevice.current.systemName) \(UIDevice.current.systemVersion)", AppVersion.text)
        AppLog.info("录音识别：\(pair.name)，循环跑 30 分钟：\(loop ? "是" : "否")")
        bridge.onReady = { [weak self] in self?.webIsReady() }
        status = "加载语音识别模型…"
        load(device: info)
    }

    /// 点「停止」或离开这一页：不再喂，已经在说的那一句照样定稿，然后出报告。
    func stop() {
        queue.async { self.stopRequested = true }
    }

    private func load(device info: (String, String, String)) {
        queue.async { [self] in
            guard !started else { return }
            started = true
            device = info
            do {
                let models = try SherpaModels()
                let read = { (relative: String) throws -> Wave in
                    let url = models.directory.appendingPathComponent(relative)
                    guard let data = try? Data(contentsOf: url) else { throw AsrProblem(description: "安装包里缺录音：ipad-asr/\(relative)") }
                    return try WaveFile.parse(data, source: relative)
                }
                loaded = (models, try read(pair.caller), try read(pair.lawyer))
                beginIfReady()
            } catch {
                let reason = "\(error)"
                failed = reason
                AppLog.error("录音识别没开始：\(reason)")
                measurements.problem(reason)
                // 网页起来了就报；还没起来的，起来时（webIsReady）再报
                if webReady { toMain { bridge, _ in bridge.recognition(reason) } }
                report(passes: 0, wallSeconds: 0, audioSeconds: 0, models: nil)
            }
        }
    }

    private func webIsReady() {
        queue.async { [self] in
            webReady = true
            if let failed { toMain { bridge, _ in bridge.recognition(failed) } } else { beginIfReady() }
        }
    }

    private func beginIfReady() {
        guard webReady, let loaded, channels.isEmpty, !stopRequested || feedStart == 0 else { return }
        toMain { bridge, session in
            bridge.recognition(nil)
            session.status = "开始喂录音"
        }
        let ids = SegmentIds()
        channels = [(Speaker.caller, loaded.caller), (Speaker.lawyer, loaded.lawyer)].map { speaker, wave in
            let channel = ListenChannel(
                speaker: speaker, streaming: loaded.models.stream(), finalDecoder: loaded.models.finalDecoder(replyOn: queue),
                rules: loaded.models.manifest.endpoint, ids: ids,
                onSegment: { [unowned self] segment in self.segment(segment) },
                onFinalized: { [unowned self] problem in self.finalized(problem) }
            )
            return (wave, channel)
        }
        feedStart = ProcessInfo.processInfo.systemUptime
        lastCpu = Self.cpuSeconds()
        lastCpuAt = feedStart
        measurements.thermal(ProcessInfo.processInfo.thermalState.rawValue, at: 0)
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + 1, repeating: 1)
        timer.setEventHandler { [unowned self] in self.sample() }
        timer.resume()
        self.timer = timer
        feed(chunk: 0, loaded: loaded)
    }

    private func audioSeconds(_ loaded: (models: SherpaModels, caller: Wave, lawyer: Wave)) -> Double {
        max(loaded.caller.seconds, loaded.lawyer.seconds)
    }

    /// 一遍录音在时间轴上占多久（秒）：循环时连同两遍之间的静音。
    private var passSeconds: Double {
        guard let loaded else { return .infinity }
        return loop ? audioSeconds(loaded) + Self.gapSeconds : audioSeconds(loaded)
    }

    /// 喂第 chunk 段（每段 0.1 秒），按真实速度：第 k 段在开始后 (k+1) × 0.1 秒喂进去，跟电脑版一样。
    private func feed(chunk: Int, loaded: (models: SherpaModels, caller: Wave, lawyer: Wave)) {
        let total = loop ? Self.loopSeconds : audioSeconds(loaded)
        let t = Double(chunk) * Self.chunkSeconds
        if t >= total || stopRequested {
            end(audioSeconds: audioSeconds(loaded), models: loaded.models)
            return
        }
        let pass = Int(t / passSeconds)
        passes = max(passes, pass + 1)
        let within = t - Double(pass) * passSeconds
        for (wave, channel) in channels {
            let from = Int((within * Double(wave.sampleRate)).rounded())
            let count = Int((Self.chunkSeconds * Double(wave.sampleRate)).rounded())
            // 这一路说完了（比另一路短，或循环时两遍之间）：喂静音，两路的时间轴跟真实时间对齐
            let upper = min(wave.samples.count, from + count)
            var samples = from < upper ? Array(wave.samples[from..<upper]) : []
            if samples.count < count { samples += [Float](repeating: 0, count: count - samples.count) }
            channel.accept(samples, sampleRate: wave.sampleRate)
        }
        let due = feedStart + Double(chunk + 1) * Self.chunkSeconds
        let delay = max(0, due - ProcessInfo.processInfo.systemUptime)
        queue.asyncAfter(deadline: .now() + delay) { [self] in feed(chunk: chunk + 1, loaded: loaded) }
    }

    /// 喂完了：两路都定稿完再出报告。
    private func end(audioSeconds: Double, models: SherpaModels) {
        let group = DispatchGroup()
        for (_, channel) in channels {
            group.enter()
            channel.finish { group.leave() }
        }
        group.notify(queue: queue) { [self] in
            timer?.cancel()
            timer = nil
            sample()
            let wall = ProcessInfo.processInfo.systemUptime - feedStart
            channels = []
            report(passes: passes, wallSeconds: wall, audioSeconds: audioSeconds, models: models)
        }
    }

    /// 一个转写片段：记下延迟，交给网页里的核心管线。
    private func segment(_ segment: TranscriptSegment) {
        let now = ProcessInfo.processInfo.systemUptime - feedStart
        measurements.lags.append(.init(at: now, speaker: segment.speaker, isFinal: segment.isFinal, lagMs: now * 1000 - Double(segment.atMs)))
        // 报告里只写第一遍的定稿，拿去跟剧本打分
        if segment.isFinal, Double(segment.atMs) < passSeconds * 1000 { measurements.finals.append(segment) }
        let json = segment.json
        toMain { bridge, _ in bridge.ingest(json) }
    }

    private func finalized(_ problem: String?) {
        if let problem {
            measurements.problem(problem)
            AppLog.error("录音识别：\(problem)")
        }
        toMain { bridge, _ in bridge.recognition(problem) }
    }

    /// 每秒一次：本 App 进程这一秒用了几个核、发热状态；页面顶上的那一行也跟着改。
    private func sample() {
        let now = ProcessInfo.processInfo.systemUptime
        let cpu = Self.cpuSeconds()
        let elapsed = now - feedStart
        if now > lastCpuAt { measurements.cpu.append((elapsed, (cpu - lastCpu) / (now - lastCpuAt))) }
        lastCpu = cpu
        lastCpuAt = now
        let thermal = ProcessInfo.processInfo.thermalState.rawValue
        measurements.thermal(thermal, at: elapsed)
        let finals = measurements.lags.filter(\.isFinal).count
        let line = "已喂 \(Self.clock(elapsed))，第 \(passes) 遍；定稿 \(finals) 句；发热\(ListenReport.thermalName(thermal))"
        toMain { _, session in
            if session.running { session.status = line }
        }
    }

    private func report(passes: Int, wallSeconds: Double, audioSeconds: Double, models: SherpaModels?) {
        let header = ListenReportHeader(
            audioName: pair.name, audioSeconds: audioSeconds, loop: loop, passes: passes, wallSeconds: wallSeconds,
            startedAt: Self.stamp(Date().addingTimeInterval(-wallSeconds)), device: device.machine, system: device.system,
            app: device.app, cores: ProcessInfo.processInfo.activeProcessorCount,
            streamingModel: models?.manifest.streaming.name ?? "没加载", offlineModel: models?.manifest.offline.name ?? "没加载",
            hotwordsScore: models?.manifest.hotwordsScore ?? 0
        )
        let text = ListenReport.text(header, measurements)
        let failed = self.failed
        let saved: Result<URL, Error> = Result { try ListenReports.save(text) }
        toMain { _, session in
            session.running = false
            UIApplication.shared.isIdleTimerDisabled = false
            switch saved {
            case .success(let url):
                session.report = url
                session.status = failed.map { "识别出错：\($0)" } ?? "跑完了，报告 \(url.deletingPathExtension().lastPathComponent)"
                AppLog.info("录音识别报告：\(url.lastPathComponent)")
            case .failure(let error):
                session.status = "报告没写进去：\(error.localizedDescription)"
                AppLog.error("录音识别报告没写进去：\(error.localizedDescription)")
            }
        }
    }

    /// 放进 outbox，到主线程上按先后做。
    private func toMain(_ work: @escaping @MainActor (ShellBridge, ListenSession) -> Void) {
        outbox.withLock { outgoing.append(work) }
        Task { @MainActor [self] in
            let due = outbox.withLock {
                let due = outgoing
                outgoing = []
                return due
            }
            for work in due { work(bridge, self) }
        }
    }

    /// 本进程到目前为止用了多少处理器时间（秒，用户态加内核态，所有线程）。
    private static func cpuSeconds() -> Double {
        var usage = rusage()
        getrusage(RUSAGE_SELF, &usage)
        let seconds = { (t: timeval) in Double(t.tv_sec) + Double(t.tv_usec) / 1_000_000 }
        return seconds(usage.ru_utime) + seconds(usage.ru_stime)
    }

    /// 设备型号，如 iPad13,16（iPad Air 5）。
    private static func machine() -> String {
        var info = utsname()
        uname(&info)
        return withUnsafeBytes(of: &info.machine) { String(decoding: $0.prefix(while: { $0 != 0 }), as: UTF8.self) }
    }

    private static func clock(_ seconds: Double) -> String {
        let total = Int(seconds)
        return String(format: "%02d:%02d", total / 60, total % 60)
    }

    private static func stamp(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd HH:mm:ss"
        return formatter.string(from: date)
    }
}

/// 录音识别报告放在 App 的「文稿」目录下的 listen-reports/，一次一份，文件名是写报告的时刻。
enum ListenReports {
    static var directory: URL? {
        try? FileManager.default.url(for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appendingPathComponent("listen-reports", isDirectory: true)
    }

    static func save(_ text: String) throws -> URL {
        guard let directory else { throw AsrProblem(description: "找不到 App 的文稿目录") }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyyMMdd-HHmmss"
        let url = directory.appendingPathComponent("listen-\(formatter.string(from: Date())).txt")
        try text.write(to: url, atomically: true, encoding: .utf8)
        return url
    }

    /// 新的在前。
    static func all() -> [URL] {
        guard let directory, let files = try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil) else { return [] }
        return files.filter { $0.pathExtension == "txt" }.sorted { $0.lastPathComponent > $1.lastPathComponent }
    }
}
