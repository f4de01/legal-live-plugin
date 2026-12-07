import SwiftUI

/// 首页「录音识别」一节（#85，检查点 3i）：选一对随安装包带的两路录音，可选循环跑（ListenLoop），进副屏跑；看以前的报告。
struct ListenSection: View {
    private let pairs = Result { try SherpaModels.manifest().0.audio }
    @State private var loop = false

    var body: some View {
        Section {
            switch pairs {
            case .success(let pairs):
                if pairs.isEmpty { Text("安装包里没带录音。").foregroundStyle(.secondary) }
                ForEach(pairs) { pair in
                    NavigationLink(pair.name) { ListenScreenView(pair: pair, loop: loop) }
                }
            case .failure(let error):
                Text(String(describing: error)).foregroundStyle(.red)
                // 照样能进副屏，看模型缺失时识别指示怎么报
                NavigationLink("仍然打开副屏") {
                    ListenScreenView(pair: AsrManifest.AudioPair(name: "没有录音", caller: "", lawyer: ""), loop: false)
                }
            }
            Toggle(ListenLoop.label, isOn: $loop)
            NavigationLink("识别报告") { ListenReportListView() }
        } header: {
            Text("录音识别（检查点 3i）")
        } footer: {
            Text("两路录音按真实速度喂进本机的语音识别，转写上副屏（一律用假后端，不管设置页怎么选：检索指示报错，转写照出，不花钱）。跑完出一份报告：两路的临时片段滞后、定稿延迟、处理器占用、发热，以及按剧本格式写的识别结果，导出到电脑上能直接用 npm run asr:score 打分。跑的时候屏幕不锁；插着电源跑。")
        }
    }
}

/// 录音识别的副屏：顶上一行是进度，跑完换成「看报告」。离开这一页就停。
struct ListenScreenView: View {
    @StateObject private var session: ListenSession

    init(pair: AsrManifest.AudioPair, loop: Bool) {
        _session = StateObject(wrappedValue: ListenSession(pair: pair, loop: loop))
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(session.status).font(.footnote).lineLimit(2)
                Spacer()
                if let report = session.report {
                    NavigationLink("看报告") { ListenReportView(url: report) }
                } else if session.running {
                    Button("停止", action: session.stop)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            ScreenWebView(launch: [:], purpose: .listen, bridge: session.bridge, what: "录音识别：\(session.pair.name)")
                .ignoresSafeArea(edges: .bottom)
        }
        .navigationTitle(session.pair.name)
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { session.start() }
        .onDisappear { if session.running { session.stop() } }
    }
}

/// 以前跑过的录音识别报告，新的在前。
struct ListenReportListView: View {
    @State private var reports: [URL] = []

    var body: some View {
        List {
            if reports.isEmpty {
                Text("还没有报告：在首页「录音识别」里选一对录音跑一遍。").foregroundStyle(.secondary)
            }
            ForEach(reports, id: \.self) { url in
                NavigationLink(url.deletingPathExtension().lastPathComponent) { ListenReportView(url: url) }
            }
        }
        .navigationTitle("识别报告")
        .onAppear { reports = ListenReports.all() }
    }
}

/// 一份录音识别报告：原样显示，右上角导出成文本文件（存到「文件」App，或用微信、邮件发到电脑上打分）。
struct ListenReportView: View {
    let url: URL
    @State private var text = ""

    var body: some View {
        PlainTextView(text: text)
            .navigationTitle(url.deletingPathExtension().lastPathComponent)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .primaryAction) { ShareLink(item: url) { Text("导出") } }
            }
            .onAppear { text = (try? String(contentsOf: url, encoding: .utf8)) ?? "报告读不了：\(url.lastPathComponent)" }
    }
}
