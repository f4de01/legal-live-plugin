# 在律师的 Mac 上部署并做第一次实机测试

这份文档给两类读者：到场的人，和在律师的 Mac 上替他执行命令的编程代理（Codex）。标着 **【人】** 的步骤只能由人做：要输入密钥、点系统授权、连麦、用耳朵听。其余步骤由 Codex 做，做完一步核对一步，核对不过就停下来告诉人，不要跳过。

这一次要达到三件事：

1. 系统在 Mac 上装好，能跑。
2. 检查点 1（#12）有了结论：连麦者的声音能不能采到，是哪个进程发出的。
3. 带回 Mac 采集小工具（#13）要用的东西。

Mac 上的实时两路采集（`npm run live`）还没有，要等 #13 根据这次的报告写出来，再来一次做第二阶段，见文末。

## 开工前【人】

1. 确认 Mac 是 macOS 14.2 以上（苹果菜单 → 关于本机）。插上电源，连上网。
2. **把仓库弄到 Mac 上。** 仓库是私有的，两种办法任选一种：
   - **推荐，用 git**：二阶段要拉新代码。在「终端」里运行 `git --version`，第一次会提示安装「命令行开发者工具」，点安装，等几分钟。然后用有仓库权限的 GitHub 账号克隆：

     ```
     cd ~ && git clone https://github.com/f4de01/legal-live-plugin.git 法律直播
     ```

     要密码时，填 GitHub 的 Personal Access Token，不是登录密码。
   - **用 U 盘**：在工程师电脑上把仓库拷出来。不要拷 `node_modules/`、`models/`、`records/`，**也不要拷 `config.local.json`**，那是工程师的密钥。
3. 在仓库目录里启动 Codex，对它说：

   > 照 docs/Mac部署.md 做，从「Codex 的规矩」开始。标【人】的步骤停下来等我。

## Codex 的规矩

- **不改代码，不提交，不推送。** 只运行这里写的命令，只新建这里写到的文件。
- **不看、不打印密钥。** 不要 `cat`、`grep`、打开 `config.local.json`，也不要把它的内容放进输出或总结。要知道配置对不对，就跑 `npm run config:check`。
- **花钱的命令不经人点头一律不跑**：
  - `npm run replay`、`npm run eval`、`npm run probe:law-search`、`npm run probe:gov-search` 会扣法睿积分或花 DeepSeek 的钱。
  - `npm run listen` 只能用下面「本机识别」那一步的假后端配置跑。
- **不用 sudo。** 要管理员密码的，停下来请人做。
- **采集验证脚本只能由人在系统自带的「终端」里运行。** 它要弹系统授权框，还要人连麦、按回车。在别的终端里运行可能不弹授权框，录到全静音。Codex 不要运行它。
- 记时间一律用这台 Mac 的本地时间。
- 每一步做完，把关键输出记进 `records/上门记录.md`，格式见文末「交回什么」。`records/` 不进仓库。

## 第一部分：配置（Codex）

### 1. 检查系统

```
sw_vers -productVersion
uname -m
```

- 版本要 14.2 以上，否则停下：按进程采集音频要 14.2。
- `uname -m` 是 `arm64` 表示苹果芯片，`x86_64` 表示 Intel。两个都记下。

### 2. Node.js

```
node -v
```

要 v22 以上。没有或版本太低时，停下来请**【人】**装：到 https://nodejs.org 下载 LTS 版的 macOS 安装包（.pkg），双击安装，要输入电脑密码。装好后新开一个终端窗口，再查一次 `node -v`。

### 3. 装依赖

```
npm install
ls node_modules | grep sherpa-onnx
```

第二行的输出里要有 `sherpa-onnx-darwin-arm64`（Intel 的 Mac 是 `sherpa-onnx-darwin-x64`）。这是本机语音识别的程序。没有就停下，把 `npm install` 的报错记下来。

### 4. 配置文件

```
[ -f config.local.json ] || cp config.example.json config.local.json
```

已经有 `config.local.json` 时不要覆盖。

### 5. 填密钥【人】

先定用谁的账号：#14 要求订阅后端只能用律师本人的账号。最好让律师登录他自己的账号。

- **法睿**：在系统「终端」里，到仓库目录运行 `bash scripts/setup-farui.sh`。
  - 向导会打开法睿站点，一步步说明怎么创建 API Key；粘贴时屏幕上不显示。
  - 最后它问「现在真调一次法规检索验证吗？」，答 y 会扣 10 积分，能确认 Key 真的可用。建议答 y。
