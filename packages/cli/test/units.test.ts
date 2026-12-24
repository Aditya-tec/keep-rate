// The small parts: proof of work, paths, terminal layout, the Node file system adapter, the network
// guard, the prompt and the last-resort error handling.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { Worker } from 'node:worker_threads';
import { TOO_LONG_LINE } from '@keeprate/core';
import { formatPowHeader, verifyPow } from '@keeprate/protocol';
import { type ClaudeHome, makeClaudeHome } from '@keeprate/testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BUILD } from '../src/build-info';
import { isSandboxDenial, nodeFs } from '../src/fs-node';
import { httpRequest } from '../src/net';
import { analyzeEnv, homeDir, locations, managedDirs, readEnv, userPath } from '../src/paths';
import { solvePowFast, threadCount } from '../src/pow';
import { askLine, processIo } from '../src/process-io';
import { daysAgo } from '../src/render';
import { colorEnabled, displayPath, fit, padLeft, padRight, spinner, width } from '../src/terminal';
import { runCli, SITE } from './helpers';

describe('proof of work', () => {
  const job = { hour: 491_000, publicInstallId: 'abc', bodyHashHex: '0'.repeat(64), bits: 14 };
  /** The server's check (WebCrypto, so independent of the solver's own SHA-256). */
  const check = async (nonce: string, solved: typeof job = job) =>
    verifyPow({
      header: formatPowHeader(solved.hour, nonce),
      nowSeconds: solved.hour * 3600,
      publicInstallId: solved.publicInstallId,
      bodyHashHex: solved.bodyHashHex,
      minBits: solved.bits,
    });
  class Refused {
    constructor() {
      throw new Error('ERR_ACCESS_DENIED');
    }
  }
  const noWorkers = Refused as unknown as typeof Worker;

  it('is solved on worker threads', async () => {
    const solution = await solvePowFast(job, { threads: 3 });
    expect(solution.threads).toBe(3);
    expect((await check(solution.nonce)).ok).toBe(true);
    const whole = await solvePowFast({ ...job, bits: 16 });
    expect(whole.threads).toBe(threadCount());
  });

  it('falls back to this thread where workers are not allowed', async () => {
    const solution = await solvePowFast(job, { Worker: noWorkers });
    expect(solution.threads).toBe(0);
    expect((await check(solution.nonce)).ok).toBe(true);
  });

  it('finds the same nonce on a worker as on this thread, and the server accepts it', async () => {
    // An id of the real length, so the midstate covers a whole block of the prefix.
    const real = { ...job, publicInstallId: 'p'.repeat(43), bits: 17 };
    const onWorker = await solvePowFast(real, { threads: 1 });
    const here = await solvePowFast(real, { Worker: noWorkers });
    expect([onWorker.threads, here.threads]).toEqual([1, 0]);
    // Both walk the nonces in order, so both stop at the first one that works.
    expect(onWorker.nonce).toBe(here.nonce);
    expect((await check(onWorker.nonce, real)).ok).toBe(true);
  });

  it('falls back when the workers die', async () => {
    class Dying {
      on(event: string, listener: (code: number) => void) {
        if (event === 'exit') queueMicrotask(() => listener(1));
        return this;
      }
      terminate() {
        return Promise.resolve(0);
      }
    }
    const solution = await solvePowFast(job, { threads: 2, Worker: Dying as unknown as typeof Worker });
    expect(solution.threads).toBe(0);
    expect((await check(solution.nonce)).ok).toBe(true);
  });

  it('rejects impossible difficulties', async () => {
    await expect(solvePowFast({ ...job, bits: 33 })).rejects.toThrow(RangeError);
    await expect(solvePowFast({ ...job, bits: 1.5 })).rejects.toThrow(RangeError);
    expect(threadCount()).toBeGreaterThanOrEqual(1);
    expect(threadCount()).toBeLessThanOrEqual(4);
  });
});

