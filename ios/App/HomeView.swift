import ReplayKit
import SwiftUI

/// 首页：签名还剩几天、挑一段文字剧本回放、启动屏幕广播扩展（验它能起来）、看日志。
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
                    Text("屏幕广播扩展")
                } footer: {
                    Text("点上面的按钮、再点「开始直播」：扩展记一条启动日志后自己停下，这一版还不采声音。")
                }
                Section {
                    NavigationLink("日志") { LogView() }
                }
            }
            .navigationTitle("法律直播")
        }
    }
}

/// 安装包里的一段文字剧本（scenarios/ 原样放进来的）。
struct Script: Identifiable {
    let name: String
    let url: URL
    var id: String { name }

    static func bundled() -> [Script] {
        guard let folder = Bundle.main.url(forResource: "scenarios", withExtension: nil),
              let files = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
        else { return [] }
        return files
            .filter { $0.pathExtension == "txt" }
            .map { Script(name: $0.deletingPathExtension().lastPathComponent, url: $0) }
            .sorted { $0.name < $1.name }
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