- **DeepSeek**：
  1. 在 https://platform.deepseek.com 登录，创建 API Key。
  2. 用「文本编辑」打开仓库里的 `config.local.json`，把 `"在这里填 DeepSeek 的 API 密钥"` 换成这个 Key，引号要保留，保存。
  3. 确认账户里有余额。

填完告诉 Codex 继续。

### 6. 检查配置（Codex）

```
npm run config:check
```

不能有关于密钥、`asr` 的警告。关于 `capture` 的警告可以忽略：`capture.processName` 现在是 Windows 的值，Mac 的要等检查点 1 的结果。

### 7. 语音识别模型

```
npm run asr:models
ls models
```

两个模型共约 260 MB，下载要几分钟。`ls models` 要列出 `sherpa-onnx-streaming-zipformer-zh-int8-2025-06-30` 和 `sherpa-onnx-x-asr-zipformer-transducer-zh-en-punct-int8-2026-06-03` 两个目录。`config.local.json` 里的 `asr` 一段是从 `config.example.json` 抄来的，不用改。

### 8. 本机自检

```
npm run check
```

这一步不联网，不花钱：类型检查、lint、测试、冒烟检查。C# 那一项只在 Windows 上跑，Mac 上会跳过。要全部通过。

## 第二部分：实机测试

### 9. 连外部服务的速度（Codex，不花钱）

```
npm run self-check -- --times 5 --save 律师Mac
```

- DeepSeek 和法睿各连 5 次，打印每次耗时和汇总，结果另存在 `records/自检/` 里。不扣法睿积分。
- 有失败或很慢（几秒以上）时，查这台 Mac 有没有开代理软件：#27 在工程师的电脑上就是代理让 DeepSeek 时断时续。把代理软件的名字和模式记下来，告诉人；开播时 `deepseek.com` 要走直连或稳定的节点。

### 10. 本机识别（Codex 准备，人看副屏；不花钱）

在律师的 Mac 上验证语音识别能跑、跑得多快。用 macOS 自带的语音合成造两段录音，后端指向本机不存在的地址，这样不花钱、不扣积分。

1. 找中文语音：

   ```
   say -v '?' | grep zh_CN
   ```

   一般有 `Tingting`。一个都没有时，跳过这一步，在记录里写明。

2. 造录音（把 `Tingting` 换成上一步查到的名字）：

   ```
   mkdir -p records/识别测试 && cd records/识别测试
   say -v Tingting -o caller.aiff "律师您好，我在苏州一家工厂上班，干了三年，上个月老板口头通知我明天不用来了。这种情况我能要赔偿吗？"
   say -v Tingting -o lawyer.aiff "你和工厂签过书面劳动合同吗？工资是怎么发的？"
   afconvert -f WAVE -d LEI16@16000 -c 1 caller.aiff caller.wav
   afconvert -f WAVE -d LEI16@16000 -c 1 lawyer.aiff lawyer.wav
   cd ../..
   ```

3. 做一份假后端的配置：从示例抄，不碰真密钥。

   ```
   node -e "const c=require('./config.example.json');c.backends.deepseek.baseUrl='http://127.0.0.1:9';c.backends.farui.endpoint='http://127.0.0.1:9';require('fs').writeFileSync('config.nocost.json',JSON.stringify(c,null,2))"
   ```

4. 跑：

   ```
   (sleep 45; echo q) | LEGAL_LIVE_CONFIG=config.nocost.json npm run listen -- --caller records/识别测试/caller.wav --lawyer records/识别测试/lawyer.wav --out records/识别测试/识别结果.txt
   ```

   放完录音后副屏会一直开着，等标准输入里的 `q`。前面那段 `(sleep 45; echo q)` 让它 45 秒后自己退出，免得 Codex 卡住。

**【人】在这 45 秒里看浏览器自动打开的副屏**：

- 两路都出字，说话人标得对。
- 检索指示报「大模型后端出错」之类是正常的，因为后端是假的。

**Codex 记下**：终端最后打印的识别延迟、处理器占用，以及 `识别结果.txt` 的内容。然后删掉录音和假配置：

```
rm -f records/识别测试/*.aiff records/识别测试/*.wav config.nocost.json
```

### 11. 检查点 1：采集验证【人】

这一步决定整个方案能不能在 Mac 上走下去。严格照 `checkpoints/01-采集验证/README.md` 的「上门清单」做：

- 发给连麦者的话
- 开播前
- 量底噪
- 连麦后跑第二段
- 人耳确认
- 收尾删录音

脚本在系统自带的「终端」里运行：

```
bash checkpoints/01-采集验证/verify-capture.sh
```

跑完后：

