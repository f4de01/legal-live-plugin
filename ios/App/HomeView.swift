import ReplayKit
import SwiftUI

/// 首页：签名还剩几天、挑一段文字剧本回放、启动采集工具（验它能起来）、看日志。
struct HomeView: View {
    private let scripts = Script.bundled()

    var body: some View {
        NavigationStack {
            List {
                Section("安装") {
                    Text(Signing.current.daysLeftText())
                    Text("版本 \(AppVersion.text)").foregroundStyle(.secondary)
                }
                Section {
                    ForEach(scripts) { script in
                        NavigationLink(script.name) { ScreenView(script: script) }
                    }
                } header: {
                    Text("回放文字剧本")
                } footer: {
                    Text("这一版接的是假后端：转写照常上屏，检索指示报「大模型后端出错」。")
                }
                Section {
                    BroadcastPicker().frame(height: 44)
                } header: {
                    Text("采集工具")
                } footer: {
                    Text("点上面的按钮、再点「开始直播」：采集工具记一条启动日志后自己停下，这一版还不采声音。")
                }
                Section {
                    NavigationLink("日志") { LogView() }
                }
            }
            .navigationTitle("法律直播")
        }
    }
}

/// 安装包里的一段文字剧本：npm run build:ipad 把 scenarios/ 合进核心包的 scenarios.json（包里的文件名只能用 ASCII）。
struct Script: Identifiable, Decodable {
    let name: String
    let text: String
    var id: String { name }

    static func bundled() -> [Script] {
        guard let url = Bundle.main.url(forResource: "scenarios", withExtension: "json", subdirectory: "ipad") else {
            AppLog.error("安装包里没有 ipad/scenarios.json")
            return []
        }
        do {
            return try JSONDecoder().decode([Script].self, from: Data(contentsOf: url))
        } catch {
            AppLog.error("剧本读不了：\(error.localizedDescription)")
            return []
        }
    }
}

/// 系统的屏幕广播按钮，只列本 App 的扩展。
struct BroadcastPicker: UIViewRepresentable {
    func makeUIView(context: Context) -> RPSystemBroadcastPickerView {
        let picker = RPSystemBroadcastPickerView(frame: CGRect(x: 0, y: 0, width: 44, height: 44))
        picker.showsMicrophoneButton = false
        // AltStore 签名时会改包名，扩展的包名从装好的扩展里读，不照工程里写的
        if let plugins = Bundle.main.builtInPlugInsURL,
           let appex = try? FileManager.default.contentsOfDirectory(at: plugins, includingPropertiesForKeys: nil).first(where: { $0.pathExtension == "appex" }) {
            picker.preferredExtension = Bundle(url: appex)?.bundleIdentifier
        }
        return picker
    }

    func updateUIView(_ uiView: RPSystemBroadcastPickerView, context: Context) {}
}
