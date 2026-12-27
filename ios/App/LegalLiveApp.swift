import SwiftUI

@main
struct LegalLiveApp: App {
    @Environment(\.scenePhase) private var scenePhase

    init() {
        AppLog.info("App 启动：版本 \(AppVersion.text)；\(Signing.current.summary)；日志\(AppLog.place.note)")
    }

    var body: some Scene {
        WindowGroup {
            #if targetEnvironment(simulator)
            SimulatorPage(name: UserDefaults.standard.string(forKey: "page") ?? "")
            #else
            HomeView()
            #endif
        }
        .onChange(of: scenePhase) { phase in
            // 在前台时不自动锁屏，副屏不会在直播中黑掉（#81）。退到后台系统本来就不管这一项，回来时再设一次
            UIApplication.shared.isIdleTimerDisabled = phase == .active
        }
    }
}

#if targetEnvironment(simulator)
/// 只在模拟器里有：流水线截图时用启动参数 `-page <名字>` 直接打开某一页（.github/workflows/ios.yml「模拟器截图」）。真机的安装包里没有这段。
private struct SimulatorPage: View {
    let name: String

    var body: some View {
        switch name {
        case "settings": NavigationStack { SettingsView() }
        case "tools": NavigationStack { ToolsView() }
        case "live": NavigationStack { LiveScreenView() }
        case "practice":
            if let script = Script.bundled().first(where: { $0.name == "劳动-口头辞退" }) {
                NavigationStack { ScreenView(script: script) }
            }
        default: HomeView()
        }
    }
}
#endif
