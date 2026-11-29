// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['node_modules/'] },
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
    },
  },
  {
    files: ['src/screen/**/*.js', 'eslint.config.js'],
    languageOptions: { globals: { document: 'readonly', EventSource: 'readonly' } },
  },
);
