import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const src = fileURLToPath(new URL('../src/', import.meta.url));
const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));

// Spec 5: core runs in the CLI and in a browser; the file system is injected.
const banned: [string, RegExp][] = [
  ['node: imports', /['"]node:/],
  ['Node built-in imports', /\bfrom\s+['"](?:fs|path|os|util|stream|crypto|child_process|url)['"/]/],
  ['Buffer', /\bBuffer\b/],
  ['require()', /\brequire\s*\(/],
  ['process', /\bprocess\s*[.[]/],
  ['DOM globals', /\b(?:document|window|localStorage)\s*[.[]/],
  ['network calls', /\b(?:fetch|XMLHttpRequest|WebSocket)\s*\(/],
  ['eval', /\beval\s*\(|\bnew Function\b/],
];

describe('src is isomorphic', () => {
  it('has sources', () => {
    expect(files.length).toBeGreaterThan(10);
  });

  it.each(banned)('uses no %s', (_name, pattern) => {
    const offenders = files.filter((file) => pattern.test(readFileSync(join(src, file), 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('depends on the protocol package only', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    expect(Object.keys(pkg.dependencies)).toEqual(['@keeprate/protocol']);
    const imported = files.flatMap((file) =>
      [...readFileSync(join(src, file), 'utf8').matchAll(/\bfrom\s+['"]([^.'"][^'"]*)['"]/g)].map(
        (m) => m[1],
      ),
    );
    expect([...new Set(imported)]).toEqual(['@keeprate/protocol']);
  });
});
