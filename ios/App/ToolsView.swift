import ReplayKit
import SwiftUI

/// 工程师工具，从设置页进：两路录音识别（检查点 3i）、开始采集（检查点 2i 量电平）、电平报告、日志、版本。律师平时用不到。
struct ToolsView: View {
    @State private var starter = BroadcastStarter()

    var body: some View {
        List {
            Section {
                NavigationLink("日志") { LogView() }
                LabeledContent("版本", value: AppVersion.text)
            } footer: {
                Text("文字记录在「文件」App →「我的 iPad」→「法律直播」→ records 里，一场一个文件夹。")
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
        }
        .navigationTitle("工程师工具")
        .navigationBarTitleDisplayMode(.inline)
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
