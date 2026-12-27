import Foundation
import UIKit
import WebKit

/// Swift 宿主（#80、#81）：网页经 WebKit 消息通道请外壳代办，消息的约定见 src/ipad/bridge.ts。
/// - fetch：用 URLSession 代发（WebView 直连会被跨域限制挡住），返回体边收边转（StreamingFetcher）。
/// - writeRecord：写进 App 的「文稿」目录下的 records/<场次>/<连麦者>，「文件」App 里看得到。
/// - readConfig：设置页里的配置，密钥从钥匙串读（SettingsView.swift）。选了假后端时网页不来要。
/// - log：网页里的日志记进 App 的日志。
/// - ready：核心起来了；录音识别（ListenSession）、直播（LiveSession）这之后经 ingest、recognition、capture 喂转写片段、报识别和采集指示。
/// - ended：外壳请的收尾（endCore）办完了，当前这一位的文字记录已经写完（#94）。
@MainActor
final class ShellBridge: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
    nonisolated static let channel = "legalLive"
    /// 收尾最多等这么久（秒）。超时照样往下走，日志里记一行。
    static let endTimeout: TimeInterval = 5

    weak var webView: WKWebView?
    /// 网页里的核心起来了（{ kind: 'ready' }）：录音识别（#85）等它再喂转写片段。
    var onReady: (() -> Void)?
    private lazy var fetcher = StreamingFetcher { [weak self] value in self?.reply(value) }
    /// 还没回话的收尾：收尾号 → 回话（或超时）后做的事。
    private var endings: [Int: () -> Void] = [:]
    private var nextEnding = 0
    private var backgroundObserver: NSObjectProtocol?

    /// 请网页里的核心收尾（#94）：归档当前这一位、等文字记录经外壳写完，网页回 ended 或等满 endTimeout 后调 then。
    /// 收尾期间写文字记录的请求照常处理。keepGoing：收完副屏清空、核心重新起来（退到后台时）；关副屏时为 false。
    func endCore(keepGoing: Bool, why: String, then: @escaping () -> Void) {
        nextEnding += 1
        let id = nextEnding
        endings[id] = then
        guard let webView else {
            finishEnding(id)
            return
        }
        // 网页还没放上 legalLiveBridge（页面没加载完）就没有可收的，不用等
        webView.evaluateJavaScript("globalThis.legalLiveBridge ? (globalThis.legalLiveBridge.end(\(id), \(keepGoing)), true) : false") {
            [weak self] result, _ in
            if result as? Bool != true { self?.finishEnding(id) }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.endTimeout) { [weak self] in
            guard let self, self.endings[id] != nil else { return }
            AppLog.error("\(why)：收尾等了 \(Int(Self.endTimeout)) 秒网页没回话，照样往下走；这一位的文字记录可能没写出")
            self.finishEnding(id)
        }
    }

    private func finishEnding(_ id: Int) {
        endings.removeValue(forKey: id)?()
    }

    /// App 进入后台时收尾一次（#94）：被系统杀掉就没有时机了，所以趁进后台把这一位写出。向系统要一点后台时间等它写完。
    func watchBackground() {
        guard backgroundObserver == nil else { return }
        backgroundObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.endForBackground() }
        }
    }

    private func endForBackground() {
        let app = UIApplication.shared
        var task = UIBackgroundTaskIdentifier.invalid
        let release = {
            guard task != .invalid else { return }
            app.endBackgroundTask(task)
            task = .invalid
        }
        task = app.beginBackgroundTask(withName: "收尾", expirationHandler: release)
        AppLog.info("App 进入后台，请核心收尾")
        endCore(keepGoing: true, why: "进入后台", then: release)
    }

    /// 一个转写片段交给当时的核心（字段见 src/pipeline/types.ts 的 TranscriptSegment）。
    /// 经 legalLive.ingest：退到后台收尾、新的一场还没起来时，片段等它起来，不丢（#94）。
    func ingest(_ segment: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: segment), let json = String(data: data, encoding: .utf8) else { return }
        webView?.evaluateJavaScript("globalThis.legalLive?.ingest(\(json)); true")
    }

    /// 识别指示：nil 是正常，否则是出错原因（src/ipad/transport.ts 的 legalLive.recognition）。
    func recognition(_ problem: String?) {
        let json = problem.flatMap { try? JSONSerialization.data(withJSONObject: $0, options: .fragmentsAllowed) }
            .flatMap { String(data: $0, encoding: .utf8) } ?? "null"
        webView?.evaluateJavaScript("globalThis.legalLive?.recognition(\(json)); true")
    }

    /// 采集指示（src/ipad/transport.ts 的 legalLive.capture）。
    func capture(_ indicator: CaptureIndicator) {
        guard let data = try? JSONSerialization.data(withJSONObject: indicator.json), let json = String(data: data, encoding: .utf8) else { return }
        webView?.evaluateJavaScript("globalThis.legalLive?.capture(\(json)); true")
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let kind = body["kind"] as? String else { return }
        let id = body["id"] as? Int ?? 0
        switch kind {
        case "log":
            let line = "网页：\(body["line"] as? String ?? "")"
            if body["level"] as? String == "error" { AppLog.error(line) } else { AppLog.info(line) }
        case "fetch":
            fetch(id, body)
        case "abort":
            fetcher.cancel(id)
        case "writeRecord":
            writeRecord(id, body)
        case "readConfig":
            // 回话里带着密钥，只送进网页，不记日志
            reply(["id": id, "type": "config", "value": SettingsStore.load().settings.coreConfig()])
        case "ready":
            onReady?()
        case "ended":
            finishEnding(id)
        default:
            AppLog.error("网页发来不认识的消息：\(kind)")
        }
    }

    /// 关副屏的最后一步：不再管进后台，掐断在途请求。收尾要在这之前做完（endCore）。
    func tearDown() {
        if let backgroundObserver { NotificationCenter.default.removeObserver(backgroundObserver) }
        backgroundObserver = nil
        fetcher.stop()
    }

    private func fetch(_ id: Int, _ body: [String: Any]) {
        guard let text = body["url"] as? String, let url = URL(string: text) else {
            reply(["id": id, "type": "error", "message": "请求地址不对"])
            return
        }
        var request = URLRequest(url: url)
        request.httpMethod = body["method"] as? String ?? "GET"
        for (name, value) in body["headers"] as? [String: String] ?? [:] { request.setValue(value, forHTTPHeaderField: name) }
        if let text = body["body"] as? String { request.httpBody = Data(text.utf8) }
        fetcher.start(id, request)
    }

    private func writeRecord(_ id: Int, _ body: [String: Any]) {
        guard let folder = body["folder"] as? String, let file = body["file"] as? String, let text = body["text"] as? String,
              [folder, file].allSatisfy({ !$0.isEmpty && !$0.contains("/") && $0 != ".." })
        else {
            reply(["id": id, "type": "error", "message": "文字记录的文件夹或文件名不对"])
            return
        }
        do {
            let documents = try FileManager.default.url(for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            let directory = documents.appendingPathComponent("records", isDirectory: true).appendingPathComponent(folder, isDirectory: true)
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try text.write(to: directory.appendingPathComponent(file), atomically: true, encoding: .utf8)
            reply(["id": id, "type": "done", "value": "records/\(folder)/\(file)"])
        } catch {
            AppLog.error("文字记录没写进去：\(error.localizedDescription)")
            reply(["id": id, "type": "error", "message": error.localizedDescription])
        }
    }

    /// 回话经 globalThis.legalLiveBridge.receive 送回网页。
    private func reply(_ value: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: value), let json = String(data: data, encoding: .utf8) else { return }
        webView?.evaluateJavaScript("globalThis.legalLiveBridge?.receive(\(json)); true")
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        AppLog.info("副屏网页加载完了")
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        AppLog.error("副屏网页加载失败：\(error.localizedDescription)")
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        AppLog.error("副屏网页打不开：\(error.localizedDescription)")
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        AppLog.error("副屏网页的进程退出了")
    }
}
