import Foundation
import SherpaOnnxC

/// 识别出错的原因，写进识别指示和报告：律师能念给工程师听。
struct AsrProblem: Error, CustomStringConvertible {
    let description: String
}

/// iOS 版 sherpa-onnx（#85）：照安装包里 ipad-asr/asr.json 加载流式、定稿两个模型，挂上各自的法律热词。
/// 模型和热词表跟电脑版同一套（npm run build:ipad-asr 从 config.example.json 的 asr 一段取），
/// 解码参数和断句规矩都取清单（跟电脑版同一套，src/asr/rules.ts），这里不另写数。
/// C 接口见 sherpa-onnx 的 c-api.h；流式结果走 JSON（要用 start_time，C 的结果结构里没有）。
final class SherpaModels {
    let manifest: AsrManifest
    let directory: URL
    private let online: OpaquePointer
    private let offline: OpaquePointer
    /// 两路共用一个定稿模型，一次只识别一句（跟电脑版一样）。
    private let finalQueue = DispatchQueue(label: "app.legallive.asr.final", qos: .userInitiated)

    /// 安装包里的识别资源目录。
    static var bundled: URL? { Bundle.main.url(forResource: "ipad-asr", withExtension: nil) }

    /// 读清单。安装包里没带识别资源时说清楚。
    static func manifest() throws -> (AsrManifest, URL) {
        guard let directory = bundled else {
            throw AsrProblem(description: "安装包里没有语音识别模型（ipad-asr/），这一版是没带模型编的")
        }
        let url = directory.appendingPathComponent("asr.json")
        do {
            return (try AsrManifest.parse(Data(contentsOf: url)), directory)
        } catch {
            throw AsrProblem(description: "语音识别模型的清单读不了（ipad-asr/asr.json）：\(error.localizedDescription)")
        }
    }

    /// 加载两个模型，要几秒，不在主线程上调。
    init() throws {
        let (manifest, directory) = try Self.manifest()
        self.manifest = manifest
        self.directory = directory
        let rules = manifest.endpoint
        let strings = CStrings()
        // 建完两个模型之前字符串不能释放
        defer { withExtendedLifetime(strings) {} }
        let path = { (relative: String) throws -> UnsafePointer<CChar> in
            let file = directory.appendingPathComponent(relative).path
            guard FileManager.default.fileExists(atPath: file) else {
                throw AsrProblem(description: "安装包里缺语音识别模型的文件：ipad-asr/\(relative)")
            }
            return strings.make(file)
        }

        /// 两个模型共用的那些项：特征、模型文件、解码参数（清单里的 decoder）、各自的热词。
        func configure<Config: RecognizerConfig>(_ config: inout Config, _ model: AsrManifest.Model) throws {
            let decoder = manifest.decoder
            config.feat_config.sample_rate = Int32(decoder.sampleRate)
            config.feat_config.feature_dim = Int32(decoder.featureDim)
            config.model_config.transducer.encoder = try path(model.encoder)
            config.model_config.transducer.decoder = try path(model.decoder)
            config.model_config.transducer.joiner = try path(model.joiner)
            config.model_config.tokens = try path(model.tokens)
            config.model_config.num_threads = Int32(decoder.numThreads)
            config.model_config.provider = strings.make("cpu")
            config.model_config.debug = 0
            config.decoding_method = strings.make(decoder.decodingMethod)
            config.max_active_paths = Int32(decoder.maxActivePaths)
            config.hotwords_file = try path(model.hotwords)
            config.hotwords_score = Float(manifest.hotwordsScore)
        }

        var on = SherpaOnnxOnlineRecognizerConfig()
        try configure(&on, manifest.streaming)
        on.enable_endpoint = 1
        on.rule1_min_trailing_silence = Float(rules.silenceOnly)
        on.rule2_min_trailing_silence = Float(rules.afterSpeech)
        on.rule3_min_utterance_length = Float(rules.maxUtterance)
        guard let online = SherpaOnnxCreateOnlineRecognizer(&on) else {
            throw AsrProblem(description: "流式模型加载失败：\(manifest.streaming.name)")
        }

        var off = SherpaOnnxOfflineRecognizerConfig()
        try configure(&off, manifest.offline)
        guard let offline = SherpaOnnxCreateOfflineRecognizer(&off) else {
            SherpaOnnxDestroyOnlineRecognizer(online)
            throw AsrProblem(description: "定稿模型加载失败：\(manifest.offline.name)")
        }
        self.online = online
        self.offline = offline
    }

    deinit {
        SherpaOnnxDestroyOfflineRecognizer(offline)
        SherpaOnnxDestroyOnlineRecognizer(online)
    }

    /// 一路的流式识别流。
    func stream() -> StreamingDecoder { OnlineStream(models: self) }

