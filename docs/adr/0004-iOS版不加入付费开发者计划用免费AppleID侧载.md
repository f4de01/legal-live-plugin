# iOS 版不加入付费开发者计划，用免费 Apple ID 侧载

不想每年付 ¥688（99 美元）加入 Apple Developer Program，iOS 版改用免费 Apple ID 签名。GitHub Actions 的 macOS 构建机只编出不签名的安装包，每次放进构建产物；触发时勾选「发布到 Release」，才覆盖 GitHub Release 上固定的 `ios-latest`。在 Windows 上用 AltStore 签名安装，签名用的是专门注册的一个 Apple ID。续签由工程师开发机上的 AltServer 负责：AltServer 不常驻，工程师每 7 天内打开一次，iPhone、iPad 和开发机在同一 Wi-Fi 下，在 AltStore 里点一次刷新就能续上（#79 实测，见 `docs/iOS开发.md`）。本篇取代 ADR-0003「没有 Mac 也能开发」一条里签名和 TestFlight 的部分；构建机编译那部分不变。

## Considered Options

- **付费开发者计划加 TestFlight**：一个版本 90 天有效、不用续签，但每年要付 ¥688。
- **不做原生 App，iPad 只用 Safari 打开 Windows 上的副屏网页**：零成本、不用续签，但移动开播做不了，因为 iOS 上的网页拿不到别的 App 的声音。
- **移动开播用硬件采两路**：要买声卡，iPad 上照样要原生 App，签名问题还在。

## Consequences

- 签名后的 App 7 天过期。过期前，设备要和开放着 AltServer 的开发机在同一 Wi-Fi 下，才能续签；直播间那台 Windows 不参与续签。AltServer 不开机自启，靠工程师每 7 天内手动续签一次，所以 App 要读出自己的签名到期时间：首页显示还剩几天；剩 2 天以内时，副屏状态指示多出「安装」标签报提醒。
- 免费账号每台设备最多同时有 3 个激活的侧载 App，AltStore 自己就占 1 个；每 7 天最多注册 10 个 App ID，每个扩展也要一个 App ID。#80 在 iPad 上实测：扩展不算在 3 个激活的 App 里，My Apps 里只有 AltStore 和本 App，还空 1 个；但扩展要多占 1 个 App ID。装上本 App 后一共用了 4 个 App ID（AltStore、它的小组件、本 App、采集工具），还剩 6 个。
- AltStore 的最新版要求 iOS 17.4 以上；iPadOS 16 的设备只能用 AltStore 2.2.2，侧载、续签、显示到期都照常。
- 侧载工具要用签名用 Apple ID 的密码，所以专门注册一个，不用律师的主账号；测试机上不用登录它。
- 免费签名下 App Group 能用（#80 实测）：主 App 和扩展的日志写进了同一个共用目录。AltStore 签名时会在包名和 App Group 名后面加上签名账号的后缀，所以 App 从签名里读这两个名字，不照工程里写的。屏幕广播扩展本来就经网络送声音，不靠 App Group。
- Release 上的安装包谁都能下载，所以包里不能有密钥。密钥照旧在 iPad 设置页里填，存进钥匙串。
- AltServer 要装苹果官网版的 iTunes 和 iCloud，不能用 Microsoft Store 版。开发机上其余的环境要求（不能装的 App、代理）见 `docs/iOS开发.md`。
- 设备开着 AltStore 的「后台刷新」、开发机上 AltServer 常驻时，能不能自己续上，没有测过：AltServer 不常驻，用不上这条路。
- 原来「TestFlight 版本 90 天过期要重编」那条，改成每 7 天续签一次；只有改了代码才需要重编。
