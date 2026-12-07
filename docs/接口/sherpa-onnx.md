# sherpa-onnx：本机语音识别

实现在 `src/asr/recognizer.ts`，用 npm 包 `sherpa-onnx-node`（2.0.3，自带 Windows、macOS、Linux 的预编译库，不用编译、不用 Docker）。包没有自带 TypeScript 类型，用到的部分声明在 `src/asr/sherpa-onnx-node.d.ts`。本文记下真实调用确认的结果（2026-11-29，Windows 11，Node 24）。

## 来源

- 包：https://www.npmjs.com/package/sherpa-onnx-node ，字段说明看包里的 `types.js`（JSDoc），比网上的示例新
- 模型：https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models
- 热词：https://k2-fsa.github.io/sherpa/onnx/hotwords/index.html

## 用的模型

| 用途 | 模型 | 大小 | 说明 |
| --- | --- | --- | --- |
| 流式（边说边出字） | `sherpa-onnx-streaming-zipformer-zh-int8-2025-06-30` | 126 MB | transducer，词表 2000 个：约 1700 个常用汉字加字节回退 |
| 定稿（一句说完后重新识别） | `sherpa-onnx-x-asr-zipformer-transducer-zh-en-punct-int8-2026-06-03` | 130 MB | 非流式 transducer，**自带标点**，词表 5000 个，汉字都写成「▁字」 |

`npm run asr:models` 下到仓库根目录的 `models/`（不进仓库）。

定稿模型试过 SenseVoice（`sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09`）后换掉：同一段合成语音里流式模型挂热词后认对了「竞业限制」，SenseVoice 定稿又改回「就业限制」；它不是 transducer，挂不了热词。X-ASR 不挂热词也认对了，还带标点、快约三成（5.6 秒的一句 SenseVoice 约 900 毫秒，X-ASR 约 590 毫秒）。

## 已确认

- **导入**：包是 CommonJS，`import { OnlineRecognizer } from 'sherpa-onnx-node'` 在 Node 的 ESM 下启动就报「does not provide an export named」；只能 `import sherpa from 'sherpa-onnx-node'` 再取 `sherpa.OnlineRecognizer`。
- **流式结果的时间**：`getResult(stream)` 的 `start_time` 是这一句在这路音频里开始的秒数（`reset` 之后接着算，不归零），`timestamps` 是每个词元相对 `start_time` 的秒数。`start_time` 比真正开口略晚，按它切音频会切掉句首一个字（「房东」切成「东」），所以前面多留 0.5 秒。
- **断句点不能直接当切点**：`isEndpoint` 为真时，下一句可能已经开口了（合成语音句间只停约 0.5 秒，0.8 秒尾静音的规则在下一句的头一个字之后才触发），按断句点切，上一句的定稿会带上下一句的头两个字。所以按最后一个字的时间戳加 0.4 秒切。
- **非流式识别**：`OfflineRecognizer.decodeAsync(stream)` 在后台线程上跑，返回的就是结果（`{ text, ... }`），不挡事件循环。
- **定稿模型的标点后带空格**：「他帮邻居修了屋顶， 这属于无因管理。」，代码里去掉汉字和标点旁的空格。
- **热词文件**：`hotwordsFile` 每行一个热词，写成模型词表里的词元、空格隔开（不设 `modelingUnit` 时就是这样读）。流式模型的汉字用原字（「竞 业 限 制」），定稿模型用「▁竞 ▁业 ▁限 ▁制」。热词要 `decodingMethod: 'modified_beam_search'`，流式和非流式的配置都认 `hotwordsFile`、`hotwordsScore`。
- **字节回退的字挂不了热词**：流式模型词表里没有「讼」「赔」「抚」这些字，解码时靠 `<0xE8>` 这样的字节词元认出来；但热词文件里写 `<0xE8>`，sherpa-onnx 会拆成 `<`、`0xE8`、`>` 三个认不出的词元，整个热词跳过（日志：`Cannot find ID for token <`）。所以这类术语只挂在定稿模型上，流式模型照样能认出它们，只是没有加分。`npm run listen` 启动时列出每个模型没挂上的术语。
- **WAV**：`readWave` 只读单声道 16 位 PCM；采样率不限，`acceptWaveform` 带上采样率，库自己重采样到 16 kHz。

## iOS 版（#85）

- **包**：sherpa-onnx 的发布页有一个固定的 `xcframework` 发布，每个版本一组；用 `sherpa-onnx-v<版本>-ios-shared-onnxruntime-static.xcframework.zip`（约 33 MB），解开是 `SherpaOnnxC.xcframework`，一个动态库、onnxruntime 静态链在里面，模块名 `SherpaOnnxC`，只露 C 接口（`sherpa-onnx/c-api/c-api.h`），Swift 里 `import SherpaOnnxC` 直接调。版本取电脑上 `sherpa-onnx-node` 的版本（流水线读 `node_modules`），两边同一版。
- **C 的流式结果结构里没有 `start_time`**（只有 text、tokens、timestamps），切句要用它，所以走 `SherpaOnnxGetOnlineStreamResultAsJson`，JSON 里有 `start_time`（`sherpa-onnx-node` 的 `getResult` 解的也是这份 JSON）。
- 配置结构要先清零（Swift 里 `SherpaOnnxOnlineRecognizerConfig()` 就是全零），只填用到的字段；建不起来时 `SherpaOnnxCreate…Recognizer` 返回空指针。
- 以上是照头文件写的，还没在真机上跑过；检查点 3i（#86）跑完把真机上确认的写到这里。

## 待确认

- 热词对定稿模型的实际效果：X-ASR 不挂热词时合成语音里的术语已经全对，热词有没有帮上忙，要等真人录音打分对比（`asr.hotwordsScore` 设成 0 就是不加分）。
- 两个模型在 Mac（Apple 芯片）上的速度和处理器占用，留到 #60。
