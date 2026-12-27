# 法律直播辅助

律师直播连麦时的实时辅助系统。规格见 GitHub Issue #1，术语见 `GLOSSARY.md`，决策见 `docs/adr/`。

## 准备

需要 Node.js 22 以上。

```
npm install
copy config.example.json config.local.json
```

律师的开播设备是 iPhone 和 Windows，iPad 作副屏（ADR-0003），iOS 版的规格见 GitHub Issue #77，侧载和续签见 `docs/iOS开发.md`。

在 `config.local.json` 里填好 DeepSeek 的密钥和法睿开放平台的 API Key。这个文件不进仓库。法睿的 API Key 用向导填：在 Git Bash 里跑 `bash scripts/setup-farui.sh`，它会打开法睿站点、说清楚点哪里，隐藏输入后写进 `config.local.json` 并检查一遍。`llm.backend` 和 `llm.model` 选大模型后端和模型，`lawSearch.backend` 选法律检索源，`govSearch.backend` 选政府网站搜索源、`govSearch.domains` 列出限定的政府网站域名（DeepSeek 搜索和大模型共用 DeepSeek 的密钥）。要用别处的配置文件，设环境变量 `LEGAL_LIVE_CONFIG`。

## 命令

| 命令 | 做什么 |
| --- | --- |
| `npm run replay -- scenarios/劳动-口头辞退.txt` | 回放一段剧本，自动打开副屏网页 |
| `npm run listen -- --caller 连麦者.wav --lawyer 律师.wav [--out 识别结果.txt]` | 两路录音按真实速度进本机语音识别，转写送进核心管线，副屏和回放一样；结束时打印识别延迟和处理器占用。要先 `npm run asr:models` 并在配置里加 `asr`，见 `docs/语音识别.md` |
| `npm run live [-- --no-open] [--port 0]` | 只在 Windows 上：一条命令起采集工具、本机语音识别、核心管线和副屏，连麦者一路采直播伴侣（配置 `capture.processName`）连子进程树播放的声音，律师一路采默认麦克风。小工具没编译或源码改过时自动编译；启动时顺带做开播前自检，外部依赖连不上或太慢时检索指示报提醒。供工程师开发测试，见 `docs/采集.md` |
| `npm run self-check [-- --times 5] [--save 代理开]` | 单独跑开播前自检（`live` 启动时也自动跑一遍）：DeepSeek 取模型列表、法睿发不带 Key 的空请求，每个依赖 3 次，打印每次耗时和汇总；`--save` 把输出另存到本机 `records/自检/`，文件名带上标签。不花钱、不扣法睿积分，结果记在 `docs/接口/连接失败.md`「开播前自检」 |
| `npm run live:selftest` | 只在 Windows 上：假开播软件念两句话，跑一遍真的 `npm run live`，查采集指示和连麦者的转写。不联网、不花钱，会放出约 15 秒合成语音。改了采集就跑 |
| `npm run ipad-link:selftest [-- --speak]` | 采集工具经数据线送给 iPad 这一段的自测：假的苹果设备服务和假 iPad，查接上、断开重连、被顶替。不联网、不花钱；`--speak` 另放两句合成语音。改了 `capture/windows/` 就跑，见 `docs/采集.md` |
| `npm run capture:build` | 用 Windows 自带的 C# 编译器编出采集工具 `capture/windows/bin/live-capture.exe`（不进仓库），不用装 SDK、不用 Docker |
| `npm run asr:models` | 下载语音识别的两个模型到 `models/`（不进仓库），已有的跳过 |
| `npm run asr:score -- <剧本> <识别结果>` | 对照剧本给识别结果打分：分说话人的错字率，热词表里法律术语认对几次 |
| `npm run asr:tts -- <剧本> <目录>` | 只在 Windows 上：用自带的中文语音把剧本合成两路录音（`caller.wav`、`lawyer.wav`），给 iPad 的录音识别带上，见 `docs/语音识别.md`「iPad」 |
| `npm run build:ipad-asr [-- --audio <目录>]` | 打给 iPad 用的识别资源：两个模型、按词表分好的热词、断句规矩、两路录音，写进 `dist/ipad-asr/`（不进仓库） |
| `npm run build:ipad` | 打给 iPad 用的核心包：核心按浏览器打成 `dist/ipad/core.js`，副屏网页放进 `dist/ipad/screen/`（不进仓库） |
| `npm run check` | 类型检查、lint、测试、冒烟检查、C# 工具编译检查（只在 Windows 上），最后检查本机配置（只警告）。`npm install` 会装上提交前的 hook，每次提交自动跑 |
| `npm test` | 核心管线的测试，用替身后端和替身检索，不联网 |
| `npm run smoke` | 冒烟检查：对着本机假冒的 DeepSeek 和通义法睿跑一遍回放命令，不联网；假法睿第一次故意出错，查回放不退出、检索指示报错后恢复 |
| `npm run preview:screen -- <输出.html> [--scroll 像素]` | 生成一份不连事件流的副屏静态网页，三段式输出、三种引用核对结果和出错的检索指示都在里面；`--scroll` 让结论那块往下滚。改副屏样式后用它看效果；截图用无头浏览器，如 `msedge --headless=new --screenshot=<png> --window-size=1600,1400 file:///<输出.html>` |
| `npm run demo:screen` | 照「劳动-口头辞退」的真实节奏演一遍副屏，写进 `dist/demo-screen/`（浅色、深色各一份），不联网、不花钱 |
| `npm run trigger:report -- scenarios/*.txt` | 逐句列出剧本里连麦者的每句话会不会触发重新总结和检索，只跑本机的触发规则，不调大模型 |
| `npm run config:check` | 读一遍本机配置，跟不上当前代码时打印警告、不报错 |
| `npm run probe:law-search [-- "检索问题"] [--raw] [--save]` | 用本机配置真调一次法规检索，列出每条法规的名称、条号、时效、效力级别。`--raw` 另外打印原始返回，`--save` 把原始返回录进 `tools/fixtures/`（冒烟检查回放它）。会联网扣积分，结果记在 `docs/接口/通义法睿.md` |
| `npm run probe:gov-search [-- "问题总结" --save]` | 用真实的 DeepSeek 搜索查几条带地名的实务问题，列出命中的主机名；`--save` 只查给的那句，照管线的请求（不带地域、条数相同）把请求和原始返回录进 `tools/fixtures/`，冒烟检查回放它。会联网计费，结果记在 `docs/接口/DeepSeek搜索.md` |
| `npm run tests:on-base [-- <基准>]` | 把当前的测试放到基准版本（默认 `main`）的代码上跑，列出新加却在旧代码上也通过的测试。审查用，见 `CODING_STANDARDS.md` |

