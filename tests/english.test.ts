import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Project rule: every text file is English only. Enforced as ASCII-only so nothing slips in.
const ROOTS = ['src', 'tests', 'scripts', 'index.html', 'README.md', 'package.json', 'vite.config.ts', 'tsconfig.json'];

function files(p: string): string[] {
  let st;
  try {
    st = statSync(p);
  } catch {
    return [];
  }
  if (st.isFile()) return /\.(ts|js|mjs|json|html|css|md|sh|txt)$/.test(p) ? [p] : [];
  return readdirSync(p)
    .filter((n) => !n.startsWith('.'))
    .flatMap((n) => files(join(p, n)));
}

describe('English-only source', () => {
  it('contains no non-ASCII characters', () => {
    const bad: string[] = [];
    for (const f of ROOTS.flatMap(files)) {
      readFileSync(f, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (/[^\x00-\x7F]/.test(line)) bad.push(`${f}:${i + 1}: ${line.trim().slice(0, 80)}`);
        });
    }
    expect(bad).toEqual([]);
  });
});
