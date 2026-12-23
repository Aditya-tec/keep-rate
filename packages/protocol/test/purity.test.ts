import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const src = fileURLToPath(new URL('../src/', import.meta.url));
const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));

// The package is bundled into the CLI, a Worker, the browser and jobs.
const banned: [string, RegExp][] = [
  ['node: imports', /['"]node:/],
  ['Buffer', /\bBuffer\b/],
  ['require()', /\brequire\s*\(/],
  ['process', /\bprocess\s*[.[]/],
  ['DOM globals', /\b(?:document|window|localStorage)\s*[.[]/],
  ['bare imports (runtime dependencies)', /\bfrom\s+['"][^.]/],
  ['eval', /\beval\s*\(|\bnew Function\b/],
];

describe('src is isomorphic and dependency-free', () => {
  it('has sources', () => {
    expect(files.length).toBeGreaterThan(15);
  });

  it.each(banned)('uses no %s', (_name, pattern) => {
    const offenders = files.filter((file) => pattern.test(readFileSync(join(src, file), 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('declares no runtime dependencies', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    expect(pkg.dependencies).toBeUndefined();
  });
});
