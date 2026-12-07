import AudioToolbox
import CoreMedia
import XCTest
@testable import BroadcastCore

/// 电平报告的量法（#83）：手工造屏幕广播会送来的几种格式的声音缓冲，查峰值、均方根、帧数和原始格式那一句。
final class LevelMeterTests: XCTestCase {
    func testInt16BigEndianInterleavedStereo() throws {
        // 屏幕广播的整机声音有大端的：按小端读，峰值、均方根全错
        let buffer = try makeBuffer(int16: [0, 16384, -32768, 1000], bigEndian: true, asbd: pcm(channels: 2, bits: 16, bigEndian: true))
        let (format, stats) = LevelMeter.measure(buffer)

        XCTAssertEqual(stats.buffers, 1)
        XCTAssertEqual(stats.unreadable, 0)
        XCTAssertEqual(stats.frames, 2)
        XCTAssertEqual(LevelStats.amplitude16(stats.peak), 32767)
        let text = try XCTUnwrap(format)
        for part in ["48000 Hz", "2 声道", "16 位有符号整数", "大端", "交错", "每帧 4 字节"] {
            XCTAssertTrue(text.contains(part), "原始格式「\(text)」里没有「\(part)」")
        }
        XCTAssertFalse(text.contains("不交错"))
    }

    func testInt16LittleEndianMono() throws {
        let buffer = try makeBuffer(int16: [1000, -1000, 1000, -1000], bigEndian: false, asbd: pcm(channels: 1, bits: 16, bigEndian: false))
        let (format, stats) = LevelMeter.measure(buffer)

        XCTAssertEqual(stats.unreadable, 0)
        XCTAssertEqual(stats.frames, 4)
        XCTAssertEqual(LevelStats.amplitude16(stats.peak), 1000)
        XCTAssertEqual(LevelStats.amplitude16(stats.rms), 1000)
        XCTAssertTrue(format?.contains("小端") ?? false)
    }

    func testFloat32NonInterleavedStereo() throws {
        // 不交错时两个声道各在一个缓冲里：两个都要量到
        let left: [Float] = [0.5, 0]
        let right: [Float] = [0, -0.25]
        let bytes = (left + right).flatMap { littleEndianBytes($0.bitPattern) }
        let buffer = try makeBuffer(bytes: bytes, frames: 2, asbd: pcm(channels: 2, bits: 32, float: true, bigEndian: false, interleaved: false))
        let (format, stats) = LevelMeter.measure(buffer)

        XCTAssertEqual(stats.unreadable, 0)
        XCTAssertEqual(stats.frames, 2)
        XCTAssertEqual(stats.peak, 0.5, accuracy: 1e-9)
        XCTAssertEqual(stats.rms, (0.3125 / 4).squareRoot(), accuracy: 1e-9)
        XCTAssertTrue(format?.contains("浮点") ?? false)
        XCTAssertTrue(format?.contains("不交错") ?? false)
    }

    func testUnsupportedFormatIsCountedNotGuessed() throws {
        // 24 位整数不认：记一个读不了的缓冲，原始格式照样写出来，峰值不瞎猜
        let buffer = try makeBuffer(bytes: [UInt8](repeating: 0x7F, count: 6), frames: 2, asbd: pcm(channels: 1, bits: 24, bigEndian: false))
        let (format, stats) = LevelMeter.measure(buffer)

        XCTAssertEqual(stats.buffers, 1)
        XCTAssertEqual(stats.unreadable, 1)
        XCTAssertEqual(stats.peak, 0)
        XCTAssertTrue(format?.contains("24 位") ?? false)
    }

    func testMergeAddsCountsAndKeepsLoudestPeak() {
        var quiet = LevelStats()
        quiet.buffers = 1
        quiet.frames = 480
        quiet.add(0.01)
        var loud = LevelStats()
        loud.buffers = 1
        loud.frames = 480
        loud.unreadable = 1
        loud.add(-0.5)

        quiet.merge(loud)
        XCTAssertEqual(quiet.buffers, 2)
        XCTAssertEqual(quiet.frames, 960)
        XCTAssertEqual(quiet.unreadable, 1)
        XCTAssertEqual(quiet.peak, 0.5, accuracy: 1e-12)
        XCTAssertEqual(quiet.rms, ((0.0001 + 0.25) / 2).squareRoot(), accuracy: 1e-12)
    }

