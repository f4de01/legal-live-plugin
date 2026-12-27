import SwiftUI

/// 首页「直播」一节（#88）：开播时用的副屏。
struct LiveSection: View {
    let backend: String

    var body: some View {
        Section {
            NavigationLink("直播副屏") { LiveScreenView() }
            Text(backend).foregroundStyle(.secondary)
        } header: {
            Text("直播间开播")
        } footer: {
            Text("用数据线把 iPad 接到开播的电脑，在电脑上打开采集工具（live-capture.exe），再点「直播副屏」，先后不限。声音只走数据线，在这台 iPad 上识别，不上传。用真实后端时，对话里的法律问题会真的去检索、花钱；用哪个后端在「设置」里选。")
        }
    }
}

/// 直播副屏：顶上一行是采集工具接没接上，下面是副屏网页。离开这一页就停。
struct LiveScreenView: View {
    @StateObject private var session = LiveSession()

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(session.status).font(.footnote).lineLimit(2)
                Spacer()
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            ScreenWebView(launch: [:], purpose: .live, bridge: session.bridge, what: "直播")
                .ignoresSafeArea(edges: .bottom)
        }
        .navigationTitle("直播副屏")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { session.start() }
        .onDisappear { session.stop() }
    }
}
