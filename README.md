# 法律直播辅助

律师直播连麦时的实时辅助系统。规格见 GitHub Issue #1，术语见 `GLOSSARY.md`，决策见 `docs/adr/`。

## 准备

需要 Node.js 22 以上。

```
npm install
copy config.example.json config.local.json   # macOS：cp config.example.json config.local.json
```

在 `config.local.json` 里填好 DeepSeek 的密钥和通义法睿的阿里云 AccessKey、百炼工作空间 ID。这个文件不进仓库。`llm.backend` 和 `llm.model` 选大模型后端和模型，`lawSearch.backend` 选法律检索源。要用别处的配置文件，设环境变量 `LEGAL_LIVE_CONFIG`。

## 命令

| 命令 | 做什么 |
| --- | --- |
| `npm run replay -- scenarios/劳动-口头辞退.txt` | 回放一段剧本，自动打开副屏网页 |
| `npm run check` | 类型检查、lint、测试、冒烟检查。`npm install` 会装上提交前的 hook，每次提交自动跑 |
| `npm test` | 核心管线的测试，用替身后端和替身检索，不联网 |
| `npm run smoke` | 冒烟检查：对着本机假冒的 DeepSeek 和通义法睿跑一遍回放命令，不联网 |
| `npm run preview:screen -- <输出.html>` | 生成一份不连事件流的副屏静态网页，三段式输出和三种引用核对结果都在里面。改副屏样式后用它看效果；截图用无头浏览器，如 `msedge --headless=new --screenshot=<png> --window-size=1600,1400 file:///<输出.html>` |

剧本格式见 `scenarios/README.md`。

## 结构

- `src/pipeline/`：核心管线。输入转写片段，输出发给副屏的事件：问题总结和追问（`summarize.ts`）、法规原文（`statutes.ts`）、结论和引用核对（`conclude.ts`）。行为测试都在这个接缝上做（`test/pipeline.test.ts`）；另有两条对照外部真值的测试：签名对照阿里云文档的示例（`test/acs3.test.ts`），配置示例读得通（`test/config.test.ts`）。
- `src/llm/`：大模型后端的可替换接口（`backend.ts`）和 DeepSeek 实现。
- `src/law/`：法律检索的可替换接口（`search.ts`）和通义法睿实现，接口细节见 `docs/接口/通义法睿.md`。
- `src/screen/`：副屏网页和本机服务，只负责把事件画出来。网页的内嵌脚本不经 tsc 和 eslint，`test/screen.test.ts` 只查它有没有语法错误。
- `src/script/`：剧本解析。
- `src/cli/replay.ts`：回放命令。
- `tools/smoke.ts`：冒烟检查。`tools/preview-screen.ts`：副屏预览。