describe('paths', () => {
  const home = path.resolve('/h/u');

  it('treats a forbidden environment variable as unset', () => {
    const env = new Proxy({} as Record<string, string>, {
      get() {
        throw Object.assign(new Error('denied'), { name: 'NotCapable' });
      },
    });
    expect(readEnv(env, 'HOME')).toBeUndefined();
    expect(homeDir(env, 'linux', () => '/fallback')).toBe('/fallback');
    expect(
      homeDir(env, 'linux', () => {
        throw new Error('denied too');
      }),
    ).toBe('');
    expect(locations(env, 'linux').identityFile).toMatch(/identity\.json$/);
  });

  it('prefers USERPROFILE on Windows and HOME elsewhere', () => {
    const env = { HOME: '/a', USERPROFILE: '/b' };
    expect(homeDir(env, 'win32')).toBe('/b');
    expect(homeDir(env, 'linux')).toBe('/a');
    expect(homeDir({ HOME: '/a' }, 'win32')).toBe('/a');
  });

  it('follows the platform conventions for config and cache', () => {
    const unix = locations({ HOME: home }, 'linux');
    expect(unix.identityFile).toBe(path.join(home, '.config', 'keeprate', 'identity.json'));
    expect(unix.cacheDir).toBe(path.join(home, '.cache', 'keeprate'));
    const windows = locations({ USERPROFILE: home }, 'win32');
    expect(windows.identityFile).toBe(path.join(home, 'AppData', 'Roaming', 'keeprate', 'identity.json'));
    expect(windows.cacheDir).toBe(path.join(home, 'AppData', 'Local', 'keeprate'));
    const xdg = { HOME: home, XDG_CONFIG_HOME: path.resolve('/x/c'), XDG_CACHE_HOME: 'relative' };
    expect(locations(xdg, 'darwin').configDir).toBe(path.join(path.resolve('/x/c'), 'keeprate'));
    // Relative XDG values are ignored.
    expect(locations(xdg, 'darwin').cacheDir).toBe(path.join(home, '.cache', 'keeprate'));
  });

  it('knows the managed settings folders', () => {
    expect(managedDirs('win32')).toEqual(['C:\\Program Files\\ClaudeCode']);
    expect(managedDirs('darwin')).toEqual(['/Library/Application Support/ClaudeCode']);
    expect(managedDirs('linux')).toEqual(['/etc/claude-code']);
  });

  it('builds what core needs', () => {
    const cwd = path.resolve('/work');
    const env = {
      HOME: home,
      USERPROFILE: home,
      CLAUDE_CONFIG_DIR: '~/alt',
      CLAUDE_CODE_PLUGIN_CACHE_DIR: 'plugins-here',
      XDG_DATA_HOME: path.resolve('/x/d'),
    };
    const resolved = analyzeEnv({ env, platform: 'linux', cwd, configDirFlags: [] });
    expect(resolved.configDirs).toEqual([path.join(home, 'alt')]);
    expect(resolved.claudeJsonCandidates).toEqual([
      path.join(home, 'alt', '.claude.json'),
      path.join(home, '.claude.json'),
    ]);
    expect(resolved.pluginCacheDir).toBe(path.join(cwd, 'plugins-here'));
    expect(resolved.agentsLockCandidates[1]).toBe(
      path.join(path.resolve('/x/d'), 'skills', '.skill-lock.json'),
    );
    expect(resolved.managedDirs).toEqual(['/etc/claude-code']);
    const flags = analyzeEnv({ env, platform: 'linux', cwd: '', configDirFlags: ['one'], managedDirs: [] });
    expect(flags.cwd).toBe(home);
    expect(flags.configDirs).toEqual([path.resolve('one')]);
    expect(userPath('~', home, cwd)).toBe(home);
    expect(userPath('~other', home, cwd)).toBe(path.join(cwd, '~other'));
  });
});

describe('terminal', () => {
  it('measures and fits text', () => {
    expect(width('abc')).toBe(3);
    expect(width('漢字')).toBe(4);
    expect(width('é')).toBe(1);
    expect(fit('abcdef', 4)).toBe('abc…');
    expect(fit('漢字漢字', 5)).toBe('漢字…');
    expect(padRight('ab', 4)).toBe('ab  ');
    expect(padLeft('abcde', 4)).toBe('abcde');
    expect(daysAgo(null, 0)).toBe('-');
    expect(daysAgo(Date.UTC(2026, 0, 1, 23), Date.UTC(2026, 0, 2, 1))).toBe('1d ago');
    expect(daysAgo(Date.UTC(2026, 0, 2), Date.UTC(2026, 0, 2, 1))).toBe('today');
  });

  it('decides about colour', () => {
    expect(colorEnabled({}, true)).toBe(true);
    expect(colorEnabled({ TERM: 'dumb' }, true)).toBe(false);
    expect(colorEnabled({ FORCE_COLOR: '' }, false)).toBe(true);
    expect(colorEnabled({ FORCE_COLOR: 'false' }, true)).toBe(false);
    expect(colorEnabled({ NO_COLOR: '1', FORCE_COLOR: '1' }, true)).toBe(false);
  });

  it('writes the home folder as ~', () => {
    expect(displayPath('C:\\Users\\Ann\\x\\y', 'c:\\users\\ann\\')).toBe('~/x/y');
    expect(displayPath('/home/ann', '/home/ann')).toBe('~');
    expect(displayPath('/srv/\u001b[31mx', '/home/ann')).toBe('/srv/x');
    expect(displayPath('/srv', '')).toBe('/srv');
  });

  it('spins only when enabled', async () => {
    let out = '';
    const stream = { write: (text: string) => (out += text), isTTY: true };
    spinner(stream, false, 'work')();
    expect(out).toBe('');
    const stop = spinner(stream, true, 'work');
    await new Promise((resolve) => setTimeout(resolve, 300));
    stop();
    expect(out).toContain('| work');
    expect(out).toContain('/ work');
    expect(out.endsWith('\r')).toBe(true);
  });
});

