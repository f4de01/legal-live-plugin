import ReplayKit

/// iPhone 上的采集工具，用屏幕广播上传扩展（Broadcast Upload Extension）实现（ADR-0003）。这一版只验它能装上、能起来：记一条启动日志就停下，不采声音（采声音见 #83、#90）。
class SampleHandler: RPBroadcastSampleHandler {
    override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
        AppLog.source = .broadcast
        AppLog.info("采集工具启动：版本 \(AppVersion.text)；\(Signing.current.summary)；日志\(AppLog.place.note)")
        let why = NSError(domain: "LegalLive", code: 1, userInfo: [NSLocalizedDescriptionKey: "这一版的采集工具只记一条启动日志，还不采声音。"])
        finishBroadcastWithError(why)
    }

    override func processSampleBuffer(_ sampleBuffer: CMSampleBuffer, with sampleBufferType: RPSampleBufferType) {}
}
