# 采集模块的几处小重构不做

#26 的审查提了几处采集模块的写法问题，都不影响行为。下面三处评估后决定不改，理由各自写在下面。「只在变化时报」的那一条另见 `status-indicator-dedup-helper.md`。

## `live.ts` 两路 `recognizer.channel(...)` 不改成循环

```ts
const channels: Record<Speaker, ReturnType<typeof recognizer.channel>> = {
  连麦者: recognizer.channel('连麦者', { ... }),
  律师: recognizer.channel('律师', { ... }),
};
```

只有两路，两行并排写，一眼就能看出每一路是什么。改成循环得用 `Object.fromEntries` 之类的写法生成对象，`Record<Speaker, …>` 的类型要靠断言补回来，省下一行，读起来反而更费劲。说话人一直就是连麦者和律师两个，不会变成要循环生成的数量。

## 替身 `fake-capture.mjs` 不引 `capture.ts` 的常量

路名 `caller`/`lawyer` 和帧类型 1/2/3 在 `capture.ts`、`LiveCapture.cs`、`test/fixtures/fake-capture.mjs` 里各写一份，这是故意的。替身扮演的是**另一个程序**（C# 小工具），它照线上协议自己写字面量，测试才能验证 `capture.ts` 读得懂按协议写出的帧。替身要是引用 `capture.ts` 的常量，`capture.ts` 里的常量改错了，替身跟着一起错，测试照样通过，可真实的小工具已经对不上了。

另外，替身是用 `node` 直接起的子进程，引 `.ts` 要靠 Node 的类型剥离。`package.json` 的 `engines` 写的是 `>=22`，Node 22 默认不开类型剥离。

## `LiveCapture.cs` 的 `lastAudioAt` 不改下标

`lastAudioAt` 直接按帧类型（1 连麦者、2 律师）当下标，读写的地方都是 `lastAudioAt[kind]`，和帧类型一一对应，不用再做一层换算。第 0 格和状态帧那格空着不用，这点浪费换来的是读写处不用换算，划算。

## Prior requests

- #40（第二到四条）：两路 channel 循环生成、路名和帧类型常量共用、`lastAudioAt` 下标
