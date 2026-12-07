import AudioToolbox
import CoreMedia

/// 一路声音在一段时间（报告里是一秒）里的统计。峰值、均方根按满幅 1.0 算，写报告时折成 16 位采样的幅度（0–32767），
/// 和 Windows 采集工具的有声门槛（LiveCapture.cs 的 SoundAmplitude，100）同一个尺度。
struct LevelStats {
    /// 送来几个缓冲。0 表示这一秒这一路根本没送来，和「送来了但是静音」分开。
    var buffers = 0
    /// 每声道的采样帧数：和采样率对得上，说明这一路是按真实时间送来的。
    var frames = 0
    /// 格式读不懂、取不出数据的缓冲个数。
    var unreadable = 0
    var peak = 0.0
    private var sumSquares = 0.0
    private var values = 0

    var rms: Double { values == 0 ? 0 : (sumSquares / Double(values)).squareRoot() }

    mutating func add(_ value: Double) {
        let magnitude = abs(value)
        if magnitude > peak { peak = magnitude }
        sumSquares += value * value
        values += 1
    }

    mutating func merge(_ other: LevelStats) {
        buffers += other.buffers
        frames += other.frames
        unreadable += other.unreadable
        peak = max(peak, other.peak)
        sumSquares += other.sumSquares
        values += other.values
    }

    /// 满幅 1.0 折成 16 位采样的幅度。
    static func amplitude16(_ value: Double) -> Int { min(32767, Int((value * 32768).rounded())) }
}

enum LevelMeter {
    /// 量一个声音缓冲：返回原始格式（给报告看）和统计。不留任何采样。
    static func measure(_ sampleBuffer: CMSampleBuffer) -> (format: String?, stats: LevelStats) {
        var stats = LevelStats()
        stats.buffers = 1
        stats.frames = CMSampleBufferGetNumSamples(sampleBuffer)
        guard let description = CMSampleBufferGetFormatDescription(sampleBuffer),
              let basic = CMAudioFormatDescriptionGetStreamBasicDescription(description)
        else {
            stats.unreadable = 1
            return (nil, stats)
        }
        let asbd = basic.pointee
        let format = describe(asbd)
        guard let reader = SampleReader(asbd) else {
            stats.unreadable = 1
            return (format, stats)
        }

        // 问大小和真取两次要用同样的 flags：要多大跟 flags 有关，不一样时第二次会报列表太小
        let flags = kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment
        var size = 0
        var status = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
            sampleBuffer, bufferListSizeNeededOut: &size, bufferListOut: nil, bufferListSize: 0,
            blockBufferAllocator: nil, blockBufferMemoryAllocator: nil, flags: flags, blockBufferOut: nil)
        guard status == noErr, size > 0 else {
            stats.unreadable = 1
            return (format, stats)
        }
        let raw = UnsafeMutableRawPointer.allocate(byteCount: size, alignment: 16)
        defer { raw.deallocate() }
        let list = raw.bindMemory(to: AudioBufferList.self, capacity: 1)
        var block: CMBlockBuffer?
        status = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
            sampleBuffer, bufferListSizeNeededOut: nil, bufferListOut: list, bufferListSize: size,
            blockBufferAllocator: nil, blockBufferMemoryAllocator: nil,
            flags: flags, blockBufferOut: &block)
        guard status == noErr else {
            stats.unreadable = 1
            return (format, stats)
        }
        // 缓冲列表指向 block 里的数据，读完之前 block 不能被释放
        withExtendedLifetime(block) {
            for buffer in UnsafeMutableAudioBufferListPointer(list) {
                guard let data = buffer.mData else { continue }
                reader.read(UnsafeRawBufferPointer(start: data, count: Int(buffer.mDataByteSize)), into: &stats)
            }
        }
        return (format, stats)
    }

    /// 原始格式写成一句话，例如「44100 Hz，2 声道，16 位有符号整数，大端，交错，每帧 4 字节」。
    static func describe(_ asbd: AudioStreamBasicDescription) -> String {
        let flags = asbd.mFormatFlags
        var parts = ["\(Int(asbd.mSampleRate)) Hz", "\(asbd.mChannelsPerFrame) 声道"]
        if asbd.mFormatID == kAudioFormatLinearPCM {
            let kind: String
            if flags & kAudioFormatFlagIsFloat != 0 {
                kind = "浮点"
            } else if flags & kAudioFormatFlagIsSignedInteger != 0 {
                kind = "有符号整数"
            } else {
                kind = "无符号整数"
            }
            parts.append("\(asbd.mBitsPerChannel) 位\(kind)")
            parts.append(flags & kAudioFormatFlagIsBigEndian != 0 ? "大端" : "小端")
            parts.append(flags & kAudioFormatFlagIsNonInterleaved != 0 ? "不交错" : "交错")
        } else {
            parts.append("编码 \(fourCC(asbd.mFormatID))（不是 PCM，量不了）")
        }
        parts.append("每帧 \(asbd.mBytesPerFrame) 字节")
        parts.append("格式标志 0x\(String(flags, radix: 16))")
        return parts.joined(separator: "，")
    }

    private static func fourCC(_ code: UInt32) -> String {
        let bytes = [24, 16, 8, 0].map { UInt8((code >> $0) & 0xFF) }
        return String(bytes: bytes, encoding: .ascii) ?? String(code)
    }
}

/// 按格式把一段原始字节读成采样。只认 PCM 的 16 位、32 位有符号整数和 32 位浮点，大小端都认（屏幕广播的整机声音有大端的）。
private struct SampleReader {
    enum Kind { case int16, int32, float32 }

    let kind: Kind
    let bigEndian: Bool

    init?(_ asbd: AudioStreamBasicDescription) {
        guard asbd.mFormatID == kAudioFormatLinearPCM else { return nil }
        let flags = asbd.mFormatFlags
        let float = flags & kAudioFormatFlagIsFloat != 0
        let signed = flags & kAudioFormatFlagIsSignedInteger != 0
        switch (float, signed, asbd.mBitsPerChannel) {
        case (true, _, 32): kind = .float32
        case (false, true, 16): kind = .int16
        case (false, true, 32): kind = .int32
        default: return nil
        }
        bigEndian = flags & kAudioFormatFlagIsBigEndian != 0
    }

    func read(_ bytes: UnsafeRawBufferPointer, into stats: inout LevelStats) {
        switch kind {
        case .int16:
            for offset in stride(from: 0, to: bytes.count - 1, by: 2) {
                let raw = bytes.loadUnaligned(fromByteOffset: offset, as: Int16.self)
                stats.add(Double(bigEndian ? Int16(bigEndian: raw) : Int16(littleEndian: raw)) / 32768)
            }
        case .int32:
            for offset in stride(from: 0, to: bytes.count - 3, by: 4) {
                let raw = bytes.loadUnaligned(fromByteOffset: offset, as: Int32.self)
                stats.add(Double(bigEndian ? Int32(bigEndian: raw) : Int32(littleEndian: raw)) / 2_147_483_648)
            }
        case .float32:
            for offset in stride(from: 0, to: bytes.count - 3, by: 4) {
                let raw = bytes.loadUnaligned(fromByteOffset: offset, as: UInt32.self)
                stats.add(Double(Float(bitPattern: bigEndian ? UInt32(bigEndian: raw) : UInt32(littleEndian: raw))))
            }
        }
    }
}
