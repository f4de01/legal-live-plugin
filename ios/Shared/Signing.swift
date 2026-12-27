import Foundation

/// 签名时放进包里的描述文件（embedded.mobileprovision）里读出来的东西。AltStore 用免费 Apple ID 签名，7 天过期（ADR-0004）；
/// 它还会改 App Group 的名字（加上账号的后缀），所以 App Group 也从这里读，不照工程里写的。
/// 扩展里 Bundle.main 是扩展自己的包，读的是扩展自己的描述文件。
struct Signing {
    let expiresAt: Date?
    let appGroups: [String]

    static let current = Signing.read(from: .main)

    static func read(from bundle: Bundle) -> Signing {
        guard let url = bundle.url(forResource: "embedded", withExtension: "mobileprovision"),
              let data = try? Data(contentsOf: url),
              let plist = plistInside(data)
        else { return Signing(expiresAt: nil, appGroups: []) }
        let entitlements = plist["Entitlements"] as? [String: Any]
        return Signing(
            expiresAt: plist["ExpirationDate"] as? Date,
            appGroups: entitlements?["com.apple.security.application-groups"] as? [String] ?? []
        )
    }

    /// 给日志看的一句。
    var summary: String {
        guard let expiresAt else { return "读不到签名到期时间" }
        return "签名到期：\(Signing.format(expiresAt))"
    }

    /// 剩 2 天以内（或已过期）：该续签了。读不到到期时间的不算。
    func needsRenewal(now: Date = Date()) -> Bool {
        guard let expiresAt else { return false }
        return expiresAt.timeIntervalSince(now) <= 2 * 86_400
    }

    /// 首页上的一句：还剩几天。剩 2 天以内要续签，和副屏「安装」标签的提醒同一个门槛（src/ipad/install.ts）。
    func daysLeftText(now: Date = Date()) -> String {
        guard let expiresAt else { return "读不到签名到期时间（不是用 AltStore 装的？）" }
        let left = expiresAt.timeIntervalSince(now)
        let when = Signing.format(expiresAt)
        let renew = "请工程师用 AltStore 续签"
        if left <= 0 { return "签名已过期（\(when)），\(renew)" }
        let days = Int(left / 86_400)
        let head = days >= 1 ? "签名还剩 \(days) 天" : "签名不到 1 天就到期"
        return needsRenewal(now: now) ? "\(head)（\(when) 到期），\(renew)" : "\(head)（\(when) 到期）"
    }

    static func format(_ date: Date) -> String { fixedFormat("yyyy-MM-dd HH:mm", date) }

    /// 按本机时区、固定格式写时间：不随设备的 12/24 小时制和日历变。
    static func fixedFormat(_ pattern: String, _ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.dateFormat = pattern
        return formatter.string(from: date)
    }

    /// 描述文件是 CMS 签名包着的一段 XML plist，取出 <?xml 到 </plist> 那段。
    private static func plistInside(_ data: Data) -> [String: Any]? {
        guard let start = data.range(of: Data("<?xml".utf8)),
              let end = data.range(of: Data("</plist>".utf8), in: start.lowerBound..<data.endIndex)
        else { return nil }
        let xml = data.subdata(in: start.lowerBound..<end.upperBound)
        return (try? PropertyListSerialization.propertyList(from: xml, format: nil)) as? [String: Any]
    }
}

enum AppVersion {
    static var text: String {
        let info = Bundle.main.infoDictionary
        let short = info?["CFBundleShortVersionString"] as? String ?? "?"
        let build = info?["CFBundleVersion"] as? String ?? "?"
        return "\(short)（构建 \(build)）"
    }
}
