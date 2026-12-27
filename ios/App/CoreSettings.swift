import Foundation

/// 设置页里填的几项（#81），拼成核心要的配置：形状见 src/core-config.ts 的 CoreConfig，核心起来前自己校验。
/// iOS 版只有按量的大模型接口（DeepSeek），模型可换；不提供订阅后端。
/// 纯计算，不碰钥匙串和界面：ios/Package.swift 收它，构建机上 swift test 测。
struct CoreSettings: Equatable {
    /// 没填模型时用的，和电脑版的 config.example.json 一样。
    static let defaultModel = "deepseek-flash"

    var model: String
    /// DeepSeek 的 API 密钥，存在钥匙串里。
    var deepseekKey: String
    /// DeepSeek 的地址；空的就用官方地址。回放时填本机替身服务器（npm run stand-in）的地址。
    var deepseekURL: String
    /// 法睿开放平台的 API Key，存在钥匙串里。
    var faruiKey: String
    /// 法睿的地址；空的就用官方地址。
    var faruiURL: String

    /// 核心要的配置。密钥没填时照样给空串，由核心报「设置：缺少 …」，写在日志里。
    func coreConfig() -> [String: Any] {
        let model = model.trimmed
        var deepseek = ["apiKey": deepseekKey.trimmed]
        if !deepseekURL.trimmed.isEmpty { deepseek["baseUrl"] = deepseekURL.trimmed }
        var farui = ["apiKey": faruiKey.trimmed]
        if !faruiURL.trimmed.isEmpty { farui["endpoint"] = faruiURL.trimmed }
        return [
            "llm": ["backend": "deepseek", "model": model.isEmpty ? Self.defaultModel : model],
            "lawSearch": ["backend": "farui"],
            "govSearch": ["backend": "deepseek", "domains": ["gov.cn"]] as [String: Any],
            "backends": ["deepseek": deepseek, "farui": farui],
        ]
    }

    /// 还没填的密钥，给首页提示用。
    var missing: [String] {
        [("DeepSeek 密钥", deepseekKey), ("法睿密钥", faruiKey)].filter { $0.1.trimmed.isEmpty }.map(\.0)
    }
}

/// 副屏开来做什么，定下用不用假后端（src/ipad/fake-backend.ts）。
enum ScreenPurpose: Equatable {
    /// 回放剧本：照设置页，可以接真实后端或本机替身服务器（#81）。
    case replay
    /// 录音识别（#85，检查点 3i）：只看识别，不调法睿、不调 DeepSeek，不管设置页怎么选都用假后端。
    /// 设置页留在真实后端时，循环跑的时候每句都会花钱。
    case listen
    /// 直播（#88）：照设置页。
    case live

    func usesFakeBackend(settingsSayFake: Bool) -> Bool {
        switch self {
        case .replay, .live: return settingsSayFake
        case .listen: return true
        }
    }
}

private extension String {
    var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}