describe('the Node file system adapter', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'kr-cli-fs-'));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  async function lines(content: string, maxLineBytes = 1 << 20) {
    const file = path.join(dir, 'lines.txt');
    await writeFile(file, content);
    const out: unknown[] = [];
    for await (const line of nodeFs.readLines(file, { maxLineBytes })) out.push(line);
    return out;
  }

  it('splits lines, without BOM and CR, across read chunks', async () => {
    expect(await lines('\ufeffone\r\ntwo\n\nthree')).toEqual(['one', 'two', '', 'three']);
    const long = 'x'.repeat(1_300_000);
    expect(await lines(`${long}\nend\n`, 2_000_000)).toEqual([long, 'end']);
  });

  it('skips a line over the cap without buffering it', async () => {
    expect(await lines('abcdefgh\nok\n', 4)).toEqual([TOO_LONG_LINE, 'ok']);
    expect(await lines('ok\nabcdefgh', 4)).toEqual(['ok', TOO_LONG_LINE]);
    expect(await lines(`${'y'.repeat(1_200_000)}\nz`, 600_000)).toEqual([TOO_LONG_LINE, 'z']);
  });

  it('caps reads and keeps error codes', async () => {
    const file = path.join(dir, 'text.txt');
    await writeFile(file, '0123456789');
    expect(await nodeFs.readText(file, 4)).toEqual({ text: '0123', truncated: true });
    await expect(nodeFs.stat(path.join(dir, 'none'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(nodeFs.readText(path.join(dir, 'none'), 4)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(nodeFs.list(file)).rejects.toMatchObject({
      code: expect.stringMatching(/^ENOTDIR|ENOENT$/),
    });
    expect(nodeFs.basename(nodeFs.join(dir, 'a'))).toBe('a');
    expect(nodeFs.dirname(file)).toBe(dir);
    expect(await nodeFs.realpath(file)).toContain('text.txt');
    await expect(nodeFs.readlink?.(file)).rejects.toBeDefined();
  });

  it('recognises a sandbox refusal', () => {
    expect(isSandboxDenial({ name: 'NotCapable' })).toBe(true);
    expect(isSandboxDenial({ code: 'ERR_ACCESS_DENIED' })).toBe(true);
    expect(isSandboxDenial({ code: 'EACCES' })).toBe(false);
    expect(isSandboxDenial(undefined)).toBe(false);
  });
});

describe('network guard', () => {
  it('refuses any other address', async () => {
    const endpoints = { site: SITE, api: 'https://api.test' };
    const io = { fetch: () => Promise.reject(new Error('called')), build: { version: '1' } };
    for (const url of [
      'https://example.com/',
      `${SITE}/other`,
      'https://api.test/admin',
      `${SITE}.evil/data/v1/x`,
    ]) {
      await expect(httpRequest(io, endpoints as never, url, { maxBytes: 1 })).rejects.toThrow(
        'unknown address',
      );
    }
  });
});

describe('the real process', () => {
  it('reads one line, and takes end of input as no answer', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const answer = askLine('Sure? ', input, output);
    input.write('y\n');
    expect(await answer).toBe('y');
    expect(output.read()?.toString()).toContain('Sure? ');

    const closed = new PassThrough();
    const empty = askLine('Sure? ', closed, new PassThrough());
    closed.end();
    expect(await empty).toBe('');
  });

  it('is wired to this process', () => {
    const io = processIo();
    expect(io.platform).toBe(process.platform);
    expect(io.cwd).toBe(process.cwd());
    expect(io.build).toBe(BUILD);
    expect(io.argv).toEqual(process.argv.slice(2));
    expect(io.out.isTTY).toBe(process.stdout.isTTY === true);
    expect(io.now()).toBeInstanceOf(Date);
    io.out.write('');
    io.err.write('');
    expect(BUILD.version).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('does not let fetch run before it is called', () => {
    // fetch is looked up when a command uses it, so a test (or a policy) can replace it.
    const original = globalThis.fetch;
    let called = 0;
    globalThis.fetch = (() => {
      called++;
      return Promise.resolve(new Response());
    }) as typeof fetch;
    void processIo().fetch('https://example.invalid');
    globalThis.fetch = original;
    expect(called).toBe(1);
  });
});

describe('unexpected errors', () => {
  let home: ClaudeHome;
  beforeAll(async () => {
    home = await makeClaudeHome('both-sources-merge');
  });
  afterAll(() => home.cleanup());

  const boom = () => {
    throw Object.assign(new Error('secret /path/of/mine'), { code: 'EBOOM' });
  };

  it('exit 1 with a hint and no stack', async () => {
    const result = await runCli(home, [], { io: { now: boom } });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(
      'Something went wrong. Run "npx keeprate-cli doctor --redacted" and add its output to a bug report. (EBOOM)\n',
    );
  });

  it('show the stack only with KEEPRATE_DEBUG=1', async () => {
    const result = await runCli(home, [], { io: { now: boom }, env: { KEEPRATE_DEBUG: '1' } });
    expect(result.stderr).toContain('secret /path/of/mine');
    const odd = await runCli(home, [], {
      io: {
        now: () => {
          throw 'text';
        },
      },
    });
    expect(odd.code).toBe(1);
  });
});
