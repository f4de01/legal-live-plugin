import Foundation

/// 代发网络请求，返回体边收边转（#81）：回应头一到就回，之后收到一段转一段，大模型的流式回答因此逐段上屏。
/// 回话的约定见 src/ipad/bridge.ts。网页说不要了（abort）就掐断这一条。
/// 回调都在主线程上（delegateQueue 是主队列），两张表也只在主线程上碰。
final class StreamingFetcher: NSObject, URLSessionDataDelegate {
    private let reply: @MainActor ([String: Any]) -> Void
    private var session: URLSession?
    /// 系统给的任务号 → 网页给的请求号
    private var ids: [Int: Int] = [:]
    /// 网页给的请求号 → 任务
    private var tasks: [Int: URLSessionDataTask] = [:]

    init(reply: @escaping @MainActor ([String: Any]) -> Void) {
        self.reply = reply
        super.init()
        session = URLSession(configuration: .default, delegate: self, delegateQueue: .main)
    }

    @MainActor func start(_ id: Int, _ request: URLRequest) {
        guard let session else {
            reply(["id": id, "type": "error", "message": "副屏已关掉"])
            return
        }
        let task = session.dataTask(with: request)
        ids[task.taskIdentifier] = id
        tasks[id] = task
        task.resume()
    }

    @MainActor func cancel(_ id: Int) {
        guard let task = tasks.removeValue(forKey: id) else { return }
        ids.removeValue(forKey: task.taskIdentifier)
        task.cancel()
    }

    /// 关副屏：掐断全部。session 强引用着 delegate，不放开就一直留着。
    @MainActor func stop() {
        session?.invalidateAndCancel()
        session = nil
        ids.removeAll()
        tasks.removeAll()
    }

    func urlSession(
        _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
        MainActor.assumeIsolated {
            guard let id = ids[dataTask.taskIdentifier] else { return }
            let http = response as? HTTPURLResponse
            var headers: [String: String] = [:]
            for (name, value) in http?.allHeaderFields ?? [:] { headers[String(describing: name).lowercased()] = String(describing: value) }
            reply(["id": id, "type": "head", "status": http?.statusCode ?? 200, "headers": headers])
        }
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        MainActor.assumeIsolated {
            guard let id = ids[dataTask.taskIdentifier], !data.isEmpty else { return }
            reply(["id": id, "type": "chunk", "base64": data.base64EncodedString()])
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        MainActor.assumeIsolated {
            // 网页掐断的那条已经从表里拿掉了，这里不再回话
            guard let id = ids.removeValue(forKey: task.taskIdentifier) else { return }
            tasks.removeValue(forKey: id)
            if let error {
                // domain、code 原样交给网页，核心据此判断连接没建起来、要不要重试（#92）；外壳不自己判断
                let ns = error as NSError
                // 只记地址的主机名，不记请求内容和请求头（里面有密钥）
                AppLog.error("代发请求没成：\(task.originalRequest?.url?.host ?? "?")：\(ns.localizedDescription)（\(ns.domain) \(ns.code)）")
                reply(["id": id, "type": "error", "message": ns.localizedDescription, "domain": ns.domain, "code": ns.code])
            } else {
                reply(["id": id, "type": "end"])
            }
        }
    }
}
