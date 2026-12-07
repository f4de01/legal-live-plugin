import SwiftUI

@main
struct LegalLiveApp: App {
    @Environment(\.scenePhase) private var scenePhase

    init() {
        AppLog.info("App 启动：版本 \(AppVersion.text)；\(Signing.current.summary)；日志\(AppLog.place.note)")
    }

    var body: some Scene {
        WindowGroup {
            HomeView()
        }
        .onChange(of: scenePhase) { phase in
            // 在前台时不自动锁屏，副屏不会在直播中黑掉（#81）。退到后台系统本来就不管这一项，回来时再设一次
            UIApplication.shared.isIdleTimerDisabled = phase == .active
        }
    }
}
