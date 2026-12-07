import Security
import SwiftUI

/// 设置页（#81）：工程师填大模型和法睿的密钥、模型、地址。密钥存进钥匙串，不进安装包、不进日志；
/// 别的几项和「用假后端」存在 UserDefaults。改了以后下次打开副屏起作用。
struct SettingsView: View {
    @State private var saved = SettingsStore.load()
    @State private var draft = SettingsStore.load()
    @State private var notice = ""

    var body: some View {
        Form {
            Section {
                Toggle("用假后端", isOn: $draft.useFakeBackend)
            } footer: {
                Text("打开时不花钱：大模型、法规检索、政府网站搜索都指向连不上的地址，转写照常上屏，检索指示报错。关掉时用下面填的。")
            }
            Section {
                SecureField("DeepSeek 密钥", text: $draft.settings.deepseekKey)
                TextField("模型（默认 \(CoreSettings.defaultModel)）", text: $draft.settings.model)
                TextField("地址（空着用官方地址）", text: $draft.settings.deepseekURL)
                    .keyboardType(.URL)
            } header: {
                Text("大模型和政府网站搜索（DeepSeek，按量计费）")
            }
            Section {
                SecureField("法睿 API Key", text: $draft.settings.faruiKey)
                TextField("地址（空着用官方地址）", text: $draft.settings.faruiURL)
                    .keyboardType(.URL)
            } header: {
                Text("法规检索（法睿）")
            } footer: {
                Text("用开发机上的替身服务器回放（npm run stand-in，不花钱）：两个地址都填它打印的 http://<电脑 IP>:8787，密钥随便填。")
            }
            Section {
                Button("保存", action: save).disabled(draft == saved)
                if !notice.isEmpty { Text(notice).foregroundStyle(.secondary) }
            }
        }
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .navigationTitle("设置")
    }

    private func save() {
        if SettingsStore.save(draft) {
            saved = draft
            notice = "已保存，下次打开副屏起作用"
        } else {
            notice = "密钥没存进钥匙串，详见日志"
        }
    }
}

/// 设置存在哪：密钥在钥匙串，别的在 UserDefaults。
struct StoredSettings: Equatable {
    var settings: CoreSettings
    var useFakeBackend: Bool

    /// 首页上的一行：用的哪个后端、还缺什么。不写密钥本身。
    static let fakeSummary = "后端：假后端（不花钱）"

    var summary: String {
        if useFakeBackend { return Self.fakeSummary }
        let host = URL(string: settings.deepseekURL.trimmingCharacters(in: .whitespaces))?.host ?? "官方地址"
        let missing = settings.missing
        return missing.isEmpty ? "后端：设置里的（DeepSeek \(host)）" : "后端：设置里的，还没填\(missing.joined(separator: "、"))"
    }
}

enum SettingsStore {
    private static let defaults = UserDefaults.standard
    private enum Key {
        static let model = "settings.model"
        static let deepseekURL = "settings.deepseekURL"
        static let faruiURL = "settings.faruiURL"
        /// 存的是「用真实后端」：没设过时是 false，即默认用假后端，装上就回放不花钱
        static let realBackend = "settings.realBackend"
        static let deepseekKey = "deepseek.apiKey"
        static let faruiKey = "farui.apiKey"
    }

    static func load() -> StoredSettings {
        StoredSettings(
            settings: CoreSettings(
                model: defaults.string(forKey: Key.model) ?? "",
                deepseekKey: Keychain.read(Key.deepseekKey),
                deepseekURL: defaults.string(forKey: Key.deepseekURL) ?? "",
                faruiKey: Keychain.read(Key.faruiKey),
                faruiURL: defaults.string(forKey: Key.faruiURL) ?? ""
            ),
            useFakeBackend: !defaults.bool(forKey: Key.realBackend)
        )
    }

    /// 存下来；钥匙串没存进去时返回 false。日志只记哪几项填了，不记值。
    static func save(_ stored: StoredSettings) -> Bool {
        let settings = stored.settings
        defaults.set(settings.model, forKey: Key.model)
        defaults.set(settings.deepseekURL, forKey: Key.deepseekURL)
        defaults.set(settings.faruiURL, forKey: Key.faruiURL)
        defaults.set(!stored.useFakeBackend, forKey: Key.realBackend)
        let ok = Keychain.write(Key.deepseekKey, settings.deepseekKey) && Keychain.write(Key.faruiKey, settings.faruiKey)
        AppLog.info("设置已保存：\(stored.summary)")
        return ok
    }
}

/// 钥匙串里的通用密码项，只在这台设备上、解锁过一次以后读得到，不随备份去别的设备。
enum Keychain {
    private static let service = "LegalLive.keys"

    static func read(_ account: String) -> String {
        var query = base(account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data else { return "" }
        return String(data: data, encoding: .utf8) ?? ""
    }

    /// 空串就删掉这一项。出错时记日志（只记哪一项和状态码），返回 false。
    static func write(_ account: String, _ value: String) -> Bool {
        let deleted = SecItemDelete(base(account) as CFDictionary)
        guard deleted == errSecSuccess || deleted == errSecItemNotFound else {
            AppLog.error("钥匙串删不掉 \(account)：\(deleted)")
            return false
        }
        if value.isEmpty { return true }
        var item = base(account)
        item[kSecValueData as String] = Data(value.utf8)
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let added = SecItemAdd(item as CFDictionary, nil)
        if added != errSecSuccess { AppLog.error("钥匙串存不进 \(account)：\(added)") }
        return added == errSecSuccess
    }

    private static func base(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
    }
}
