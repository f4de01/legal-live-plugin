import Foundation
import WebKit

/// 最小的 Swift 宿主（#80）：网页经 WebKit 消息通道请外壳代办，消息的约定见 src/ipad/bridge.ts。
/// - fetch：用 URLSession 代发（WebView 直连会被跨域限制挡住），收齐了一次送回；边收边转留给 #81。
/// - writeRecord：写进 App 的「文稿」目录下的 records/<场次>/<连麦者>。
/// - log：网页里的日志记进 App 的日志。
/// - ready：核心起来了；录音识别（ListenSession）这之后经 ingest、recognition 喂转写片段、报识别指示。
/// 读配置不经这里：这一版用网页里写定的假后端（src/ipad/fake-backend.ts），钥匙串见 #81。
@MainActor
final class ShellBridge: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
    nonisolated static let channel = "legalLive"

    weak var webView: WKWebView?
    /// 网页里的核心起来了（{ kind: 'ready' }）：录音识别（#85）等它再喂转写片段。
    var onReady: (() -> Void)?
    private var requests: [Int: Task<Void, Never>] = [:]

    /// 一个转写片段交给核心管线（字段见 src/pipeline/types.ts 的 TranscriptSegment）。
    func ingest(_ segment: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: segment), let json = String(data: data, encoding: .utf8) else { return }
        webView?.evaluateJavaScript("globalThis.legalLive?.core.pipeline.ingest(\(json)); true")
    }

    /// 识别指示：nil 是正常，否则是出错原因（src/ipad/transport.ts 的 legalLive.recognition）。
    func recognition(_ problem: String?) {
        let json = problem.flatMap { try? JSONSerialization.data(withJSONObject: $0, options: .fragmentsAllowed) }
            .flatMap { String(data: $0, encoding: .utf8) } ?? "null"
        webView?.evaluateJavaScript("globalThis.legalLive?.recognition(\(json)); true")
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let kind = body["kind"] as? String else { return }
        let id = body["id"] as? Int ?? 0
        switch kind {
        case "log":
            let line = "网页：\(body["line"] as? String ?? "")"
            if body["level"] as? String == "error" { AppLog.error(line) } else { AppLog.info(line) }
        case "fetch":
            requests[id] = Task { await self.fetch(id, body) }
        case "abort":
            requests.removeValue(forKey: id)?.cancel()
        case "writeRecord":
            writeRecord(id, body)
        case "ready":
            onReady?()
        default:
            AppLog.error("网页发来不认识的消息：\(kind)")
        }
    }

    func cancelAll() {
        requests.values.forEach { $0.cancel() }
        requests.removeAll()
    }

    private func fetch(_ id: Int, _ body: [String: Any]) async {
        defer { requests.removeValue(forKey: id) }
        guard let text = body["url"] as? String, let url = URL(string: text) else {
            reply(["id": id, "type": "error", "message": "请求地址不对"])
            return
        }
        var request = URLRequest(url: url)
        request.httpMethod = body["method"] as? String ?? "GET"
        for (name, value) in body["headers"] as? [String: String] ?? [:] { request.setValue(value, forHTTPHeaderField: name) }
        if let text = body["body"] as? String { request.httpBody = Data(text.utf8) }
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            if Task.isCancelled { return }
            let http = response as? HTTPURLResponse
            var headers: [String: String] = [:]
            for (name, value) in http?.allHeaderFields ?? [:] { headers[String(describing: name).lowercased()] = String(describing: value) }
            reply(["id": id, "type": "head", "status": http?.statusCode ?? 200, "headers": headers])
            if !data.isEmpty { reply(["id": id, "type": "chunk", "base64": data.base64EncodedString()]) }
            reply(["id": id, "type": "end"])
        } catch {
            if Task.isCancelled { return }
            // 只记地址的主机名，不记请求内容和请求头（里面有密钥）
            AppLog.error("代发请求没成：\(url.host ?? "?")：\(error.localizedDescription)")
            reply(["id": id, "type": "error", "message": error.localizedDescription])
        }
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
