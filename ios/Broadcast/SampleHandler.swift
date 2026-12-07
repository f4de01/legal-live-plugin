import ReplayKit

/// iPhone 上的采集工具，用屏幕广播上传扩展（Broadcast Upload Extension）实现（ADR-0003）。
/// 这一版是检查点 2i 的工具（#83）：画面帧扔掉，「整机播放的声音」（连麦者）和「麦克风」（律师）两路分开量电平，写成文字报告，不存音频。
/// 把两路送给 iPad 见 #90。
class SampleHandler: RPBroadcastSampleHandler {
    private var recorder: LevelRecorder?

    override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
        AppLog.source = .broadcast
        AppLog.info("采集工具启动：版本 \(AppVersion.text)；\(Signing.current.summary)；日志\(AppLog.place.note)")
        LevelReport.closeUnfinished()
        guard let recorder = LevelRecorder(setupInfo: setupInfo) else {
            AppLog.error("电平报告建不了，目录 \(LevelReport.directory.path)")
            let why = NSError(domain: "LegalLive", code: 2, userInfo: [NSLocalizedDescriptionKey: "电平报告写不了，采集停下。请把主 App 的日志导出给工程师。"])
            finishBroadcastWithError(why)
            return
        }
        self.recorder = recorder
        recorder.start()
        AppLog.info("电平报告开始写：\(recorder.url.lastPathComponent)")
    }

    override func broadcastPaused() {
        recorder?.event("屏幕广播暂停")
    }

    override func broadcastResumed() {
        recorder?.event("屏幕广播继续")
    }

    override func broadcastFinished() {
        // 系统不告诉扩展是谁停的：可能是人在状态栏、控制中心或「开始采集」那里停的，也可能是系统停的
        recorder?.finish("屏幕广播停止（在状态栏、控制中心或「开始采集」那里停掉，或被系统停下；系统不说是哪一种）")
        AppLog.info("采集工具停止：屏幕广播停止")
    }

    override func processSampleBuffer(_ sampleBuffer: CMSampleBuffer, with sampleBufferType: RPSampleBufferType) {
        switch sampleBufferType {
        case .audioApp: recorder?.add(sampleBuffer, from: .app)
        case .audioMic: recorder?.add(sampleBuffer, from: .mic)
        // 画面帧不碰，返回后系统就释放了
        default: break
        }
    }
}
