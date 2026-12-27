# iOS 开发：编译、侧载、续签、日志（#79、#80）

只供工程师使用。iOS 版不加入付费开发者计划，改用免费 Apple ID 签名，在 Windows 上用 AltStore 侧载（ADR-0004）。本篇记录在真机上走通的做法。

## 代码在哪

| 部分 | 位置 | 说明 |
|---|---|---|
| iOS 工程描述 | `ios/project.yml` | XcodeGen 的描述文件。Xcode 工程不进仓库，构建机上现生成 |
| 主 App | `ios/App/` | 首页、设置页（密钥存钥匙串）、副屏（WKWebView）、Swift 宿主（代发请求边收边转、写文字记录、读设置）、日志页 |
| 采集工具 | `ios/Broadcast/` | iPhone 上的采集工具，用屏幕广播上传扩展（Broadcast Upload Extension）实现。现在是检查点 2i 的工具（#83）：两路声音分开量电平，写成「电平报告」，不存声音；做法见 `checkpoints/02i-屏幕广播电平/` |
| 录音识别 | `ios/Listen/`、`ios/App/SherpaModels.swift`、`ios/App/ListenSession.swift` | 两路录音进 iOS 版 sherpa-onnx、转写交给核心、跑完出报告（#85，检查点 3i）。`Listen/` 是不碰设备的部分，有 Swift 单元测试；模型和录音怎么进安装包见 `docs/语音识别.md`「iPad」 |
| 直播 | `ios/App/LiveSession.swift`、`ios/Listen/Capture*.swift` | 直播间开播（#88）：等电脑上的采集工具经数据线连来，两路声音进识别，报采集指示。怎么用、怎么验见 `docs/采集.md`；`Capture*.swift` 有 Swift 单元测试，收连接的那个在构建机上真的连一遍 |
| 识别资源 | `dist/ipad-asr/`（`npm run build:ipad-asr` 生成） | 模型、分好的热词、断句规矩、合成语音的两路录音；`SherpaOnnxC.xcframework` 由流水线下载到 `ios/Frameworks/`。都不进仓库 |
| 两边共用 | `ios/Shared/` | 日志、读签名到期时间、电平报告的存放和读写 |
| 网页那一侧 | `src/ipad/` | 核心包里的副屏通道、和 Swift 外壳的消息约定（`bridge.ts`）、假后端、「安装」标签 |
| Swift 单元测试 | `ios/Package.swift`、`ios/Tests/` | 不碰设备的纯计算（现在是电平报告的量法 `LevelMeter.swift`、设置页拼给核心的配置和副屏用不用假后端 `CoreSettings.swift`、录音识别的 `Listen/`），构建机上 `swift test` 跑 |
| 本机替身服务器 | `tools/stand-in.ts` | `npm run stand-in`：冒充 DeepSeek 和法睿，iPad 回放剧本不花钱（见「回放文字剧本」） |
| 流水线 | `.github/workflows/ios.yml` | macOS 构建机先跑 Swift 单元测试，再编出不签名的 `.ipa` |

`npm run check` 不碰 `ios/`，在 Windows 上照样跑。Windows 上编不了 Swift，Swift 只在构建机上编译、测试（见下面「触发编译」）。

**Swift 单元测试只测纯计算**：格式解析、采样换算、统计这类不碰 UIKit、ReplayKit、钥匙串、网络的代码。写这类代码时放进单独的文件，加到 `ios/Package.swift` 的 `sources` 里，在 `ios/Tests/` 下写测试，手工造输入（例如 `LevelMeterTests` 造各种格式的声音缓冲）。它守得住格式、大小端、换算这类算错的地方，守不住系统接口用错：#83 里取声音缓冲的两次调用参数不一致，是审查看出来的；把它放回去，手工造的缓冲照样读得出，测试不红（造的缓冲是一整块对齐的内存，真机送来的不一定）。接口怎么调，照苹果文档写、靠审查和真机。屏幕广播、识别、代发网络请求、钥匙串仍只在真机上验，靠报告和日志排查。

