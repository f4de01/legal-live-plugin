# iOS 版不加入付费开发者计划，用免费 Apple ID 侧载

不想每年付 ¥688（99 美元）加入 Apple Developer Program，iOS 版改用免费 Apple ID 签名。GitHub Actions 的 macOS 构建机只编出不签名的安装包，每次放进构建产物；触发时勾选「发布到 Release」，才覆盖 GitHub Release 上固定的 `ios-latest`。在 Windows 上用 AltStore 签名安装，签名用的是专门注册的一个 Apple ID。直播间那台 Windows 上的 AltServer 负责续签，设备在同一 Wi-Fi 下会自动续上。本篇取代 ADR-0003「没有 Mac 也能开发」一条里签名和 TestFlight 的部分；构建机编译那部分不变。

## Considered Options

- **付费开发者计划加 TestFlight**：一个版本 90 天有效、不用续签，但每年要付 ¥688。
- **不做原生 App，iPad 只用 Safari 打开 Windows 上的副屏网页**：零成本、不用续签，但移动开播做不了，因为 iOS 上的网页拿不到别的 App 的声音。
- **移动开播用硬件采两路**：要买声卡，iPad 上照样要原生 App，签名问题还在。

## Consequences

- 签名后的 App 7 天过期，过期前设备要和直播间那台 Windows 在同一 Wi-Fi 下才能续签。App 读出自己的签名到期时间：首页显示还剩几天；剩 2 天以内时，副屏状态指示多出「安装」标签报提醒。
- 免费账号每台设备最多同时有 3 个侧载 App，扩展也各算一个；每 7 天最多注册 10 个 App ID。主 App 加屏幕广播扩展占 2 个。
- 侧载工具要用签名用 Apple ID 的密码，所以专门注册一个，不用律师的主账号；测试机上不用登录它。
- 免费签名下 App Group 能不能用还没核实。屏幕广播扩展本来就经网络送声音，不靠 App Group；只有主 App 和扩展共用日志会受影响。
- Release 上的安装包谁都能下载，所以包里不能有密钥。密钥照旧在 iPad 设置页里填，存进钥匙串。
- AltServer 要装苹果官网版的 iTunes 和 iCloud，不能用 Microsoft Store 版。
- 原来「TestFlight 版本 90 天过期要重编」那条，改成每 7 天自动续签；只有改了代码才需要重编。