剧本格式见 `scenarios/README.md`。

## 结构

- `src/pipeline/`：核心管线。输入转写片段，输出发给副屏的事件：问题总结和追问（`summarize.ts`）、地域（`region.ts`：识别出的所在地、地方规定的筛选、没识别出时问所在地）、法规原文（`statutes.ts`）、政府网站搜索结果、结论和引用核对（`conclude.ts`），触发规则（`trigger.ts`）决定哪句话值得重新总结和检索。外部依赖出错或超时（`timeout.ts`，默认各 15 秒，大模型按流式的每一块算）时副屏已有的内容不动，只有检索的状态指示变红写明原因，下一次调用成功就恢复（`status.ts`）；识别的指示由 `npm run listen`、`npm run live` 报（定稿模型出错时变红，这一句改用流式的字），采集的指示由 `npm run live` 报（`src/capture/`），回放和录音识别时显示「未接入」。行为测试都在这个接缝上做（`test/pipeline.test.ts`）；另有几条对照外部真值的测试：配置示例读得通（`test/config.test.ts`），剧本都读得通（`test/scenarios.test.ts`）。
- `src/host.ts`、`src/core.ts`：宿主和核心（ADR-0003）。核心对运行环境只要三件事：发网络请求（含流式返回）、写文字记录、读密钥和配置，收在宿主接口里；`core.ts` 经宿主读配置、建三个外部依赖、起核心管线、写文字记录。电脑上的宿主是 `src/cli/host.ts`（Node），iPad 上由 Swift 外壳实现。`npm run build:ipad` 把核心按浏览器打成 `dist/ipad/core.js`、副屏网页放进 `dist/ipad/screen/`（不进仓库）；核心引了 Node 独有的东西就打不出来。副屏收事件、发动作只经 `src/screen/transport.js`（电脑上连本机服务）；核心包里换成 `src/ipad/transport.ts`，页内直连核心，外壳把宿主放在 `globalThis.legalLiveHost`，核心起来后经 `globalThis.legalLive` 喂转写片段。`test/host.test.ts` 给核心包配假宿主跑剧本。
- `src/region.ts`：地域的类型和写法，核心管线和外部接口共用。外部接口（`src/llm/`、`src/law/`、`src/gov/`）不引 `src/pipeline/`，lint 会拦。
- `src/llm/`：大模型后端的可替换接口（`backend.ts`）和 DeepSeek 实现。
- `src/law/`：法律检索的可替换接口（`search.ts`）和通义法睿实现，接口细节见 `docs/接口/通义法睿.md`。
- `src/gov/`：政府网站搜索的可替换接口（`search.ts`）和 DeepSeek 搜索实现，接口细节和真实调用的结果见 `docs/接口/DeepSeek搜索.md`。
- `src/screen/`：副屏网页和本机服务，只负责把事件画出来，并把律师的两个动作（切到下一位、重新查）交给核心管线。两个动作的快捷键默认是 N 和 R，在配置页 `/settings`（回放时会打印地址）里改，存在配置文件旁边的 `keybindings.local.json`，不进仓库；副屏不用刷新就按新键生效（`keys.ts`）。网页的脚本是浏览器里的 ES 模块（`screen.js`、`settings.js`，按键写法规则在两边和 `keys.ts` 共用的 `key-rules.js`），开了 `// @ts-check`，tsc 和 eslint 都查；副屏收的事件按核心管线的 `ScreenEvent` 做类型检查。结论和依据两块何时换版在 `analysis.js`：律师正照着念的一版留到新的一版写完才整版换上。版面的依据写在 `index.html` 的样式开头。`test/screen.test.ts` 查网页用到的脚本本机服务都提供、发给核心的动作只有这两个，以及本机服务只收副屏网页自己发来的动作。
- `src/script/`：剧本解析。
- `src/record/`：文字记录，把每一次连麦写成本机的一份 Markdown，一场直播一个文件夹。
- `src/asr/`：本机语音识别（sherpa-onnx）。`recognizer.ts` 每路一个识别流，流式出临时片段、一句说完用非流式模型定稿；`hotwords.ts` 读热词表 `asr/热词-法律术语.txt` 并按模型词表分词；`score.ts` 打分。识别输出不确定，不进核心管线的测试，质量用录音打分，见 `docs/语音识别.md`、`docs/接口/sherpa-onnx.md`。
- `src/capture/`：实时采集。把采集工具当子进程跑，读它标准输出里的两路音频和状态（帧格式写在 `capture.ts` 开头），小工具退出、起不来或输出乱了时采集指示写明原因、两路补一段静音让说到一半的话定稿、过一会儿重启。测试用一个照帧格式写的 Node 替身（`test/capture.test.ts`、`test/fixtures/fake-capture.mjs`）。
- `capture/windows/`：Windows 采集工具（C#，只用 .NET Framework 4.x 自带的编译器）。`WindowsAudio.cs` 是按进程采集和麦克风，检查点 1W 的验证工具也编它；`LiveCapture.cs` 是工具本身：双击打开时两路送给 iPad（#88），被 `npm run live` 带起来时写标准输出；`UsbLink.cs` 经数据线连 iPad。
- `src/cli/session.ts`：回放、录音识别和实时采集共用的接线（Node 宿主上起核心、副屏、打印、采集和识别的状态指示）。`src/cli/listen.ts`：录音进识别的命令。`src/cli/live.ts`：实时采集的命令。
- `src/cli/replay.ts`：回放命令。副屏上的「切到下一位」「重新查」在回放时照样生效，文字记录写进配置的 `records.dir`（默认仓库根目录的 `records/`，不进仓库）。
- `tools/smoke.ts`：冒烟检查，假法睿和假 DeepSeek 搜索回放 `tools/fixtures/` 里录的真实返回。`tools/preview-screen.ts`：副屏预览。`tools/trigger-report.ts`：触发规则报告。`tools/tests-on-base.ts`：新测试在旧代码上跑。`tools/probe-gov-search.ts`：政府网站搜索的真实接口探测。`tools/config-check.ts`：本机配置检查。
