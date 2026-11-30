# 状态指示「只在变化时报」不抽公共函数

`src/capture/capture.ts` 的 `report` 和 `src/cli/session.ts` 的 `statusIndicator` 各有一份几乎一样的四行：把指示 `JSON.stringify` 成 key，和上次报的比，一样就不报。这两份不合并成一个公共函数。

## 为什么不做

两份看着一样，管的事不一样。

`capture.ts` 里的 `shown` 除了去重，还是「这个采集器报过状态没有」的记号。`launch()` 每次（含重启）都会把两路清回 `undefined`，但只在 `shown === undefined`、也就是第一次启动时才报「正在启动」；重启时指示上留着上次的退出原因，等小工具报了新状态再换，这样一直起不来、反复崩的时候原因不会被「正在启动」盖掉。

```ts
// capture.ts launch()
if (shown === undefined) reportChannels();
```

抽成公共函数（比如 `onlyOnChange(fn)`），就得把这个内部状态从函数里露出来给 `launch()` 读，调用处反而更绕。

也不删掉 `capture.ts` 那份、只靠下游 `statusIndicator` 去重：`startCapture` 现在的约定是 `onStatus` 只在变化时回调，测试和别的调用者可以依赖这一点；而且 `launch()` 照样要 `shown`，省不下什么。

重复的只有四行，两份各跟着自己的模块变，没有「改一处忘一处」的风险。合并的代价比收益大。

## Prior requests

- #43：状态指示去重：capture.ts 和 session.ts 各写了一份按 JSON 比较的「只在变化时报」
