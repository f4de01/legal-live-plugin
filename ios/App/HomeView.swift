import ReplayKit
import SwiftUI

/// 首页：签名还剩几天、直播副屏（#88）、挑一段文字剧本回放、两路录音识别（检查点 3i）、开始采集（检查点 2i 量电平）、看电平报告和日志。
struct HomeView: View {
    private let scripts = Script.bundled()
    @State private var starter = BroadcastStarter()
    @State private var settings = SettingsStore.load()

    var body: some View {
        NavigationStack {
            List {
                Section("安装") {
                    Text(Signing.current.daysLeftText())
                    Text("版本 \(AppVersion.text)").foregroundStyle(.secondary)
                }
                LiveSection(backend: settings.summary)
                Section {
                    NavigationLink("设置") { SettingsView() }
                    Text(settings.summary).foregroundStyle(.secondary)
                }
                Section {
                    ForEach(scripts) { script in
                        NavigationLink(script.name) { ScreenView(script: script) }
                    }
                } header: {
                    Text("回放文字剧本")
                } footer: {
                    Text("用哪个后端在「设置」里选。假后端：转写照常上屏，检索指示报「大模型后端出错」。文字记录在「文件」App →「我的 iPad」→「法律直播」→ records 里，一场一个文件夹。")
                }
                ListenSection()
                Section {
                    Button("开始采集", action: starter.start)
                        .background(BroadcastPicker(starter: starter).frame(width: 1, height: 1).opacity(0.01))
                    NavigationLink("电平报告") { ReportListView() }
                } header: {
                    Text("采集工具（检查点 2i）")
                } footer: {
                    Text("点「开始采集」，在系统确认框里确认麦克风开着、点「开始直播」：采集工具把整机播放的声音（连麦者）和麦克风（律师）分开量电平，写进「电平报告」，不存声音。停止：点状态栏的红色计时，或再点一次「开始采集」。")
                }
                Section {
                    NavigationLink("日志") { LogView() }
                }
            }
            .navigationTitle("法律直播")
            // 从设置页回来时重读，首页那一行跟着变
            .onAppear { settings = SettingsStore.load() }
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

/// 「开始采集」：系统不给 App 直接开屏幕广播，只能经系统的广播按钮弹确认框。
/// 这里把那个按钮藏在「开始采集」后面，点「开始采集」就替人点它。
@MainActor
final class BroadcastStarter {
    weak var picker: RPSystemBroadcastPickerView?

    func start() {
        guard let picker else {
            AppLog.error("开始采集：系统的广播按钮还没放好")
            return
        }
        for case let button as UIButton in picker.subviews {
            button.sendActions(for: .allTouchEvents)
        }
    }
}

/// 系统的屏幕广播按钮，只列本 App 的扩展。
struct BroadcastPicker: UIViewRepresentable {
    let starter: BroadcastStarter

    func makeUIView(context: Context) -> RPSystemBroadcastPickerView {
        let picker = RPSystemBroadcastPickerView(frame: CGRect(x: 0, y: 0, width: 44, height: 44))
        // 律师一路就是屏幕广播的麦克风：确认框里要能看到、打开麦克风开关
        picker.showsMicrophoneButton = true
        // AltStore 签名时会改包名，扩展的包名从装好的扩展里读，不照工程里写的
        if let plugins = Bundle.main.builtInPlugInsURL,
           let appex = try? FileManager.default.contentsOfDirectory(at: plugins, includingPropertiesForKeys: nil).first(where: { $0.pathExtension == "appex" }) {
            picker.preferredExtension = Bundle(url: appex)?.bundleIdentifier
        }
        starter.picker = picker
        return picker
    }

    func updateUIView(_ uiView: RPSystemBroadcastPickerView, context: Context) {
        starter.picker = uiView
    }
}
