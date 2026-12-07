/**
 * GitHub 流水线（.github/workflows/）在 macOS 构建机上用的是 bash 3.2：`$BUILD_NUMBER）` 会把全角括号的字节当成变量名的一部分，
 * 变量取空、还剩半个字符（#80 的发布标题成了乱码）。变量后面紧跟非 ASCII 时要写成 `${BUILD_NUMBER}`。shellcheck 查不出这个。
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const DIR = new URL('../.github/workflows/', import.meta.url);

describe('GitHub 流水线', () => {
  it('变量后面紧跟中文时都加了花括号（回归保护）', () => {
    const files = readdirSync(DIR).filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'));
    expect(files.length).toBeGreaterThan(0);
    const bare = files.flatMap((name) =>
      readFileSync(new URL(name, DIR), 'utf8')
        .split(/\r?\n/)
        .flatMap((line, index) => (/\$[A-Za-z_][A-Za-z0-9_]*[^\p{ASCII}]/u.test(line) ? [`${name}:${index + 1}: ${line.trim()}`] : [])),
    );
    expect(bare).toEqual([]);
  });
});
