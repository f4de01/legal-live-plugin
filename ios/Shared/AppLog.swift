import Foundation

/// 主 App 和屏幕广播扩展共用的日志：没有 Xcode 调试台，靠它在 iPad 上查看、导出。
/// 一行一条：时间、来自谁、级别、内容；主 App 写 app.log，扩展写 broadcast.log。
/// App Group 能用时两份都在共用目录里，主 App 的日志页都看得到；用不了时各写各的目录，日志页只看得到主 App 的，页上写明。
/// 不写密钥、不写转写原文和请求内容。
enum AppLog {
    enum Source: String {
        case app = "App"
        case broadcast = "扩展"

        var fileName: String { self == .app ? "app.log" : "broadcast.log" }
    }

    struct Place {
        let directory: URL
        /// 是不是主 App 和扩展共用的目录。
        let shared: Bool
        /// 给人看：日志放在哪、为什么。
        let note: String
    }

    /// 由谁在写：主 App 启动时不用改，扩展启动时设成 .broadcast。
    static var source = Source.app
    static let place = locate()
    private static let queue = DispatchQueue(label: "app.legallive.log")

    static func info(_ line: String) { write("信息", line) }
    static func error(_ line: String) { write("出错", line) }

    /// 同步写完再返回：扩展随时可能被系统结束，不能留在队列里。
    private static func write(_ level: String, _ line: String) {
        let text = "\(stamp(Date())) [\(source.rawValue)] \(level) \(line.replacingOccurrences(of: "\n", with: " ⏎ "))\n"
        let url = place.directory.appendingPathComponent(source.fileName)
        queue.sync {
            guard let data = text.data(using: .utf8) else { return }
            if let handle = try? FileHandle(forWritingTo: url) {
                defer { try? handle.close() }
                _ = try? handle.seekToEnd()
                try? handle.write(contentsOf: data)
            } else {
                try? data.write(to: url)
            }
        }
    }

    /// 目录里所有日志合在一起，按时间排。
    static func readAll() -> String {
        let files = (try? FileManager.default.contentsOfDirectory(at: place.directory, includingPropertiesForKeys: nil)) ?? []
        let lines = files
            .filter { $0.pathExtension == "log" }
            .compactMap { try? String(contentsOf: $0, encoding: .utf8) }
            .flatMap { $0.split(separator: "\n").map(String.init) }
        return lines.sorted().joined(separator: "\n")
    }

    /// 导出用：合起来的日志写成一个临时文件。
    static func exportFile() -> URL? {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("法律直播日志-\(fileStamp(Date())).txt")
        let text = "日志：\(place.note)\n版本：\(AppVersion.text)\n\(Signing.current.summary)\n\n\(readAll())\n"
        return (try? text.write(to: url, atomically: true, encoding: .utf8)) == nil ? nil : url
    }

    /// 签名里的 App Group 优先（AltStore 会改名），没有时用 Info.plist 里写的；都用不了就用自己的目录。
    private static func locate() -> Place {
        var groups = Signing.current.appGroups
        if let fromInfo = Bundle.main.object(forInfoDictionaryKey: "LegalLiveAppGroup") as? String, !groups.contains(fromInfo) {
            groups.append(fromInfo)
        }
        for group in groups {
            guard let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) else { continue }
            let directory = container.appendingPathComponent("Logs", isDirectory: true)
            if writable(directory) {
                return Place(directory: directory, shared: true, note: "放在 App Group \(group)，主 App 和扩展共用")
            }
        }
        let own = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask)[0].appendingPathComponent("Logs", isDirectory: true)
        _ = writable(own)
        let why = groups.isEmpty ? "签名里没有 App Group" : "App Group（\(groups.joined(separator: "、"))）用不了"
        return Place(directory: own, shared: false, note: "\(why)，主 App 和扩展各写各的目录，这里只看得到主 App 的")
    }

    private static func writable(_ directory: URL) -> Bool {
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            let probe = directory.appendingPathComponent(".probe")
            try Data().write(to: probe)
            try FileManager.default.removeItem(at: probe)
            return true
        } catch {
            return false
        }
    }

    private static func stamp(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.dateFormat = "yyyy-MM-dd HH:mm:ss.SSS"
        return formatter.string(from: date)
    }

    private static func fileStamp(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.dateFormat = "yyyyMMdd-HHmmss"
        return formatter.string(from: date)
    }
}
