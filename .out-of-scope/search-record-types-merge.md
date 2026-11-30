# 管线的 `LawSearchUse` 和评测的 `RoundSearch` 不合并

两个类型看着形状差不多，但描述的是两件不同的事，分开放。

```ts
// src/pipeline/pipeline.ts：管线运行时，检索一次就回调一次
export interface LawSearchUse {
  query: string;
  region: Region | null;
  reused: boolean;
}

// src/eval/measure.ts：评测写进 结果.json 的记录
export interface RoundSearch {
  round: number;
  query: string;
  region: string;
  reused: boolean;
}
```

## 为什么不合并

- **地域的表示不一样。** 管线里是结构化的 `Region | null`，给后面的检索调用用；结果.json 里是地域标签的字，给人读、给前后两次评测比较用。合成一个类型，要么让结果.json 存结构化对象（改了已有结果文件的格式，旧结果就比不了了），要么让管线也用字符串（丢了类型）。
- **轮次号只有评测才有。** 管线在 `lawSearched` 回调里已经把 `RoundInfo` 作为第二个参数单独传出去，检索记录本身不需要知道是第几轮。评测把两者拼在一起存盘，这正是 `replay.ts` 里那一步转换该做的事。
- **一边是运行时接口，一边是落盘格式。** 结果.json 的格式要稳定，管线的回调接口可以随时调。共用一个类型，改管线时就会悄悄改掉落盘格式。

## Prior requests

- #44：LawSearchUse（管线）和 RoundSearch（评测结果）是两个相近的检索记录类型