**核心在 iPadOS 16 的 WebView 里跑**，那里的浏览器接口跟 Safari 16 一样，比电脑上的 Node 少。例如 `AbortSignal.any` 要到 Safari 17.4 才有：#80 第一次装上时，每次请求都报 `AbortSignal.any is not a function`，而电脑上的测试全过。现在核心改用 `src/abort.ts` 的 `anySignal`，lint 不许再用 `AbortSignal.any`。`test/ipad-app.test.ts` 的 `NEWER_THAN_SAFARI_16` 列着 Safari 16.0 以后才有的接口，测试拿掉它们再跑整段剧本；核心里用新的浏览器接口之前，先查它从 Safari 哪一版开始有，16.0 以后的加进这张表。不光是新函数，新的用法也算：#97 里 `for await (const bytes of response.body)` 在 iPad 上报 `undefined is not a function`（`ReadableStream` 的异步遍历 Safari 27 才有），流式返回改用 `getReader()` 逐块读。现成的兼容检查（eslint-plugin-compat 7.0.2）试过，这些接口它一个都不报，所以没用。

**改了 App 自己的页面（SwiftUI），用模拟器截图看**：`gh workflow run ios.yml --ref <分支> -f screenshots=true`，跑完在这次运行的 Artifacts 里下载 `screenshots-<构建号>`（云端的代理下不了时，用 `gh api` 取草稿 Release `ios-screenshots` 的附件），有首页、设置、工程师工具、直播副屏、练习各一张，浅色深色各一套，iPad 横放。

**要看副屏在一次连麦里怎么变**：`npm run demo:screen` 照真实节奏演一遍「劳动-口头辞退」，写进 `dist/demo-screen/`，浏览器打开就放，不联网不花钱。

**改了副屏的样式或标签，先在电脑上截图看一眼**，再去编译、装 iPad：`npm run preview:screen -- <输出.html>` 生成静态副屏，用无头 Edge 截图（`msedge --headless=new --screenshot=<png> --window-size=1600,900 file:///<输出.html>`）。不带参数时「安装」标签应当看不见；加 `--install 30` 看签名还剩 30 小时的提醒。#80 里「安装」标签正常时也一直显示，测试只查网页源码，没查出来，装上 iPad 才看到。

## 触发编译

改了 `ios/` 的票编两次：合并前在分支上编一次，确认编得过、测试全过；合并后从 `main` 编一次并发布。编不过的代码不进 `main`。

1. **合并前**：把分支推上去，在分支上编，不发布：

   ```
   git push -u origin <分支>
   gh workflow run ios.yml --ref <分支>
   gh run watch
   ```

   编过再合并；合并后删掉远端分支（`git push origin --delete <分支>`）。
2. **合并后**：`main` 推上去后从 `main` 编，并发布到 Release（覆盖 `ios-latest`），iPhone、iPad 从那里下载安装。代理不用先问，编完告诉人构建号：

   ```
   gh workflow run ios.yml -f release=true
   gh run watch
   ```

   在 GitHub 仓库页也能触发：Actions → 「iOS 安装包」→ Run workflow，勾上「发布到 Release（覆盖 ios-latest）」。
3. 跑完大约 3 分钟（排队等 macOS 构建机时更久）。排队超过 15 分钟还没开始编（`gh run view <运行号>` 里 job 仍是 queued），`gh run cancel <运行号>` 后照原样重排一次，等新的运行号；重排后又排 15 分钟还没开始，去 githubstatus.com 看 Actions 是不是出了故障，再告诉人（#77 里一次排了 47 分钟，代理一直在 `gh run watch` 上等）。每次的安装包都在这次运行页底部的 Artifacts 里（`LegalLive-<构建号>`，下载下来是一个 zip，里面是 `.ipa`）；勾了发布的，Release 上的 `ios-latest` 换成这一次的 `LegalLive.ipa`。
4. 构建号就是流水线的运行次数，每次自动加一。「工程师工具」的「版本」一行会显示构建号，用它对上是哪一次编的。

安装包谁都能下载，所以包里不能有密钥。流水线在打包后会检查一遍：包里有本机配置文件、或者有像密钥的串，就直接失败。

