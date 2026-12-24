// SR-34: --open only hands our own receipt link to the OS, as an argv array, without a shell.
import { spawn } from 'node:child_process';
import { type ClaudeHome, makeClaudeHome } from '@keeprate/testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SpawnFn } from '../src/context';
import { openReceipt } from '../src/open';
import { fakeSpawn, runCli, SITE, type Spawned } from './helpers';

const VALID = `${SITE}/r/#1.q1YqU7Iy1FEqV7Iy_-`;

const open = (url: string, platform: NodeJS.Platform, spawnFn: SpawnFn, env = {}) =>
  openReceipt({ url, site: SITE, platform, env, spawn: spawnFn });

describe('openReceipt', () => {
  it.each([
    'https://evil.example/r/#1.abc',
    `${SITE}.evil.example/r/#1.abc`,
    `${SITE}/r/#1."&calc`,
    `${SITE}/r/#1.abc"&calc.exe`,
    `${SITE}/r/#1.abc\ncalc`,
    `${SITE}/r/#1.abc def`,
    `${SITE}/r/#1.`,
    `${SITE}/r/#2.abc`,
    `${SITE}/r/?x#1.abc`,
    'javascript:alert(1)',
    'file:///etc/passwd',
    '-a Calculator',
    '',
  ])('refuses %j', async (url) => {
    const spawned: Spawned[] = [];
    for (const platform of ['win32', 'darwin', 'linux'] as const) {
      expect(await open(url, platform, fakeSpawn(spawned))).toBe(false);
    }
    expect(spawned).toEqual([]);
  });

  it.each([
    ['darwin', '/usr/bin/open', [VALID]],
    ['linux', 'xdg-open', [VALID]],
    ['freebsd', 'xdg-open', [VALID]],
    ['win32', 'D:\\Win\\System32\\rundll32.exe', ['url.dll,FileProtocolHandler', VALID]],
  ] as const)('on %s runs %s with an argv array and no shell', async (platform, command, args) => {
    const spawned: Spawned[] = [];
    expect(await open(VALID, platform, fakeSpawn(spawned), { SystemRoot: 'D:\\Win' })).toBe(true);
    expect(spawned).toEqual([{ command, args, options: { shell: false, stdio: 'ignore', detached: true } }]);
  });

  it('finds rundll32 by its full path even without SystemRoot', async () => {
    const spawned: Spawned[] = [];
    await open(VALID, 'win32', fakeSpawn(spawned));
    expect(spawned[0]?.command).toBe('C:\\Windows\\System32\\rundll32.exe');
  });

  it('reports failure when the launcher cannot start', async () => {
    expect(await open(VALID, 'linux', fakeSpawn([], 'error'))).toBe(false);
    const throwing: SpawnFn = () => {
      throw new Error('EPERM');
    };
    expect(await open(VALID, 'linux', throwing)).toBe(false);
  });

  it('works with the real child_process', async () => {
    const harmless: SpawnFn = (_command, _args, options) => spawn(process.execPath, ['-e', ''], options);
    expect(await open(VALID, 'linux', harmless)).toBe(true);
    const missing: SpawnFn = (_command, args, options) => spawn('keeprate-no-such-program', args, options);
    expect(await open(VALID, 'linux', missing)).toBe(false);
  });
});

describe('--open', () => {
  let home: ClaudeHome;
  beforeAll(async () => {
    home = await makeClaudeHome('both-sources-merge');
  });
  afterAll(() => home.cleanup());

  it('opens the printed link, once', async () => {
    const result = await runCli(home, ['--open']);
    expect(result.code).toBe(0);
    expect(result.spawned).toHaveLength(1);
    const link = result.spawned[0]?.args.at(-1) as string;
    expect(result.stdout).toContain(link);
    expect(result.stderr).toBe('');
  });

  it('prints the link when opening fails', async () => {
    const result = await runCli(home, ['--open', '--json'], { io: { spawn: fakeSpawn([], 'error') } });
    expect(result.code).toBe(0);
    const { receiptUrl } = JSON.parse(result.stdout);
    expect(result.stderr).toBe(`Could not open a browser. Open this link yourself:\n${receiptUrl}\n`);
  });

  it('uses the overriding site, and nothing else', async () => {
    const result = await runCli(home, ['--open'], { env: { KEEPRATE_SITE: 'http://localhost:4321' } });
    expect(result.spawned[0]?.args.at(-1)).toMatch(/^http:\/\/localhost:4321\/r\/#1\./);
  });
});
