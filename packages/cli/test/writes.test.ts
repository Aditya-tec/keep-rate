// SR-05: the only files the CLI writes are those of spec 6.4 plus a file named with --html.
// SR-06: links are never followed outside a skill, and loops end.
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { type ClaudeHome, diffTrees, findCanaries, makeClaudeHome, snapshotTree } from '@keeprate/testkit';
import { afterAll, describe, expect, it } from 'vitest';
import { locations } from '../src/paths';
import { identityFile, type RunOptions, runCli, webFor } from './helpers';

const homes: ClaudeHome[] = [];
async function make(name: Parameters<typeof makeClaudeHome>[0]): Promise<ClaudeHome> {
  const home = await makeClaudeHome(name);
  homes.push(home);
  return home;
}
afterAll(async () => {
  for (const home of homes) await home.cleanup();
});

/** Runs a command and returns what changed under HOME, as paths relative to it. */
async function changes(home: ClaudeHome, argv: string[], options: RunOptions = {}) {
  const before = await snapshotTree(home.home);
  const result = await runCli(home, argv, options);
  const diff = diffTrees(before, await snapshotTree(home.home));
  return { result, diff };
}

const NOTHING = { added: [], removed: [], changed: [] };

describe('SR-05: files written', () => {
  it('is nothing for every command that does not share', async () => {
    const home = await make('demo');
    const web = webFor(home);
    for (const argv of [
      [],
      ['--json'],
      ['--all-projects'],
      ['--open'],
      ['doctor'],
      ['doctor', '--redacted'],
      ['privacy'],
      ['whoami'],
      ['whoami', '--remote'],
      ['forget'],
      ['forget', '--local-only'],
      ['--version'],
    ]) {
      const { result, diff } = await changes(home, argv, { web });
      expect(result.code, argv.join(' ')).toBe(0);
      expect(diff, argv.join(' ')).toEqual(NOTHING);
    }
  });

  it('is only the --html file for --html', async () => {
    const home = await make('both-sources-merge');
    const { diff } = await changes(home, ['--html', 'out.html']);
    const relative = path.relative(home.home, path.join(home.cwd, 'out.html')).split(path.sep).join('/');
    expect(diff).toEqual({ ...NOTHING, added: [relative] });
  });

  it('is only the cache and the identity for share', async () => {
    const home = await make('both-sources-merge');
    const web = webFor(home);
    const { cacheDir } = locations(home.env, process.platform);
    const relative = (file: string) => path.relative(home.home, file).split(path.sep).join('/');
    const cache = ['catalog.json', 'config.json', 'manifest.json', 'manifest.json.sig'].map((name) =>
      relative(path.join(cacheDir, name)),
    );
    const identity = relative(identityFile(home));
    const parents = (files: string[]) =>
      files.flatMap((file) =>
        file
          .split('/')
          .slice(0, -1)
          .map((_, i, all) => all.slice(0, i + 1).join('/')),
      );
    const onlyFiles = (added: string[], files: string[]) => {
      const directories = new Set(parents(files));
      return added.filter((entry) => !directories.has(entry));
    };

    const dry = await changes(home, ['share', '--dry-run', '--json'], { web });
    expect(dry.result.code).toBe(0);
    expect(dry.diff.changed).toEqual([]);
    expect(onlyFiles(dry.diff.added, cache)).toEqual([...cache].sort());

    const { sha256 } = JSON.parse(dry.result.stdout);
    const sent = await changes(home, ['share', '--confirm', sha256], { web });
    expect(sent.result.code).toBe(0);
    expect(sent.diff.removed).toEqual([]);
    expect(onlyFiles(sent.diff.added, [identity])).toEqual([identity]);
    // The manifest is the same: rewriting it is the only change.
    expect(sent.diff.changed.every((file) => cache.includes(file))).toBe(true);

    if (process.platform !== 'win32') {
      for (const file of [...cache, identity]) {
        expect((await stat(path.join(home.home, file))).mode & 0o777).toBe(0o600);
      }
      expect((await stat(path.dirname(path.join(home.home, identity)))).mode & 0o777).toBe(0o700);
    }

    const gone = await changes(home, ['forget'], { web });
    expect(gone.diff).toEqual({ ...NOTHING, removed: [identity] });
  });

  it('does not stop a share when the cache cannot be written', async () => {
    const home = await make('both-sources-merge');
    const web = webFor(home);
    // A file where the cache folder should go.
    const blocked = path.join(home.home, 'blocked');
    await import('node:fs/promises').then((fs) => fs.writeFile(blocked, 'x'));
    const env = { XDG_CACHE_HOME: blocked, LOCALAPPDATA: blocked };
    const { result } = await changes(home, ['share', '--dry-run'], { web, env });
    expect(result.code).toBe(0);
  });
});

describe('SR-06: links', () => {
  it.each(['broken-symlink', 'symlink-loop', 'skillssh-symlinked-with-lock', 'privacy-canaries'] as const)(
    '%s',
    async (scenario) => {
      const home = await make(scenario);
      const { result, diff } = await changes(home, ['--json']);
      expect(result.code).toBe(0);
      expect(diff).toEqual(NOTHING);
      const report = JSON.parse(result.stdout);
      expect(report.totals.installed).toBe(home.expected.installed);
      expect(findCanaries(result.stdout)).toEqual([]);
      if (home.expected.symlinksSupported) {
        const codes = report.warnings.map((w: { code: string }) => w.code);
        for (const warning of home.expected.warnings) expect(codes).toContain(warning);
      }
      expect((await runCli(home, ['doctor'])).code).toBe(0);
    },
  );
});
