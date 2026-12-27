import SwiftUI

/// 直播副屏（#88）：整页都给副屏网页，采集和识别的状态由网页顶部的状态指示写。离开这一页就停。
/// 识别模型加载要几秒，这期间网页还收不到指示，在标题下面写一行。
struct LiveScreenView: View {
    @StateObject private var session = LiveSession()

    var body: some View {
        ScreenWebView(launch: [:], purpose: .live, bridge: session.bridge, what: "直播")
            .ignoresSafeArea(edges: .bottom)
            .navigationTitle("直播副屏")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    VStack(spacing: 0) {
                        Text("直播副屏").font(.headline)
                        if session.loading { Text(session.status).font(.caption).foregroundStyle(.secondary) }
                    }
                }
            }
            .onAppear { session.start() }
            .onDisappear { session.stop() }
    }
}
