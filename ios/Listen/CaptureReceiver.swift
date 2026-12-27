import Foundation
import Network

/// 等开播电脑上的采集工具来连，收两路声音和状态（#88）。
///
/// 电脑经数据线连过来：苹果的设备服务（usbmux）把它接到本机回环地址的 port 上。所以只在回环地址上等，
/// 不走 Wi-Fi，局域网里别的设备连不上，系统也不会弹「查找本地网络上的设备」。
///
/// 同时只留一条连接：后连的顶替先连的，先告诉先连的那个「被顶替了」，免得它自动重连、来回互相顶替。
/// 所有回调和内部状态都在 queue 上。
final class CaptureReceiver {
    enum Event {
        case connected(replacing: Bool)
        case frames([CaptureFrame])
        /// 断开了；写着额外的原因，没有时为空。
        case disconnected(String)
        /// 等不了连接（端口被占等），过 retrySeconds 秒会再试。只记日志，指示照旧。
        case listenFailed(String)
    }

    /// 和 capture/windows/LiveCapture.cs 的 IpadPort 是同一个数。
    static let port: UInt16 = 17655
    /// 采集工具每秒至少来一次心跳；这么久（秒）什么都没收到就当断了。
    static let silentSeconds = 5.0
    private static let retrySeconds = 1.0

    private let port: UInt16
    private let queue: DispatchQueue
    private let onEvent: (Event) -> Void
    private var listener: NWListener?
    private var connection: NWConnection?
    private var reader = CaptureFrameReader()
    private var lastReceived = 0.0
    private var watchdog: DispatchSourceTimer?
    private var running = false

    init(port: UInt16 = CaptureReceiver.port, queue: DispatchQueue, onEvent: @escaping (Event) -> Void) {
        self.port = port
        self.queue = queue
        self.onEvent = onEvent
    }

    /// 在 queue 上调。已经在等的不重来。
    func start() {
        guard !running else { return }
        running = true
        listen()
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + 1, repeating: 1)
        timer.setEventHandler { [weak self] in self?.checkSilence() }
        timer.resume()
        watchdog = timer
    }

    /// 在 queue 上调：不再等，断开现有的连接（会报 disconnected）。
    func stop() {
        guard running else { return }
        running = false
        watchdog?.cancel()
        watchdog = nil
        listener?.cancel()
        listener = nil
        drop("")
    }

    private func listen() {
        let parameters = NWParameters.tcp
        parameters.allowLocalEndpointReuse = true
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: port)!)
        let listener: NWListener
        do {
            listener = try NWListener(using: parameters)
        } catch {
            retry("\(error)")
            return
        }
        listener.stateUpdateHandler = { [weak self, weak listener] state in
            guard let self, let listener, self.listener === listener, case .failed(let error) = state else { return }
            listener.cancel()
            self.listener = nil
            self.retry("\(error)")
        }
        listener.newConnectionHandler = { [weak self] in self?.accept($0) }
        self.listener = listener
        listener.start(queue: queue)
    }

    private func retry(_ why: String) {
        onEvent(.listenFailed(why))
        queue.asyncAfter(deadline: .now() + Self.retrySeconds) { [weak self] in
            guard let self, self.running, self.listener == nil else { return }
            self.listen()
        }
    }

    private func accept(_ incoming: NWConnection) {
        guard running else {
            incoming.cancel()
            return
        }
        let old = connection
        connection = incoming
        reader = CaptureFrameReader()
        lastReceived = Self.now
        if let old {
            old.stateUpdateHandler = nil
            old.send(content: CaptureFrameReader.replaced, completion: .contentProcessed { _ in old.cancel() })
        }
        incoming.stateUpdateHandler = { [weak self, weak incoming] state in
            guard let self, let incoming, self.connection === incoming, case .failed = state else { return }
            self.drop("")
        }
        onEvent(.connected(replacing: old != nil))
        incoming.start(queue: queue)
        receive(incoming)
    }

    private func receive(_ from: NWConnection) {
        from.receive(minimumIncompleteLength: 1, maximumLength: 1 << 16) { [weak self] data, _, isComplete, error in
            // 已经被顶替、断开的那条，后到的不管
            guard let self, self.connection === from else { return }
            if let data, !data.isEmpty {
                self.lastReceived = Self.now
                do {
                    let frames = try self.reader.read(data)
                    if !frames.isEmpty { self.onEvent(.frames(frames)) }
                } catch {
                    self.drop("\(error)")
                    return
                }
            }
            if isComplete || error != nil {
                self.drop("")
            } else if self.connection === from {
                self.receive(from)
            }
        }
    }

    private func checkSilence() {
        guard connection != nil, Self.now - lastReceived > Self.silentSeconds else { return }
        drop("\(Int(Self.silentSeconds)) 秒没收到声音")
    }

    private func drop(_ why: String) {
        guard let current = connection else { return }
        connection = nil
        current.stateUpdateHandler = nil
        current.cancel()
        onEvent(.disconnected(why))
    }

    private static var now: Double { ProcessInfo.processInfo.systemUptime }
}