## 装上本 App

前提：设备已按下面「第一次装到一台设备」装好 AltStore，并信任过签名用 Apple ID。

1. 下载 `ios-latest` 里的 `LegalLive.ipa`，存进 iPad 的「文件」App。识别模型随包带上以后（#85），安装包约 280 MB，在 iPad 上用 Safari 打开 Release 页常常下不动；可以在开发机上用 `gh release download ios-latest -p LegalLive.ipa` 下载，再传到 iPad。
2. 开发机上以管理员身份打开 AltServer，设备和开发机连同一个 Wi-Fi。
3. 在 iPad 上打开 AltStore → My Apps → 左上角「+」，选刚下载的 `LegalLive.ipa`。
4. AltStore 问要不要保留 App 扩展时，选保留：采集工具就是这个扩展。每个扩展要多占一个 App ID，免费账号每 7 天最多注册 10 个。
5. 装好后，My Apps 里能看到「法律直播」和它的到期天数。

更新版本：下载新的 `.ipa`，照第 3 步再装一次，数据保留，钥匙串里的密钥也还在。

**AltStore 报 `AltServer.ServerError 2003: AltServer could not find this device`**：AltServer 在 Wi-Fi 上找不到这台设备（#82：当时 AltServer 已经开了大半天，服务都在运行）。用数据线把设备连到开发机，解锁后再点一次「+」就装上了。

**App 和扩展的显示名（`Info.plist` 的 `CFBundleDisplayName`）只能用 ASCII**。AltStore 拿它去给苹果注册 App ID；带中文时安装失败，AltStore 的 Error Log 里写着 `AltStore.AppleDeveloperError 3009: The name " " contains invalid characters`（#80 第一次安装）。所以 `Info.plist` 里写英文名，中文名放进 `ios/App/zh-Hans.lproj/InfoPlist.strings`（扩展的放在 `ios/Broadcast/` 下同名文件），中文系统的桌面和屏幕广播选单上照样显示中文。流水线打包后会检查这一点。

**包里的文件名也只用 ASCII**。剧本原样放进包里时，中文文件名让 AltStore 解包写盘失败，报 `NSCocoaErrorDomain 512: An unknown error occured while writing to disk`（#80 第二次安装；去掉中文文件名后第三次就装上了）。现在 `npm run build:ipad` 把剧本合成一个 `scenarios.json`；流水线打包后也会检查，包里有非 ASCII 的文件名就失败。

## 7 天过期

本 App 和 AltStore 一样，签名 7 天过期，过期后打不开，续签做法见下面「续签」。App 首页「安装」一行写着签名还剩几天。剩 2 天以内时，那一行会提示续签，副屏状态指示也会多出黄色的「安装」标签，写明还剩多久；续签后再打开副屏，标签就会消失。

## 设置：填密钥、选后端（#81）

首页右上角的齿轮 →「设置」。iOS 版只有按量的大模型接口（DeepSeek，模型可换），不提供订阅后端（ADR-0003）。

- **演示模式**（假后端）：默认打开。大模型后端、法规检索、政府网站搜索都指向一个不存在的地址（`src/ipad/fake-backend.ts`），转写照常上屏，检索指示变红、报「大模型后端出错」并写明原因，不花钱。这一项只管回放剧本；「工程师工具」里的「录音识别」不管它怎么选都用假后端（`ScreenPurpose`，见 `docs/语音识别.md`「在 iPad 上跑」）。
- **DeepSeek 密钥、模型、地址**：模型空着用 `deepseek-flash`；地址空着用官方地址。
- **法睿 API Key、地址**：地址空着用官方地址。
- 点「保存」。密钥存进钥匙串（只在这台设备上，不随备份去别的设备），别的几项存在 App 的偏好设置里；下次打开副屏起作用。首页「分析」一行写着是不是演示模式、还缺哪个密钥，不写密钥本身。

密钥不进安装包（流水线打包后检查）、不进仓库、不进日志：日志只记「设置已保存」和后端的主机名，代发请求出错时只记主机名。副屏网页向外壳要配置（`readConfig`），外壳从钥匙串读出来只送进网页。设置里缺密钥时核心不起来，日志里有一行「核心没起来：设置：缺少 …」，指名缺哪一项。

