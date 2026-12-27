import SwiftUI
import WebKit

/// 副屏：WKWebView 装核心包（安装包里的 ipad/ 目录），回放一段剧本。
struct ScreenView: View {
    let script: Script
    @State private var bridge = ShellBridge()

    var body: some View {
        ScreenWebView(launch: launch, purpose: .replay, bridge: bridge, what: "回放剧本：\(script.name)")
            .ignoresSafeArea(edges: .bottom)
            .navigationTitle("练习：\(script.title)")
            .navigationBarTitleDisplayMode(.inline)
    }

    /// 启动参数（src/ipad/transport.ts 的 Launch）：要回放的剧本。
    private var launch: [String: Any] { ["speed": 1, "script": script.text] }
}

/// 网页从自定义的 legallive:// 地址取，不用 file://：副屏的脚本是 ES 模块，file:// 下 WebView 不一定肯加载。
private let scheme = "legallive"

/// 装着核心包的副屏网页。launch 是给核心的启动参数（签名到期时间、用不用假后端这里补上），bridge 是这张页面的 Swift 宿主。
struct ScreenWebView: UIViewRepresentable {
    let launch: [String: Any]
    /// 开来做什么：录音识别一律用假后端，回放照设置页。
    let purpose: ScreenPurpose
    let bridge: ShellBridge
    /// 记进日志：打开副屏做什么。
    let what: String

    func makeCoordinator() -> ShellBridge { bridge }

    func makeUIView(context: Context) -> WKWebView {
        let bridge = context.coordinator
        let configuration = WKWebViewConfiguration()
        if let root = Bundle.main.url(forResource: "ipad", withExtension: nil) {
            configuration.setURLSchemeHandler(BundleFiles(root: root), forURLScheme: scheme)
        } else {
            AppLog.error("安装包里没有核心包（ipad/ 目录）")
        }
        let content = configuration.userContentController
        content.add(bridge, name: ShellBridge.channel)
        content.addUserScript(WKUserScript(source: consoleToLog, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        content.addUserScript(WKUserScript(source: launchScript(), injectionTime: .atDocumentStart, forMainFrameOnly: true))

        let webView = WKWebView(frame: .zero, configuration: configuration)
        if #available(iOS 16.4, *) { webView.isInspectable = true }
        webView.navigationDelegate = bridge
        // 网页画出来之前露的是底色：跟网页的底色一样，深色时打开副屏不闪一下白
        webView.isOpaque = false
        webView.backgroundColor = .systemGroupedBackground
        webView.scrollView.backgroundColor = .systemGroupedBackground
        bridge.webView = webView
        bridge.watchBackground()
        AppLog.info("打开副屏，\(what)；\(fakeBackend ? StoredSettings.fakeSummary : SettingsStore.load().summary)")
        if let url = URL(string: "\(scheme)://app/screen/index.html") { webView.load(URLRequest(url: url)) }
        return webView
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    /// 关副屏：先请核心收尾、等当前这一位的文字记录写完（#94），再撤消息通道、掐断在途请求。
    /// 等的时候闭包拉着 uiView，WebView 离开界面后照样跑完收尾。
    static func dismantleUIView(_ uiView: WKWebView, coordinator: ShellBridge) {
        coordinator.endCore(keepGoing: false, why: "关掉副屏") {
            uiView.configuration.userContentController.removeScriptMessageHandler(forName: ShellBridge.channel)
            coordinator.tearDown()
            AppLog.info("关掉副屏")
        }
    }

    /// 用不用假后端：录音识别一律用，回放照设置页。
    private var fakeBackend: Bool { purpose.usesFakeBackend(settingsSayFake: SettingsStore.load().useFakeBackend) }

    /// 启动参数（src/ipad/transport.ts 的 Launch），补上签名到期时间、用不用假后端。
    private func launchScript() -> String {
        var launch = self.launch
        launch["fakeBackend"] = fakeBackend
        if let expiresAt = Signing.current.expiresAt { launch["installExpiresAt"] = (expiresAt.timeIntervalSince1970 * 1000).rounded() }
        let json = (try? JSONSerialization.data(withJSONObject: launch)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
        return "globalThis.legalLiveLaunch = \(json);"
    }
}

/// 网页里的 console.log / console.error 和没接住的错误也记进 App 的日志。
private let consoleToLog = """
(() => {
  const post = (level, args) => {
    try { webkit.messageHandlers.\(ShellBridge.channel).postMessage({ kind: 'log', level, line: args.map(String).join(' ') }); } catch {}
  };
  const log = console.log.bind(console);
  const error = console.error.bind(console);
  console.log = (...args) => { post('info', args); log(...args); };
  console.error = (...args) => { post('error', args); error(...args); };
  addEventListener('error', (e) => post('error', [`网页脚本出错：${e.message}（${e.filename}:${e.lineno}）`]));
  addEventListener('unhandledrejection', (e) => post('error', [`网页里没接住的错误：${e.reason}`]));
})();
"""

/// 从安装包的 ipad/ 目录取文件，按扩展名给类型（模块脚本必须是 JavaScript 类型）。
final class BundleFiles: NSObject, WKURLSchemeHandler {
    private let root: URL

    init(root: URL) { self.root = root.standardizedFileURL }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        let file = root.appendingPathComponent(url.path).standardizedFileURL
        let types = ["html": "text/html; charset=utf-8", "js": "text/javascript; charset=utf-8", "css": "text/css; charset=utf-8"]
        guard file.path.hasPrefix(root.path + "/"), let data = try? Data(contentsOf: file) else {
            AppLog.error("网页要的文件安装包里没有：\(url.path)")
            task.didReceive(HTTPURLResponse(url: url, statusCode: 404, httpVersion: "HTTP/1.1", headerFields: nil)!)
            task.didFinish()
            return
        }
        let headers = ["Content-Type": types[file.pathExtension] ?? "application/octet-stream", "Content-Length": String(data.count)]
        task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}
