import Network
import XCTest
@testable import ListenCore

/// 等采集工具来连（#88）：在构建机上真的开端口、真的连，只走回环地址。
final class CaptureReceiverTests: XCTestCase {
    private let queue = DispatchQueue(label: "receiver-test")
    private let port = UInt16.random(in: 20000...40000)
    private var receiver: CaptureReceiver!
    private var log: [String] = []
    private var clients: [NWConnection] = []

    override func setUp() {
        receiver = CaptureReceiver(port: port, queue: queue) { [unowned self] event in
            switch event {
            case .connected(let replacing): self.log.append(replacing ? "顶替" : "接上")
            case .frames(let frames): self.log.append("帧\(frames.count)")
            case .disconnected(let why): self.log.append("断开\(why)")
            case .listenFailed(let why): self.log.append("等不了：\(why)")
            }
        }
        queue.sync { receiver.start() }
    }

    override func tearDown() {
        queue.sync { receiver.stop() }
        clients.forEach { $0.cancel() }
    }

    private func connect() -> NWConnection {
        let client = NWConnection(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: port)!, using: .tcp)
        clients.append(client)
        client.start(queue: queue)
        return client
    }

    private func until(_ what: String, seconds: Double = 5, _ check: @escaping ([String]) -> Bool) {
        let deadline = Date().addingTimeInterval(seconds)
        while !queue.sync(execute: { check(log) }) {
            if Date() > deadline { return XCTFail("没等到：\(what)；收到的是 \(queue.sync { log })") }
            Thread.sleep(forTimeInterval: 0.02)
        }
    }

    private let oneSample = Data([1, 2, 0, 0, 0, 0, 0x40])

    func testReceivesFramesThenReportsDisconnectAndAcceptsAgain() {
        let first = connect()
        first.send(content: oneSample, completion: .idempotent)
        until("第一次的帧") { $0 == ["接上", "帧1"] }
        first.cancel()
        until("断开") { $0.last == "断开" }
        connect().send(content: oneSample, completion: .idempotent)
        until("重连后的帧") { $0 == ["接上", "帧1", "断开", "接上", "帧1"] }
    }

    func testLaterToolReplacesEarlierAndTellsIt() {
        let first = connect()
        first.send(content: oneSample, completion: .idempotent)
        until("第一个接上") { $0 == ["接上", "帧1"] }
        let told = expectation(description: "先连的收到「被顶替」")
        first.receive(minimumIncompleteLength: 5, maximumLength: 5) { data, _, _, _ in
            if data == CaptureFrameReader.replaced { told.fulfill() }
        }
        connect().send(content: oneSample, completion: .idempotent)
        wait(for: [told], timeout: 5)
        until("第二个顶替") { $0 == ["接上", "帧1", "顶替", "帧1"] }
    }

    func testSilentConnectionCountsAsDisconnected() {
        connect().send(content: oneSample, completion: .idempotent)
        until("接上") { $0.count == 2 }
        until("没心跳就当断了", seconds: 10) { $0.last == "断开5 秒没收到声音" }
    }
}