## 回放文字剧本

首页「练习」下面列出了 `scenarios/` 里的全部剧本，点一个进入副屏，转写会按剧本里的时间上屏，后端用设置里选的。网络请求由 Swift 代发（WebView 直连会被跨域限制挡住），返回体收到一段转一段，结论边写边出。「切到下一位」在副屏右下角，「重新查」在结论那块的右上角，点一下就行。

**用本机替身服务器回放（不花钱）**：验真实后端那条链路（代发、流式、文字记录），又不调法睿和 DeepSeek。

1. 开发机上跑 `npm run stand-in`（`tools/stand-in.ts`）。它冒充 DeepSeek 和法睿：法规检索、政府网站搜索原样回放 `tools/fixtures/` 里的真实录制，大模型不管什么剧本都回同一份问题总结和结论，结论隔 0.2 秒送一小块。它打印开发机的几个局域网地址，如 `http://192.168.1.5:8787`。Windows 第一次弹防火墙提示时允许 Node 在专用网络上通信。
2. iPad 和开发机连同一个 Wi-Fi。设置里关掉「演示模式」，DeepSeek 地址和法睿地址都填打印出来的、和 iPad 同一网段的那个地址，两个密钥随便填（不能空），保存。第一次连时 iPadOS 会问「允许查找本地网络上的设备」，选允许。
3. 回放一段剧本：问题总结和追问、法规原文、结论依次出现，结论一段一段长出来；替身服务器的窗口里每个请求打一行路径。
4. 点「重新查」：法规原文和结论重来，问题总结不变（替身服务器的窗口里多出法规检索和大模型请求）。点「切到下一位」：副屏清空，上一位的文字记录写进「文件」App（见下）。

电脑上 `test/ipad-app.test.ts` 用同一个替身服务器、照 Swift 的做法代发，跑同样的验收；真机上要人看的见下面「真机上要人验的」。

**用真实后端回放**：先在同一个构建上做完下面「真机上要人验的」第 2 条（替身服务器回放），通过了再填真密钥。替身回放走的是同一条代发和流式读取，不花钱；#82 跳过它直接真跑，每轮都报 `undefined is not a function`（#97），替身回放本来能先查出来。设置里填真密钥、地址空着。会花法睿积分和 DeepSeek 的钱，开跑前先读 `docs/评测.md` 的「成本」一节，问过律师（#77：真实回放在单独的人工票里）。

## 文字记录在哪

点「切到下一位」时，上一位连麦者（这一位连麦者一句没说时不写）的文字记录写进 App 的「文稿」目录：「文件」App →「我的 iPad」→「法律直播」→ `records` → 一场直播一个文件夹 → 一位连麦者一份 `.md`。点开就能看，也能分享、拷走。核心写出一份时，日志里有一行「文字记录：records/…」。

最后一位不用点「切到下一位」也会写出（#94）。和电脑版收尾一样，这一位一句没说时不写：

- **关掉副屏**：外壳先请网页里的核心收尾（`legalLiveBridge.end`，约定见 `src/ipad/bridge.ts`），等这一位的文字记录写完再拆 WebView。最多等 5 秒，超时照样关，日志里有一行「关掉副屏：收尾等了 5 秒网页没回话…」。
- **App 退到后台**：同样收尾一次，并向系统要一点后台时间等记录写完。收完副屏清空，核心重新起来，算新的一场（新的文件夹，和电脑版重启后一样）；回到前台后，下一个转写片段从新的一位开始。收尾时新的一场还没起来，这期间喂进的转写片段等它起来再进，不丢。律师中途切出去回条消息再回来，这一位会分成两份记录，在两个文件夹里。
- 退到后台后，WebView 的网页进程可能很快被系统挂起，收尾要等回到前台才做完。这种情况 5 秒后日志里有一行「进入后台：收尾等了 5 秒网页没回话…」，记录在回到前台后才写出，在后台被杀就会丢。
- **App 被直接杀掉**（上划关掉、系统回收内存）：iOS 不给可靠的时机，**当前这一位会丢**。一般先退到后台才被杀，这时进后台的那次收尾已经把这一位写出了；在前台时被杀才会丢。

