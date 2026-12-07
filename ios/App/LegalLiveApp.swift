import SwiftUI

@main
struct LegalLiveApp: App {
    init() {
        AppLog.info("App 启动：版本 \(AppVersion.text)；\(Signing.current.summary)；日志\(AppLog.place.note)")
    }

    var body: some Scene {
        WindowGroup {
            HomeView()
        }
    }
}
