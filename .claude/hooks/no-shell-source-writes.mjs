// PreToolUse 钩子（Bash、PowerShell）：拦下用 shell 写源码的命令，改用 Edit/Write。
// 原因：Windows 上 heredoc、node -e、sed 会悄悄弄坏转义和缩进（#10 里一次 heredoc 追加多出一个右括号）。
// 只看写入的目标是不是 src/、test/、tools/、scripts/、capture/（采集小工具）、checkpoints/（验证工具）里的文件；读、跑测试、2>&1 这类不拦。
import { readFileSync } from 'node:fs';

const DIRS = String.raw`(?:src|test|tools|scripts|capture|checkpoints)[\\/]`;
const TARGET = String.raw`["']?[^\s"'|;&<>]*\b${DIRS}[^\s"'|;&<>]+`;
const PATTERNS = [
  new RegExp(String.raw`(?<![0-9&])>>?\s*${TARGET}`), // > 或 >> 重定向到源码（2>&1 不算）
  new RegExp(String.raw`\btee\b(?:\s+-a)?\s+${TARGET}`),
  new RegExp(String.raw`\b(?:Set-Content|Add-Content|Out-File)\b[^|;]*${DIRS}`, 'i'),
  new RegExp(String.raw`\bsed\s+(?:-[a-zA-Z]*i|--in-place)[^|;]*${DIRS}`),
  new RegExp(String.raw`\b(?:writeFileSync|appendFileSync|WriteAllText)\s*\([^)]*${DIRS}`),
];

const input = JSON.parse(readFileSync(0, 'utf8'));
const command = String(input?.tool_input?.command ?? '');
if (PATTERNS.some((pattern) => pattern.test(command))) {
  console.log(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: '源码（src/、test/、tools/、scripts/、capture/、checkpoints/）只用 Edit 或 Write 改，不用 shell 写入：Windows 上 heredoc、node -e、sed 会弄坏转义和缩进。',
      },
    }),
  );
}
