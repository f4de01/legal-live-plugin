import Foundation

/// 检查点 2i 的电平报告（#83）：采集工具（扩展）逐秒写两路声音的峰值和均方根，主 App 查看、导出。纯文字，不含音频。
/// 报告和日志放在同一处：App Group 能用时在共用目录的 Reports/ 下，主 App 看得到；用不了时扩展写进自己的目录，主 App 看不到（页上写明）。
enum LevelReport {
    /// 正常收尾的报告最后一段以这一行开头。没有它，说明扩展没来得及收尾就被系统结束了。
    static let endMarker = "== 结束 =="

    static var directory: URL {
        let url = AppLog.place.directory.deletingLastPathComponent().appendingPathComponent("Reports", isDirectory: true)
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    /// 新的一份报告：文件名带开始时刻。
    static func newFile(_ start: Date) -> URL {
        directory.appendingPathComponent("电平报告-\(Signing.fixedFormat("yyyyMMdd-HHmmss", start)).txt")
    }

    /// 所有报告，新的在前。
    static func all() -> [URL] {
        let files = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
        return files.filter { $0.pathExtension == "txt" }.sorted { $0.lastPathComponent > $1.lastPathComponent }
    }

    static func isFinished(_ text: String) -> Bool { text.contains(endMarker) }

    /// 最后一次写入的时刻：没收尾的报告，扩展就是在这之后没了。
    static func lastWrite(_ url: URL) -> Date? {
        (try? url.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate
    }

    /// 没收尾的报告末尾补的一段。`stillRunning`：广播还在进行（主 App 看屏幕是否正被采集），这一份可能还在写。
    static func unfinishedNote(lastWrite: Date?, stillRunning: Bool) -> String {
        let when = lastWrite.map { Signing.fixedFormat("yyyy-MM-dd HH:mm:ss", $0) } ?? "不知道"
        if stillRunning {
            return "（报告还没有结束行：屏幕广播还在进行，这一份可能还在写。最后一次写入 \(when)。）"
        }
        return "\n\(endMarker)\n原因：采集工具（屏幕广播扩展）没有正常收尾，最后一次写入在 \(when)，之后被系统结束（多半是内存超限）或崩溃。这一段是事后补上的，不是采集工具当时写的。"
    }

    /// 采集工具启动时调：上一次没收尾的报告（扩展被杀了），在文件末尾补上结束段。
    static func closeUnfinished() {
        for url in all() {
            guard let text = try? String(contentsOf: url, encoding: .utf8), !isFinished(text) else { continue }
            let note = unfinishedNote(lastWrite: lastWrite(url), stillRunning: false)
            guard let writer = ReportWriter(appendingTo: url) else { continue }
            writer.write(note)
            writer.close()
            AppLog.info("上次的电平报告 \(url.lastPathComponent) 没有收尾，补上了结束段")
        }
    }
}

/// 往一份报告里追加一行。扩展随时可能被系统结束，所以每行立刻写进文件，不攒着；多个线程都可能写，加锁。
final class ReportWriter {
    let url: URL
    private let handle: FileHandle
    private let lock = NSLock()
    private var closed = false

    init?(url: URL) {
        guard FileManager.default.createFile(atPath: url.path, contents: nil),
              let handle = try? FileHandle(forWritingTo: url)
        else { return nil }
        self.url = url
        self.handle = handle
    }

    /// 已有的文件，接着往后写（补结束行用）。
    init?(appendingTo url: URL) {
        guard let handle = try? FileHandle(forWritingTo: url) else { return nil }
        _ = try? handle.seekToEnd()
        self.url = url
        self.handle = handle
    }

    func write(_ line: String) {
        guard let data = (line + "\n").data(using: .utf8) else { return }
        lock.lock()
        defer { lock.unlock() }
        guard !closed else { return }
        try? handle.write(contentsOf: data)
    }

    func close() {
        lock.lock()
        defer { lock.unlock() }
        guard !closed else { return }
        closed = true
        try? handle.close()
    }
}