    func testAmplitude16MatchesWindowsScale() {
        // Windows 采集工具的有声门槛按 16 位采样算（峰值 100），这里折算要和它对得上
        XCTAssertEqual(LevelStats.amplitude16(1.0), 32767)
        XCTAssertEqual(LevelStats.amplitude16(1.0 / 32768), 1)
        XCTAssertEqual(LevelStats.amplitude16(0), 0)
    }
}

// MARK: - 造缓冲

private func pcm(
    rate: Double = 48000, channels: UInt32, bits: UInt32, float: Bool = false, bigEndian: Bool, interleaved: Bool = true
) -> AudioStreamBasicDescription {
    var flags: AudioFormatFlags = kAudioFormatFlagIsPacked | (float ? kAudioFormatFlagIsFloat : kAudioFormatFlagIsSignedInteger)
    if bigEndian { flags |= kAudioFormatFlagIsBigEndian }
    if !interleaved { flags |= kAudioFormatFlagIsNonInterleaved }
    let bytesPerSample = bits / 8
    let bytesPerFrame = interleaved ? bytesPerSample * channels : bytesPerSample
    return AudioStreamBasicDescription(
        mSampleRate: rate, mFormatID: kAudioFormatLinearPCM, mFormatFlags: flags,
        mBytesPerPacket: bytesPerFrame, mFramesPerPacket: 1, mBytesPerFrame: bytesPerFrame,
        mChannelsPerFrame: channels, mBitsPerChannel: bits, mReserved: 0)
}

private func littleEndianBytes(_ value: UInt32) -> [UInt8] {
    [0, 8, 16, 24].map { UInt8((value >> $0) & 0xFF) }
}

private func makeBuffer(int16 values: [Int16], bigEndian: Bool, asbd: AudioStreamBasicDescription) throws -> CMSampleBuffer {
    let bytes = values.flatMap { value -> [UInt8] in
        let bits = UInt16(bitPattern: value)
        let high = UInt8(bits >> 8), low = UInt8(bits & 0xFF)
        return bigEndian ? [high, low] : [low, high]
    }
    return try makeBuffer(bytes: bytes, frames: values.count / Int(asbd.mChannelsPerFrame), asbd: asbd)
}

private func makeBuffer(bytes: [UInt8], frames: Int, asbd: AudioStreamBasicDescription) throws -> CMSampleBuffer {
    var asbd = asbd
    var format: CMAudioFormatDescription?
    XCTAssertEqual(CMAudioFormatDescriptionCreate(
        allocator: kCFAllocatorDefault, asbd: &asbd, layoutSize: 0, layout: nil,
        magicCookieSize: 0, magicCookie: nil, extensions: nil, formatDescriptionOut: &format), noErr)

    var block: CMBlockBuffer?
    XCTAssertEqual(CMBlockBufferCreateWithMemoryBlock(
        allocator: kCFAllocatorDefault, memoryBlock: nil, blockLength: bytes.count, blockAllocator: kCFAllocatorDefault,
        customBlockSource: nil, offsetToData: 0, dataLength: bytes.count, flags: 0, blockBufferOut: &block), kCMBlockBufferNoErr)
    let blockBuffer = try XCTUnwrap(block)
    let copied = bytes.withUnsafeBytes { raw in
        CMBlockBufferReplaceDataBytes(with: raw.baseAddress!, blockBuffer: blockBuffer, offsetIntoDestination: 0, dataLength: bytes.count)
    }
    XCTAssertEqual(copied, kCMBlockBufferNoErr)

    let description = try XCTUnwrap(format)
    var sample: CMSampleBuffer?
    XCTAssertEqual(CMAudioSampleBufferCreateReadyWithPacketDescriptions(
        allocator: kCFAllocatorDefault, dataBuffer: blockBuffer, formatDescription: description,
        sampleCount: frames, presentationTimeStamp: .zero, packetDescriptions: nil, sampleBufferOut: &sample), noErr)
    return try XCTUnwrap(sample)
}
