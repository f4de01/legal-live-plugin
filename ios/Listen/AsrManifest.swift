import Foundation

/// 安装包里识别资源的清单 ipad-asr/asr.json，由 npm run build:ipad-asr 写（tools/build-ipad-asr.ts 的 IpadAsrManifest）。
/// 路径都相对 ipad-asr/ 目录。
struct AsrManifest: Decodable, Equatable {
    struct Model: Decodable, Equatable {
        let name: String
        let encoder: String
        let decoder: String
        let joiner: String
        let tokens: String
        let hotwords: String
        let skippedHotwords: [String]
    }

    struct AudioPair: Decodable, Equatable, Identifiable {
        let name: String
        let caller: String
        let lawyer: String
        var id: String { name }
    }

    let streaming: Model
    let offline: Model
    let hotwordsScore: Double
    let endpoint: ListenRules
    let decoder: DecoderRules
    let audio: [AudioPair]

    static func parse(_ data: Data) throws -> AsrManifest { try JSONDecoder().decode(AsrManifest.self, from: data) }
}

/// 识别的规矩（秒），跟电脑版同一套（src/asr/rules.ts）：认出字后静多久算说完、什么也没认出时静多久清一次、
/// 一句最长多久强制断开；切一句交给定稿模型时前后多留多少。
struct ListenRules: Decodable, Equatable {
    let afterSpeech: Double
    let silenceOnly: Double
    let maxUtterance: Double
    let leadIn: Double
    let tail: Double
}

/// 两个模型（流式、定稿）共用的解码参数，跟电脑版同一套（src/asr/rules.ts 的 DECODER）。
struct DecoderRules: Decodable, Equatable {
    let sampleRate: Int
    let featureDim: Int
    let numThreads: Int
    let decodingMethod: String
    let maxActivePaths: Int
}
