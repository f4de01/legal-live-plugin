# iOS 开发：侧载和续签（#79）

只供工程师使用。iOS 版不加入付费开发者计划，改用免费 Apple ID 签名，在 Windows 上用 AltStore 侧载（ADR-0004）。本篇记录在真机上走通的做法；怎么触发编译、怎么导出日志，由 #80 补充。

## 签名用 Apple ID

签名专门用一个 Apple ID，只做两件事：AltServer 用它签名安装和续签，用它登录苹果开发者服务。它不是律师的主账号，测试机上也不登录它。账号和密码不进仓库，也不进聊天记录，由工程师自己保管。它开了两步验证，第一次在 AltServer 里登录时要输验证码。

## 续签在哪台电脑

续签在**工程师的开发机**（Windows 11）上做，不在直播间那台 Windows 上。直播间那台电脑不装 iTunes、iCloud 和 AltServer。

开发机上装的东西：

| 东西 | 位置 | 说明 |
|---|---|---|
| iTunes 12.13 | `D:\DevTools\Apple\iTunes` | 苹果官网版（winget 的 `Apple.iTunes`），不用 Microsoft Store 版 |
| iCloud 7.21 | `C:\Program Files (x86)\Common Files\Apple\Internet Services` | 苹果官网旧版（winget 的 `Apple.iCloud`，即 AltStore 文档给的 2020 年安装包），不用 Microsoft Store 版。位置固定，AltServer 从这里取登录用的组件 |
| Apple Mobile Device Support | `C:\Program Files\Common Files\Apple\Mobile Device Support` | 认设备的驱动和服务，位置固定 |
| AltServer 1.8.4 | `D:\DevTools\Apple\AltServer` | winget 的 `RileyTestut.AltServer` |
| 安装包 | `D:\DevTools\installers\apple` | 重装时用 |

装的时候踩过的坑：

- **iCloud 要以管理员身份装**。静默安装没提权时报 MSI 1603，日志里写的是 "You do not have sufficient privileges"，跟系统版本无关。
- **静默安装 iTunes 不会带上 Apple Mobile Device Support**，AltServer 因此认不出设备。用 `iTunes64Setup.exe /extract <目录>` 解出 `AppleMobileDeviceSupport64.msi`，另外装一次。
- **装了 Microsoft Store 版的 Apple Music（或 Apple TV、Apple 设备）以后，iTunes 只显示播客**，找不到设备页，也就打不开「通过 Wi-Fi 同步」。开发机上已经卸了 Apple Music。
- **防火墙要放行 AltServer**。开发机的 Wi-Fi 被 Windows 标成了公用网络，装到 D 盘以后 Windows 没弹窗问。现在加了一条入站规则「AltServer (D:\DevTools)」，所有网络类型都生效。Bonjour 本来就放行。
- iTunes 的备份目录 `%APPDATA%\Apple Computer\MobileSync\Backup` 链到了 `D:\DevTools\Apple\MobileSyncBackup`，C 盘空间不够放整台 iPad 的备份。

## 第一次装到一台设备

1. 设备用数据线连开发机，解锁，在设备上点「信任」。
2. 打开 iTunes，进设备页的「摘要」，在「选项」里勾「通过 Wi-Fi 与此 iPhone/iPad 同步」，取消「连接时自动同步」（否则每次连上都往电脑备份），点「应用」。第一次连 iPad 时，iTunes 会先走一遍新设备的欢迎页和许可协议，选「设置为新 iPad」，**不要选从备份恢复**。
3. **关掉 Clash 的 TUN 和系统代理**。开着时，第一次登录报了 "The provided anisette data is invalid"。
4. 以管理员身份打开 AltServer，点托盘图标 → Install AltStore → 选设备，输入签名用 Apple ID。
5. 在设备上进入「设置 → 通用 → VPN 与设备管理」，信任签名用 Apple ID；再进入「设置 → 隐私与安全性 → 开发者模式」，打开后重启。
6. 打开 AltStore，在 My Apps 里能看到 "Expires in 7 DAYS"。

**AltStore 的最新版要求 iOS 17.4 以上**。iPhone 13（iOS 26.5）装的是最新版；iPad Air 5（iPadOS 16.6.1）按 AltServer 的提示装了兼容的 AltStore 2.2.2，My Apps 顶部会显示 "Unsupported Updates Available"，不用理会。

## 续签：每 7 天内做一次

签名 7 天过期，过期后 AltStore 和侧载的 App 都打不开。AltServer 不开机自启，由工程师每 7 天内手动续签一次，建议每 5–6 天做一次：

1. 在开发机上**以管理员身份**打开 AltServer（AltStore 文档要求这样运行；不提权能不能续签没测过）。Clash 开着也可以。
2. iPhone、iPad 和开发机连在同一个 Wi-Fi 上，不用插线。
3. 在每台设备上打开 AltStore → My Apps → Refresh All。

条件就这三条：开发机上 AltServer 在运行，设备和开发机在同一个 Wi-Fi 下，签名还没过期。2026-12-08（北京时间）在两台测试机上实测：拔掉数据线、开着 Clash，点 Refresh All，两台都成功，AltServer 的 51154 端口收到了两台设备经 Wi-Fi 发来的连接。

关于 Clash 只实测过两次：第一次安装时开着，登录失败；续签时开着，成功。重新安装、换新设备这类要重新登录签名 Apple ID 的操作，先关掉 Clash 再做。

已经过期的话，AltStore 文档的做法是：插线，用 AltServer 再装一次 AltStore，**不要先删掉 App**，这样数据都还在（还没实际遇到过）。
