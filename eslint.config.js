// @ts-check
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  // .claude/worktrees/ 是并行代理各自的工作副本，dist/ 是打出来的包，不归这份检查管
  { ignores: ['node_modules/', '.claude/worktrees/', 'dist/'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      // 外部数据（模型回答、接口返回、配置文件）先校验再用，不靠 as 断言成类型。见 CODING_STANDARDS.md
      '@typescript-eslint/no-unsafe-type-assertion': 'error',
      // 核心也在 iPadOS 16 的 WebView 里跑（ADR-0003），那里没有 AbortSignal.any（Safari 17.4 才有）
      'no-restricted-properties': [
        'error',
        { object: 'AbortSignal', property: 'any', message: 'iPadOS 16 的 WebView 里没有 AbortSignal.any，用 src/abort.ts 的 anySignal。' },
      ],
    },
  },
  {
    // 同理，ReadableStream 的异步遍历 Safari 27 才有（#97）；tools/ 只在 Node 里跑，不管
    files: ['src/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "ForOfStatement[await=true] > MemberExpression.right[property.name='body']",
          message: 'iPadOS 16 的 ReadableStream 不能 for await 遍历，用 getReader() 逐块读（#97）。',
        },
      ],
    },
  },
  {
    // 外部接口（大模型后端、法律检索、政府网站搜索）是核心管线的依赖，不反过来依赖管线；两边共用的类型放在 src/ 下的中立模块，如 src/region.ts
    files: ['src/llm/**/*.ts', 'src/law/**/*.ts', 'src/gov/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [{ group: ['**/pipeline/*'], message: '外部接口不依赖核心管线；共用的类型和函数挪到 src/ 下的中立模块，如 src/region.ts。' }] },
      ],
    },
  },
  {
    // 副屏和配置页的脚本在浏览器里跑；它们开了 // @ts-check，类型检查也由 tsc 做
    files: ['src/screen/**/*.js'],
    languageOptions: { sourceType: 'module', globals: globals.browser },
  },
  {
    // Claude Code 的钩子脚本、测试里当子进程跑的替身，由 node 直接跑
    files: ['.claude/hooks/**/*.mjs', 'test/fixtures/**/*.mjs'],
    languageOptions: { sourceType: 'module', globals: globals.node },
  },
);
