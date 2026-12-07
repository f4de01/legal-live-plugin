import Foundation

/// 一路录音：单声道，样本折成 [-1, 1]。
struct Wave {
    let samples: [Float]
    let sampleRate: Int

    var seconds: Double { sampleRate == 0 ? 0 : Double(samples.count) / Double(sampleRate) }
}

enum WaveError: Error, Equatable, CustomStringConvertible {
    case notWave(String)
    case unsupported(String)
    case noData(String)

    var description: String {
        switch self {
        case .notWave(let source): return "\(source) 不是 WAV"
        case .unsupported(let source): return "\(source) 不是单声道 16 位 PCM（电脑版 npm run listen 也只认这种）"
        case .noData(let source): return "\(source) 里没有声音数据"
        }
    }
}

/// 读单声道 16 位 PCM 的 WAV（npm run asr:tts 写出来的就是这样），小端，按块找 fmt 和 data。
enum WaveFile {
    static func parse(_ data: Data, source: String) throws -> Wave {
        let bytes = [UInt8](data)
        func ascii(_ at: Int) -> String { String(decoding: bytes[at..<at + 4], as: UTF8.self) }
        func u16(_ at: Int) -> Int { Int(bytes[at]) | Int(bytes[at + 1]) << 8 }
        func u32(_ at: Int) -> Int { u16(at) | u16(at + 2) << 16 }
        guard bytes.count >= 12, ascii(0) == "RIFF", ascii(8) == "WAVE" else { throw WaveError.notWave(source) }
        var format: (pcm: Bool, channels: Int, sampleRate: Int, bits: Int)?
        var offset = 12
        while offset + 8 <= bytes.count {
            let id = ascii(offset)
            let size = u32(offset + 4)
            let body = offset + 8
            if id == "fmt ", body + 16 <= bytes.count {
                format = (u16(body) == 1, u16(body + 2), u32(body + 4), u16(body + 14))
            } else if id == "data" {
                guard let format, format.pcm, format.channels == 1, format.bits == 16 else { throw WaveError.unsupported(source) }
                let count = min(size, bytes.count - body) / 2
                var samples = [Float](repeating: 0, count: count)
                for i in 0..<count {
                    let raw = Int16(bitPattern: UInt16(bytes[body + 2 * i]) | UInt16(bytes[body + 2 * i + 1]) << 8)
                    samples[i] = Float(raw) / 32768
                }
                return Wave(samples: samples, sampleRate: format.sampleRate)
            }
            offset = body + size + size % 2
        }
        throw WaveError.noData(source)
    }
}
