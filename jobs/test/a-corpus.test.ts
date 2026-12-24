import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { main, parseArgs } from '../src/catalog/corpus';
import {
  fakeFetch,
  fixturePath,
  githubHandler,
  type Handler,
  json,
  loadWorld,
  noSleep,
  tempDir,
  writeAll,
} from './fixtures/a/helpers';

const deps = (handler: Handler) => ({
  fetchImpl: fakeFetch(handler, githubHandler(loadWorld())).fetchImpl,
  sleep: noSleep,
  sourcesFile: fixturePath('sources.yaml'),
  blocklistFile: fixturePath('blocklist.yaml'),
  log: () => {},
});

describe('corpus download', () => {
  it('saves files from author repositories with their licence', async () => {
    const out = join(tempDir(), 'corpus');
    await expect(
      main(
        ['--out', out, '--per-repo', '3'],
        {},
        deps(() => undefined),
      ),
    ).resolves.toBe(0);
    const index = JSON.parse(readFileSync(join(out, 'index.json'), 'utf8')) as {
      file: string;
      license: string;
      repo: string;
    }[];
    expect(index).toHaveLength(3);
    expect(index.every((e) => e.repo === 'acme/skills' && e.license === 'MIT')).toBe(true);
    expect(readFileSync(join(out, index[0]?.file ?? ''), 'utf8')).toContain('---');
  });

  it('refuses a directory that is not empty', async () => {
    const out = writeAll(tempDir(), { x: '1' });
    await expect(
      main(
        ['--out', out],
        {},
        deps(() => undefined),
      ),
    ).rejects.toThrow(/not empty/);
  });

  it('stops at the rate limit', async () => {
    const limited: Handler = () => json({}, 429, { 'retry-after': '9999' });
    await expect(main(['--out', join(tempDir(), 'c')], {}, deps(limited))).resolves.toBe(1);
  });

  it('parses its arguments', () => {
    expect(parseArgs(['--out', 'x', '--max', '5'])).toMatchObject({ max: 5, perRepo: 30 });
    expect(() => parseArgs([])).toThrow(/usage/);
    expect(() => parseArgs(['--x'])).toThrow(/usage/);
    expect(() => parseArgs(['--out', 'x', '--max', 'many'])).toThrow(/--max/);
  });
});