1. 把桌面上 `采集验证-<时间>/` 里的 `report.txt` 和 `audiotee.log` 拷到 `records/检查点1/`。
2. **删掉桌面上整个结果目录**，里面的 wav 是连麦者的声音。然后清空废纸篓。
3. 告诉 Codex 人耳确认的结果：
   - 律师的耳机里能不能正常听到连麦者
   - 直播间里能不能听到律师
   - wav 里是不是连麦者的声音

Codex 读 `records/检查点1/report.txt`，在上门记录里写明以下几项：

- 结论那几行
- 出声的进程：名字、PID、父子关系
- 它没连麦时的峰值和每秒峰值
- 开播软件和它的版本、直播平台
- 默认输入设备和所有输入设备名

**报告结论是「不通过」，或者连麦根本不在这台 Mac 上发生时**，后面的都不用做了，把报告带回来：整体方案要重谈。

### 12. 花钱的检查（只在人同意后做）

法睿基础版每月 8,000 积分，每次法规检索扣 10 积分。

| 命令 | 验证什么 | 花费 |
| --- | --- | --- |
| `npm run probe:law-search` | 法睿的 Key 能用。第 5 步向导里答过 y 的，可以不再跑 | 10 积分 |
| `npm run replay -- scenarios/劳动-口头辞退.txt` | 副屏在 Mac 上完整走一遍：问题总结和追问、法规原文、结论。退出时打印三段耗时 | 约 300 积分，外加少量 DeepSeek 费用 |

- 跑 replay 前先问律师积分够不够，同意了再跑。
- **不要跑 `npm run eval`。**
- replay 的副屏开着时，可以让律师看看，问他读得清不清楚。

## 收尾

- `config.local.json` 留着，二阶段还要用。
- 确认本机除 `models/` 外没有音频文件：

  ```
  find ~/Desktop ~/Downloads . \( -name '*.wav' -o -name '*.aiff' -o -name '*.pcm' \) -not -path './models/*' -not -path './node_modules/*' 2>/dev/null
  ```

  要没有任何输出。有输出就逐个确认后删除。

## 交回什么

Codex 把 `records/上门记录.md` 写成下面这样，**不含任何密钥**。人把它和 `records/检查点1/`、`records/自检/` 一起发给工程师：

```
# 上门记录 <日期>

## 环境
- macOS 版本 / 芯片：
- Node 版本：
- 账号：法睿用的是谁的、DeepSeek 用的是谁的
- 代理软件：有没有，名字和模式

## 配置
- 第 3、6、7、8 步各自通过没有；没通过的贴报错

## 外部服务（第 9 步）
- DeepSeek、法睿的耗时汇总，有没有失败

## 本机识别（第 10 步）
- 两路是否出字、说话人对不对（人看的）
- 识别延迟、处理器占用
- 识别结果.txt 原文

## 检查点 1（第 11 步）
- 结论
- 出声的进程：名字、PID、父子关系、是不是主程序
- 它的底噪：峰值、每秒峰值
- 开播软件和版本、直播平台
- 默认输入设备、所有输入设备
- 人耳确认：耳机里听得到连麦者吗、直播间里听得到律师吗、wav 里是不是连麦者

## 花钱的检查（第 12 步）
- 跑了哪些、各自的结果；replay 的三段耗时表

## 遇到的问题
- 时间（本机时间）、现象、怎么处理的
```

## 之后：第二阶段

工程师拿到记录后：

1. 照检查点 1 的结果写 Mac 采集小工具（#13）。audiotee 只采单个进程，所以要直接采报告里那个出声的进程。
2. 由 GitHub 的 macOS 构建机编好。
3. 把第二阶段的步骤补进这份文档。

第二阶段到场时，大致是这样：

1. `git pull`、`npm install`，拿到编好的小工具；第一次运行时允许麦克风权限。
2. **验 #13**（约 15 分钟）：
   - 不连麦时，60 秒后出现「没声音」的提醒。
   - 连麦后两路实时出字，说话人标对，三段依次出现。
   - 耳机里照常听得到连麦者。
   - 浏览器里放视频，视频里的话不进连麦者一路。
3. **做 #14 第一版验收**：真实连麦，连续两小时。
   - 记下三段耗时，对照 3、5、8 秒。
   - 结论里的引用都带核对状态。
   - 两小时内不崩溃。
   - 直播画面里没有系统输出。
   - 结束后本机只留文字记录。
   - 向律师说明 AI 标识和订阅账号两件事。
   - 剧本评测整套约 5,500 积分，要律师同意才跑。

第二阶段至少留 3 小时，提前约好能陪两小时的连麦者。