## 不自动锁屏

App 在前台时不自动锁屏（`isIdleTimerDisabled`），副屏不会在直播中黑掉；退到后台或分屏里的另一个 App 在前台时，照系统的自动锁定走。

## 真机上要人验的

这些只能在 iPad 上看，电脑上的测试碰不到。新版装上后，工程师照着做一遍，结果写进票里：

1. **设置和钥匙串**：填好密钥保存，退出 App（上划杀掉）再打开，设置页里密钥还在（显示成圆点）、首页「分析」一行写着「密钥已填好」。
2. **替身服务器回放**：照上面「用本机替身服务器回放」做，三段依次上屏、结论边写边出；连不上时日志里有「代发请求没成：<主机名>」，写明原因（如果原因是 App Transport Security 不让走 http，记下来，要改 `ios/project.yml` 的放行规则）。
3. **两个大按钮**：「重新查」只重来法规原文和结论；「切到下一位」清空副屏。
4. **文字记录**：在「文件」App 里按上面的路径找到这一场的文件夹和那份 `.md`，打开能看到对话原文和结论。
5. **关副屏、退后台时写出最后一位**（#94）：回放一段剧本，等转写上屏后不点「切到下一位」，直接点左上角返回关掉副屏；「文件」App 里能看到这一位的记录，日志里「文字记录：records/…」在「关掉副屏」之前。再开一段回放，上屏后按主屏幕键退到后台，等 10 秒再回来：副屏是空的，这一位的记录已经写出。看日志：「文字记录：records/…」要在「App 进入后台，请核心收尾」之后几秒内，且没有「收尾等了 5 秒」那一行，才算在后台写出；有那一行就说明网页进程在后台被挂起了，把日志贴进票里。直接上划杀掉 App 时当前这一位会丢，这是已知的，不算失败。
6. **不锁屏**：把「设置 → 显示与亮度 → 自动锁定」调成 30 秒，开着副屏放 1 分钟，屏幕不暗不锁。
7. **密钥不进日志**：首页 → 设置 → 工程师工具 →「日志」→「导出」，在导出的文本里搜填进去的密钥，搜不到。

## 日志

主 App 和采集工具各写一份日志，内容包括启动、版本、签名到期时间、副屏网页的日志和出的错，以及代发请求失败时的主机名。日志里不记密钥、请求内容和转写原文。

- **查看**：首页 → 设置 → 工程师工具 →「日志」，两份日志按时间合在一起显示。顶部一行写明日志放在哪：App Group 能用时，两份在共用目录里；用不了时，各写各的目录，这一页只看得到主 App 的日志。
- **导出**：日志页右上角「导出」，会生成一个文本文件，可以存到「文件」App，或者用微信、邮件发出去。
- **采集工具的日志**：「工程师工具」里点「开始采集」、在系统确认框里点「开始直播」，采集工具记下启动和电平报告的文件名；停掉广播时记一行停止。回到日志页点「刷新」，能看到标着 `[采集工具]` 的行。电平报告本身在「工程师工具」的「电平报告」里看、导出（#83）。

## 签名用 Apple ID

签名专门用一个 Apple ID，只做两件事：AltServer 用它签名安装和续签，用它登录苹果开发者服务。它不是律师的主账号，测试机上也不登录它。账号和密码不进仓库，也不进聊天记录，由工程师自己保管。它开了两步验证，第一次在 AltServer 里登录时要输验证码。

## 续签在哪台电脑

续签在**工程师的开发机**（Windows）上做，不在直播间那台 Windows 上。直播间那台电脑不装 iTunes、iCloud 和 AltServer。

开发机上要装的东西：