    /// 定稿模型；completion 送回 queue（这一路所在的队列）。
    func finalDecoder(replyOn queue: DispatchQueue) -> FinalDecoder { OfflineDecoder(models: self, replyOn: queue) }

    fileprivate final class OnlineStream: StreamingDecoder {
        private let models: SherpaModels
        private let stream: OpaquePointer

        init(models: SherpaModels) {
            self.models = models
            stream = SherpaOnnxCreateOnlineStream(models.online)
        }

        deinit { SherpaOnnxDestroyOnlineStream(stream) }

        func accept(_ samples: [Float], sampleRate: Int) {
            samples.withUnsafeBufferPointer { buffer in
                SherpaOnnxOnlineStreamAcceptWaveform(stream, Int32(sampleRate), buffer.baseAddress, Int32(buffer.count))
            }
        }

        func decodeAvailable() -> StreamingResult {
            while SherpaOnnxIsOnlineStreamReady(models.online, stream) != 0 { SherpaOnnxDecodeOnlineStream(models.online, stream) }
            guard let json = SherpaOnnxGetOnlineStreamResultAsJson(models.online, stream) else { return .empty }
            defer { SherpaOnnxDestroyOnlineStreamResultJson(json) }
            return StreamingResult.parse(json: String(cString: json))
        }

        func isEndpoint() -> Bool { SherpaOnnxOnlineStreamIsEndpoint(models.online, stream) != 0 }
        func reset() { SherpaOnnxOnlineStreamReset(models.online, stream) }
        func inputFinished() { SherpaOnnxOnlineStreamInputFinished(stream) }
    }

    fileprivate final class OfflineDecoder: FinalDecoder {
        private let models: SherpaModels
        private let queue: DispatchQueue

        init(models: SherpaModels, replyOn queue: DispatchQueue) {
            self.models = models
            self.queue = queue
        }

        func decode(_ samples: [Float], sampleRate: Int, completion: @escaping (Result<String, Error>) -> Void) {
            let models = self.models
            models.finalQueue.async { [queue] in
                let result: Result<String, Error>
                if let stream = SherpaOnnxCreateOfflineStream(models.offline) {
                    samples.withUnsafeBufferPointer { buffer in
                        SherpaOnnxAcceptWaveformOffline(stream, Int32(sampleRate), buffer.baseAddress, Int32(buffer.count))
                    }
                    SherpaOnnxDecodeOfflineStream(models.offline, stream)
                    if let r = SherpaOnnxGetOfflineStreamResult(stream) {
                        result = .success(r.pointee.text.map { String(cString: $0) } ?? "")
                        SherpaOnnxDestroyOfflineRecognizerResult(r)
                    } else {
                        result = .failure(AsrProblem(description: "定稿模型没给结果"))
                    }
                    SherpaOnnxDestroyOfflineStream(stream)
                } else {
                    result = .failure(AsrProblem(description: "定稿模型开不了识别流"))
                }
                queue.async { completion(result) }
            }
        }
    }
}

/// 流式、定稿两种 C 配置结构里共有的字段（字段名、类型照 c-api.h），让两个配置用同一段代码填。
private protocol TransducerFilesConfig {
    var encoder: UnsafePointer<CChar>! { get set }
    var decoder: UnsafePointer<CChar>! { get set }
    var joiner: UnsafePointer<CChar>! { get set }
}

private protocol ModelConfig {
    associatedtype Transducer: TransducerFilesConfig
    var transducer: Transducer { get set }
    var tokens: UnsafePointer<CChar>! { get set }
    var num_threads: Int32 { get set }
    var provider: UnsafePointer<CChar>! { get set }
    var debug: Int32 { get set }
}

private protocol RecognizerConfig {
    associatedtype Model: ModelConfig
    var feat_config: SherpaOnnxFeatureConfig { get set }
    var model_config: Model { get set }
    var decoding_method: UnsafePointer<CChar>! { get set }
    var max_active_paths: Int32 { get set }
    var hotwords_file: UnsafePointer<CChar>! { get set }
    var hotwords_score: Float { get set }
}

extension SherpaOnnxOnlineTransducerModelConfig: TransducerFilesConfig {}
extension SherpaOnnxOfflineTransducerModelConfig: TransducerFilesConfig {}
extension SherpaOnnxOnlineModelConfig: ModelConfig {}
extension SherpaOnnxOfflineModelConfig: ModelConfig {}
extension SherpaOnnxOnlineRecognizerConfig: RecognizerConfig {}
extension SherpaOnnxOfflineRecognizerConfig: RecognizerConfig {}

/// 传给 C 接口的字符串：建模型时要一直有效，建完一起释放。
private final class CStrings {
    private var pointers: [UnsafeMutablePointer<CChar>] = []

    func make(_ text: String) -> UnsafePointer<CChar> {
        let pointer = strdup(text)!
        pointers.append(pointer)
        return UnsafePointer(pointer)
    }

    deinit { pointers.forEach { free($0) } }
}
