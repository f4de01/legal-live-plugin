import CoreMedia
import Foundation
import UIKit

/// 检查点 2i 的电平报告（#83）：屏幕广播的两路声音分开统计，逐秒写一行；每分钟写一行内存、发热、电量；
/// 广播停掉时写结束段。不存音频：每个缓冲量完就扔。
/// 「整机播放的声音」是连麦者一路，「麦克风」是律师一路（规格 #77）。
final class LevelRecorder {
    enum Stream: CaseIterable {
        case app, mic

        var name: String { self == .app ? "连麦者" : "律师" }
        var source: String { self == .app ? "整机播放的声音" : "麦克风" }
    }

    private let writer: ReportWriter
    private let started: Date
    private let queue = DispatchQueue(label: "app.legallive.levels")
    private let lock = NSLock()
    private var pending: [Stream: LevelStats] = [:]
    private var formats: [Stream: String] = [:]
    private var timer: DispatchSourceTimer?
    private var memoryPressure: DispatchSourceMemoryPressure?
    private var thermalObserver: NSObjectProtocol?
    private var seconds = 0
    private var finished = false
    // 结束段的汇总
    private var peakMemory = 0.0
    private var worstThermal = ProcessInfo.ThermalState.nominal
    private var firstBattery: String?
    private var lastBattery: String?

    var url: URL { writer.url }

    init?(setupInfo: [String: NSObject]?) {
        let started = Date()
        guard let writer = ReportWriter(url: LevelReport.newFile(started)) else { return nil }
        self.started = started
        self.writer = writer
        writeHeader(setupInfo)
    }

    func start() {
        DeviceStatus.enableBatteryMonitoring()
        // 汇总用的变量只在自己的队列上碰
        queue.async { self.status("开始") }
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + 1, repeating: 1)
        timer.setEventHandler { [weak self] in self?.tick() }
        timer.resume()
        self.timer = timer

        // 整机内存紧张时系统发的警告，写进报告备查。扩展超过自己的上限（约 50 MB）被杀时不一定先收到它，所以每分钟另记扩展自己的内存
        let pressure = DispatchSource.makeMemoryPressureSource(eventMask: [.warning, .critical], queue: queue)
        pressure.setEventHandler { [weak self] in
            guard let self else { return }
            let level = pressure.data.contains(.critical) ? "严重" : "警告"
            self.event("系统内存紧张（\(level)），扩展占 \(DeviceStatus.memoryText())")
        }
        pressure.resume()
        memoryPressure = pressure

