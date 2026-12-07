// swift-tools-version:5.9
// 只为在 macOS 构建机上跑 Swift 单元测试（swift test，.github/workflows/ios.yml）。安装包照旧由 project.yml（XcodeGen）编，不用这个文件。
// 这里只收不碰设备的纯计算文件：CoreMedia、AudioToolbox 在 macOS 上也有，测试手工造声音缓冲喂进去。
// 新写的纯计算（不碰 UIKit、ReplayKit、钥匙串、网络）放进单独的文件，加到下面的 sources 里，就有测试可跑。
import PackageDescription

let package = Package(
    name: "LegalLiveCore",
    platforms: [.macOS(.v13)],
    targets: [
        // 扩展的中文显示名（zh-Hans.lproj）不归这里：不排除的话 SwiftPM 当它是本地化资源，要求写 defaultLocalization
        .target(name: "BroadcastCore", path: "Broadcast", exclude: ["zh-Hans.lproj"], sources: ["LevelMeter.swift"]),
        .testTarget(name: "BroadcastCoreTests", dependencies: ["BroadcastCore"], path: "Tests/BroadcastCoreTests"),
        // 主 App 里的纯计算：设置页拼给核心的配置（#81）。中文显示名、图标不归这里
        .target(name: "AppCore", path: "App", exclude: ["zh-Hans.lproj", "Assets.xcassets"], sources: ["CoreSettings.swift"]),
        .testTarget(name: "AppCoreTests", dependencies: ["AppCore"], path: "Tests/AppCoreTests"),
        // 录音识别里不碰 sherpa-onnx、UIKit 的部分（#85）：读 WAV、一句一句定稿、报告
        .target(name: "ListenCore", path: "Listen"),
        .testTarget(name: "ListenCoreTests", dependencies: ["ListenCore"], path: "Tests/ListenCoreTests"),
    ],
    swiftLanguageVersions: [.v5]
)
