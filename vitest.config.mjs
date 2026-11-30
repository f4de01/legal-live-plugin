import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // .claude/worktrees/ 是并行代理各自的工作副本，不跑它们的测试
    exclude: [...configDefaults.exclude, '.claude/worktrees/**'],
  },
});