| 东西 | 来源 | 说明 |
|---|---|---|
| iTunes | winget 的 `Apple.iTunes`（苹果官网安装包） | 不用 Microsoft Store 版；安装位置可以自选 |
| iCloud | winget 的 `Apple.iCloud`（AltStore 文档给的 2020 年官网旧版） | 不用 Microsoft Store 版。装在 `Common Files\Apple\Internet Services`，位置固定，AltServer 从这里取登录用的组件 |
| Apple Mobile Device Support | iTunes 安装包里带的 | 认设备的驱动和服务，装在 `Common Files\Apple` 下，位置固定 |
| AltServer | winget 的 `RileyTestut.AltServer` | 安装位置可以自选 |

装的时候踩过的坑：

- **iCloud 要以管理员身份装**。静默安装没提权时报 MSI 1603，日志里写的是 "You do not have sufficient privileges"，跟系统版本无关。
- **静默安装 iTunes 不会带上 Apple Mobile Device Support**，AltServer 因此认不出设备。用 `iTunes64Setup.exe /extract <目录>` 解出 `AppleMobileDeviceSupport64.msi`，另外装一次。
- **装了 Microsoft Store 版的 Apple Music（或 Apple TV、Apple 设备）以后，iTunes 只显示播客**，找不到设备页，也就打不开「通过 Wi-Fi 同步」。要先卸掉这些 App。
- **防火墙要放行 AltServer**。Wi-Fi 被 Windows 标成公用网络、或者 Windows 没弹窗问时，要给 `AltServer.exe` 手动加一条入站放行规则。Bonjour 安装时自己会放行。
- iTunes 默认把整台设备备份到系统盘的 `%APPDATA%\Apple Computer\MobileSync\Backup`，iPad 的备份有几十 GB。系统盘空间不够时，把这个目录链到别的盘。

## 第一次装到一台设备

1. 设备用数据线连开发机，解锁，在设备上点「信任」。
2. 打开 iTunes，进设备页的「摘要」，在「选项」里勾「通过 Wi-Fi 与此 iPhone/iPad 同步」，取消「连接时自动同步」（否则每次连上都往电脑备份），点「应用」。第一次连 iPad 时，iTunes 会先走一遍新设备的欢迎页和许可协议，选「设置为新 iPad」，**不要选从备份恢复**。
3. **关掉代理软件的 TUN（虚拟网卡）模式和系统代理**。开着时，第一次登录报了 "The provided anisette data is invalid"。
4. 以管理员身份打开 AltServer，点托盘图标 → Install AltStore → 选设备，输入签名用 Apple ID。
5. 在设备上进入「设置 → 通用 → VPN 与设备管理」，信任签名用 Apple ID；再进入「设置 → 隐私与安全性 → 开发者模式」，打开后重启。
6. 打开 AltStore，在 My Apps 里能看到 "Expires in 7 DAYS"。

**AltStore 的最新版要求 iOS 17.4 以上**。系统更旧的设备（如 iPadOS 16 的 iPad），AltServer 会提示改装兼容的 AltStore 2.2.2，照提示装就行；My Apps 顶部会显示 "Unsupported Updates Available"，不用理会。

## 续签：每 7 天内做一次

签名 7 天过期，过期后 AltStore 和侧载的 App 都打不开。AltServer 不开机自启，由工程师每 7 天内手动续签一次，建议每 5–6 天做一次：

1. 在开发机上**以管理员身份**打开 AltServer（AltStore 文档要求这样运行；不提权能不能续签没测过）。代理开着也可以。
2. iPhone、iPad 和开发机连在同一个 Wi-Fi 上，不用插线。
3. 在每台设备上打开 AltStore → My Apps → Refresh All。

条件就这三条：开发机上 AltServer 在运行，设备和开发机在同一个 Wi-Fi 下，签名还没过期。2026-12-08（北京时间）在两台测试机上实测：拔掉数据线、开着代理，点 Refresh All，两台都成功，AltServer 收到了两台设备经 Wi-Fi 发来的连接。

关于代理只实测过两次：第一次安装时开着 TUN 模式，登录失败；续签时开着，成功。重新安装、换新设备这类要重新登录签名 Apple ID 的操作，先关掉代理再做。

已经过期的话，AltStore 文档的做法是：插线，用 AltServer 再装一次 AltStore，**不要先删掉 App**，这样数据都还在（还没实际遇到过）。