        thermalObserver = NotificationCenter.default.addObserver(
            forName: ProcessInfo.thermalStateDidChangeNotification, object: nil, queue: nil
        ) { [weak self] _ in
            self?.queue.async {
                guard let self else { return }
                let state = ProcessInfo.processInfo.thermalState
                self.noteThermal(state)
                self.event("发热变成「\(DeviceStatus.thermalName(state))」")
            }
        }
    }

    /// ReplayKit 送来一个声音缓冲时调：量完就扔。
    func add(_ sampleBuffer: CMSampleBuffer, from stream: Stream) {
        let (format, stats) = LevelMeter.measure(sampleBuffer)
        lock.lock()
        pending[stream, default: LevelStats()].merge(stats)
        let changed = format != nil && formats[stream] != format
        if changed { formats[stream] = format }
        lock.unlock()
        if changed, let format {
            event("\(stream.name)一路（\(stream.source)）的原始格式：\(format)")
        }
    }

    /// 暂停、继续这类事，写一行带时刻的。
    func event(_ text: String) {
        writer.write("\(Self.clock(Date()))\t事件\t\(text)")
    }

    /// 写结束段：原因、时长、内存最高、发热最高、电量起止。
    func finish(_ reason: String) {
        queue.sync {
            guard !finished else { return }
            finished = true
            timer?.cancel()
            memoryPressure?.cancel()
            if let thermalObserver { NotificationCenter.default.removeObserver(thermalObserver) }
            flushSecond()
            let now = Date()
            writer.write("")
            writer.write(LevelReport.endMarker)
            writer.write("时刻：\(Signing.fixedFormat("yyyy-MM-dd HH:mm:ss", now))")
            writer.write("原因：\(reason)")
            writer.write("时长：\(Self.duration(now.timeIntervalSince(started)))")
            writer.write("内存最高：\(String(format: "%.1f", max(peakMemory, DeviceStatus.memoryMB() ?? 0))) MB（系统给扩展的上限约 50 MB）")
            writer.write("发热最高：\(DeviceStatus.thermalName(worstThermal))")
            // 电量要到主线程读，收尾时不等它：用最后一次「状态」行读到的
            writer.write("电量：开始 \(firstBattery ?? "没读到")，最后一次读到 \(lastBattery ?? "没读到")")
            writer.close()
        }
    }

    // MARK: - 每秒、每分钟

    private func tick() {
        guard !finished else { return }
        flushSecond()
        seconds += 1
        if seconds % 60 == 0 { status("每分钟") }
    }

    /// 这一秒两路的统计写一行。这一路没送来，峰值、均方根写「-」，和送来了但是静音（0）分开。
    private func flushSecond() {
        lock.lock()
        let taken = pending
        pending = [:]
        lock.unlock()
        var columns = [Self.clock(Date())]
        var notes: [String] = []
        for stream in Stream.allCases {
            let stats = taken[stream] ?? LevelStats()
            if stats.buffers == 0 {
                columns += ["-", "-", "0"]
            } else {
                columns += ["\(LevelStats.amplitude16(stats.peak))", "\(LevelStats.amplitude16(stats.rms))", "\(stats.frames)"]
            }
            if stats.unreadable > 0 { notes.append("\(stream.name) \(stats.unreadable) 个缓冲读不了") }
        }
        // 数字列只放数字，读不了的缓冲写在最后的备注列
        if !notes.isEmpty { columns.append(notes.joined(separator: "；")) }
        writer.write(columns.joined(separator: "\t"))
    }

    /// 内存、发热、电量各一列。电量要在主线程读（UIDevice），读完回到自己的队列写。
    private func status(_ label: String) {
        let memory = DeviceStatus.memoryMB()
        if let memory { peakMemory = max(peakMemory, memory) }
        let thermal = ProcessInfo.processInfo.thermalState
        noteThermal(thermal)
        let time = Self.clock(Date())
        Task { @MainActor in
            let battery = DeviceStatus.battery()
            self.queue.async {
                if self.firstBattery == nil { self.firstBattery = battery }
                self.lastBattery = battery
                guard !self.finished else { return }
                let memoryText = memory.map { String(format: "%.1f MB", $0) } ?? "读不到"
                self.writer.write("\(time)\t状态（\(label)）\t内存 \(memoryText)\t发热 \(DeviceStatus.thermalName(thermal))\t电量 \(battery)")
            }
        }
    }

    private func noteThermal(_ state: ProcessInfo.ThermalState) {
        if state.rawValue > worstThermal.rawValue { worstThermal = state }
    }

    private func writeHeader(_ setupInfo: [String: NSObject]?) {
        let lines = [
            "法律直播 · 检查点 2i 电平报告（屏幕广播分两路）",
            "开始：\(Signing.fixedFormat("yyyy-MM-dd HH:mm:ss", started))（本机时间）",
            "版本：\(AppVersion.text)；设备：\(DeviceStatus.model)；系统：\(ProcessInfo.processInfo.operatingSystemVersionString)",
            "启动参数：\(setupInfo.map { "\($0)" } ?? "无")",
            "两路：连麦者 = 整机播放的声音（audioApp），律师 = 麦克风（audioMic）。画面帧一律扔掉，不存音频。",
            "峰值、均方根折成 16 位采样的幅度（0–32767）；Windows 采集工具算有声的门槛是 100（约 -50 dBFS）。",
            "某一路某一秒没送来声音时，峰值、均方根写「-」、帧数写 0；送来了但是静音时写 0。",
            "帧数是这一秒收到的每声道采样数，接近采样率说明这一路按真实时间送来。",
            "每分钟一行「状态」：扩展的内存、发热、电量。原始格式、暂停继续、内存告急、发热变化写成「事件」行。",
            "",
            "时刻\t连麦者峰值\t连麦者均方根\t连麦者帧数\t律师峰值\t律师均方根\t律师帧数\t备注",
        ]
        lines.forEach(writer.write)
    }

    private static func clock(_ date: Date) -> String { Signing.fixedFormat("HH:mm:ss", date) }

    private static func duration(_ interval: TimeInterval) -> String {
        let total = Int(interval)
        return String(format: "%d 分 %02d 秒", total / 60, total % 60)
    }
}

/// 扩展自己的内存、本机的发热和电量。
enum DeviceStatus {
    /// 扩展占的内存（phys_footprint，系统按它判断扩展有没有超上限）。
    static func memoryMB() -> Double? {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
        let result = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
            }
        }
        guard result == KERN_SUCCESS else { return nil }
        return Double(info.phys_footprint) / 1_048_576
    }

    static func memoryText() -> String {
        memoryMB().map { String(format: "%.1f MB", $0) } ?? "内存读不到"
    }

    static func thermalName(_ state: ProcessInfo.ThermalState) -> String {
        switch state {
        case .nominal: return "正常"
        case .fair: return "偏热"
        case .serious: return "严重"
        case .critical: return "危急"
        @unknown default: return "未知（\(state.rawValue)）"
        }
    }

    /// 机型代号，例如 iPhone14,5（iPhone 13）。
    static var model: String {
        var system = utsname()
        uname(&system)
        return withUnsafeBytes(of: &system.machine) { raw in
            String(decoding: raw.prefix { $0 != 0 }, as: UTF8.self)
        }
    }

    static func enableBatteryMonitoring() {
        Task { @MainActor in UIDevice.current.isBatteryMonitoringEnabled = true }
    }

    /// 电量和充电状态。读不到（扩展里不给、或模拟器）时写明。
    @MainActor static func battery() -> String {
        let device = UIDevice.current
        device.isBatteryMonitoringEnabled = true
        let level = device.batteryLevel
        let state: String
        switch device.batteryState {
        case .charging: state = "充电中"
        case .full: state = "已充满"
        case .unplugged: state = "放电中"
        default: state = "状态不明"
        }
        guard level >= 0 else { return "读不到（\(state)）" }
        return "\(Int((level * 100).rounded()))%（\(state)）"
    }
}
