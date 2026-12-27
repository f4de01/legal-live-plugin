import XCTest
@testable import ListenCore

/// 采集指示（#88）：连接、两路状态、律师没出字合成一个。
final class CaptureMonitorTests: XCTestCase {
    private var monitor = CaptureMonitor()

    private func bothOk(at now: Double) {
        monitor.status(.caller, .ok, device: "", at: now)
        monitor.status(.lawyer, .ok, device: "DJI Mic", at: now)
    }

    func testNotFoundThenStartingThenOk() {
        XCTAssertTrue(monitor.indicator(at: 0).reason.contains("没找到采集工具"))
        monitor.connected(replacing: false, at: 1)
        XCTAssertEqual(monitor.indicator(at: 1), CaptureIndicator(level: .error, reason: "连麦者一路正在启动；律师一路正在启动"))
        bothOk(at: 2)
        XCTAssertEqual(monitor.indicator(at: 2), .ok)
    }

    func testDisconnectedThenBack() {
        monitor.connected(replacing: false, at: 0)
        bothOk(at: 0)
        monitor.disconnected(why: "5 秒没收到声音")
        let down = monitor.indicator(at: 1)
        XCTAssertEqual(down.level, .error)
        XCTAssertTrue(down.reason.contains("采集工具断开了（5 秒没收到声音）"))
        // 重连以后旧的状态不算，等采集工具重新报
        monitor.connected(replacing: false, at: 2)
        XCTAssertEqual(monitor.indicator(at: 2).level, .error)
        bothOk(at: 3)
        XCTAssertEqual(monitor.indicator(at: 3), .ok)
    }

    func testErrorOutranksWarningAndBothAreNamed() {
        monitor.connected(replacing: false, at: 0)
        monitor.status(.caller, CaptureIndicator(level: .warning, reason: "没声音"), device: "", at: 0)
        monitor.status(.lawyer, CaptureIndicator(level: .error, reason: "麦克风断开了"), device: "", at: 0)
        XCTAssertEqual(monitor.indicator(at: 0), CaptureIndicator(level: .error, reason: "连麦者一路：没声音；律师一路：麦克风断开了"))
    }

    func testLawyerQuietReminderNamesTheMicrophoneAndClearsOnASentence() {
        monitor.connected(replacing: false, at: 0)
        bothOk(at: 0)
        XCTAssertEqual(monitor.indicator(at: 119), .ok)
        let quiet = monitor.indicator(at: 120)
        XCTAssertEqual(quiet.level, .warning)
        XCTAssertTrue(quiet.reason.contains("DJI Mic"))
        monitor.heard(.caller, at: 121)
        XCTAssertEqual(monitor.indicator(at: 121).level, .warning)
        monitor.heard(.lawyer, at: 122)
        XCTAssertEqual(monitor.indicator(at: 122), .ok)
        XCTAssertEqual(monitor.indicator(at: 242).level, .warning)
    }

    func testReplacedNoticeGoesAway() {
        monitor.connected(replacing: true, at: 0)
        bothOk(at: 0)
        XCTAssertEqual(monitor.indicator(at: 1), CaptureIndicator(level: .warning, reason: "另一个采集工具接上了，顶替了先前那个"))
        XCTAssertEqual(monitor.indicator(at: 16), .ok)
    }
}
