// CLI end to end (spec 13.2): npm pack, install the tarball into a clean folder, run the installed binary
// against testkit homes. Offline: the package has no dependencies.
import { execFile, execFileSync, execSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type ClaudeHome, childEnv, makeClaudeHome } from '@keeprate/testkit';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defines } from '../build-info.mjs';
import { managedDirs } from '../src/paths';
import { FakeWeb, testBuild, webFor } from './helpers';

const PACKAGE = fileURLToPath(new URL('..', import.meta.url));
const windows = process.platform === 'win32';
const VERSION = JSON.parse(await readFile(path.join(PACKAGE, 'package.json'), 'utf8')).version as string;

let work: string;
let app: string;
let tarball: string;
let demo: ClaudeHome;
let empty: ClaudeHome;

/** The environment without what pnpm adds for scripts, and with a private npm cache. */
function cleanEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !/^(npm_|pnpm_)/i.test(key)) env[key] = value;
  }
  return { ...env, npm_config_cache: path.join(work, 'npm-cache'), npm_config_offline: 'true', ...extra };
}

const quote = (arg: string) => `"${arg}"`;

/** npm and npx are .cmd files on Windows, so they need a shell there. Only fixed arguments. */
function tool(command: 'npm' | 'npx', args: string[], cwd: string): string {
  const options = { cwd, env: cleanEnv(), encoding: 'utf8' as const, stdio: 'pipe' as const };
  return windows
    ? execSync([command, ...args.map(quote)].join(' '), options)
    : execFileSync(command, args, options);
}

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

function keeprate(home: ClaudeHome, args: string[], env: Record<string, string> = {}): Run {
  const bin = path.join(app, 'node_modules', '.bin', windows ? 'keeprate.cmd' : 'keeprate');
  const options = {
    cwd: home.cwd,
    env: { ...childEnv(home, cleanEnv()), NO_COLOR: '1', ...env },
    encoding: 'utf8',
  } as const;
  const result = windows
    ? spawnSync([quote(bin), ...args].join(' '), { ...options, shell: true })
    : spawnSync(bin, args, options);
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Temporary paths, dates and everything derived from them. */
function normalise(text: string, home: ClaudeHome): string {
  return text
    .replaceAll('\r\n', '\n')
    .replaceAll(home.home, '<home>')
    .replace(/https:\/\/\S+\/r\/#1\.\S+?(?=["\n]|$)/g, '<receipt>')
    .replace(/transcripts ✓ \(\d+d\)/g, 'transcripts ✓ (<n>d)')
    .replace(/ +(\d+d ago|today)$/gm, ' <ago>')
    .replace(/"lastUsedAt": \d+/g, '"lastUsedAt": "<time>"')
    .replace(/"transcriptDays": \d+/, '"transcriptDays": "<n>"')
    .replace(/"observedDays": \d+/, '"observedDays": "<n>"')
    .replaceAll(`"version": "${VERSION}"`, '"version": "<version>"');
}

beforeAll(async () => {
  work = await mkdtemp(path.join(tmpdir(), 'kr-e2e-'));
  app = path.join(work, 'app');
  await mkdir(app);
  await writeFile(path.join(app, 'package.json'), '{"private":true}\n');
  execFileSync(process.execPath, ['build.mjs'], { cwd: PACKAGE });
  tool('npm', ['pack', '--ignore-scripts', '--pack-destination', work], PACKAGE);
  tarball = path.join(work, (await readdir(work)).find((name) => name.endsWith('.tgz')) as string);
  tool('npm', ['install', '--no-save', '--ignore-scripts', '--no-audit', '--no-fund', tarball], app);
  demo = await makeClaudeHome('demo', { now: new Date() });
  empty = await makeClaudeHome('empty', { now: new Date() });
}, 180_000);

afterAll(async () => {
  await demo?.cleanup();
  await empty?.cleanup();
  if (work) await rm(work, { recursive: true, force: true, maxRetries: 5 });
});

describe('the installed package', () => {
  it('holds only the four published files and no dependencies', async () => {
    const installed = path.join(app, 'node_modules', 'keeprate-cli');
    const files = await readdir(installed, { recursive: true });
    expect(files.map((f) => f.replaceAll('\\', '/')).sort()).toEqual(
      ['LICENSE', 'README.md', 'dist', 'dist/keeprate.mjs', 'package.json'].sort(),
    );
    const manifest = JSON.parse(await readFile(path.join(installed, 'package.json'), 'utf8'));
    expect(manifest.dependencies).toBeUndefined();
    const bundle = await readFile(path.join(installed, 'dist', 'keeprate.mjs'), 'utf8');
    expect(bundle.startsWith('#!/usr/bin/env node\n')).toBe(true);
    // Only Node built-ins are imported.
    for (const [, specifier] of bundle.matchAll(/^import[^"']*["']([^"']+)["'];?$/gm)) {
      expect(specifier).toMatch(/^node:/);
    }
  });

  it('answers --version and --help', () => {
    expect(keeprate(demo, ['--version'])).toEqual({ status: 0, stdout: `${VERSION}\n`, stderr: '' });
    const help = keeprate(demo, ['--help']);
    expect(help.status).toBe(0);
    expect(help.stdout).toMatchSnapshot('help');
  });

  it('runs with npx straight from the tarball', () => {
    // A relative path: npx does not accept a drive letter as a package spec.
    const spec = `./${path.basename(tarball)}`;
    expect(tool('npx', ['--yes', spec, '--version'], work).trim()).toBe(VERSION);
  });

  // A managed skills folder of this machine would end up in the output (and in the snapshot).
  describe.skipIf(managedDirs(process.platform).some((dir) => existsSync(dir)))('output', () => {
    it('report', () => {
      const report = keeprate(demo, []);
      expect(report.status).toBe(0);
      expect(report.stderr).toBe('');
      expect(normalise(report.stdout, demo)).toMatchSnapshot('report');
    });

    it('--json', () => {
      const json = keeprate(demo, ['--json']);
      expect(json.status).toBe(0);
      expect(normalise(json.stdout, demo)).toMatchSnapshot('json');
    });

    it('no data', () => {
      const run = keeprate(empty, []);
      expect(run.status).toBe(3);
      expect(normalise(run.stderr, empty)).toMatchSnapshot('no data');
    });
  });

  it('runs every local command without opening a connection', async () => {
    // Loaded into the child before the bundle: any attempt to connect ends it with code 99.
    const guard = path.join(work, 'guard.cjs');
    await writeFile(
      guard,
      `const fail = () => { process.stderr.write('NETWORK USED'); process.exit(99); };
require('node:net').Socket.prototype.connect = fail;
require('node:dns').lookup = fail;
globalThis.fetch = fail;
`,
    );
    const env = { NODE_OPTIONS: `--require ${JSON.stringify(guard.replaceAll('\\', '/'))}` };
    for (const args of [
      [],
      ['--json'],
      ['doctor'],
      ['doctor', '--redacted'],
      ['privacy'],
      ['whoami'],
      ['forget'],
    ]) {
      const run = keeprate(demo, args, env);
      expect(run.status, args.join(' ')).toBe(0);
      expect(run.stderr).not.toContain('NETWORK USED');
    }
    expect(keeprate(demo, ['privacy'], env).stdout).toContain(
      "KeepRate's default command makes zero network requests.",
    );
    // The guard does work: the same commands with the network would have ended here.
    const home = { ...env, KEEPRATE_SITE: 'http://localhost:9', KEEPRATE_API: 'http://localhost:9' };
    expect(keeprate(demo, ['share', '--dry-run'], home).status).toBe(99);
  });

  it('trusts none but its embedded keys', async () => {
    // Correctly signed data, but with a key the published build does not know.
    const site = new FakeWeb({ now: new Date() });
    const server: Server = createServer((request, response) => {
      const file = site.files.get((request.url ?? '').replace('/data/v1/', ''));
      response.writeHead(file ? 200 : 404).end(file ? Buffer.from(file) : '');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      // Not spawnSync: the server lives in this process and must be able to answer.
      const run = await new Promise<Run>((resolve) => {
        const bin = path.join(app, 'node_modules', 'keeprate-cli', 'dist', 'keeprate.mjs');
        const env = {
          ...childEnv(demo, cleanEnv()),
          NO_COLOR: '1',
          KEEPRATE_SITE: origin,
          KEEPRATE_API: origin,
        };
        execFile(
          process.execPath,
          [bin, 'share', '--dry-run'],
          { cwd: demo.cwd, env },
          (error, stdout, stderr) => resolve({ status: error ? Number(error.code) : 0, stdout, stderr }),
        );
      });
      expect(run.status).toBe(4);
      expect(run.stdout).toBe('');
      expect(run.stderr).toContain('WARNING: using non-default servers');
      expect(run.stderr).toContain('unknown_key');
    } finally {
      server.close();
    }
  });

  // The published binary only trusts the real keys, so the share path (signature check, inline worker
  // threads, request) is run from a bundle of the same sources that trusts a test key.
  // KR_SMOKE_NODE picks another Node binary, e.g. a Node 20.11 one.
  it('shares from a bundle, against a local server', async () => {
    const web = webFor(demo, { now: new Date() });
    const lengths: [string | undefined, number][] = [];
    let origin = '';
    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const body = Buffer.concat(chunks);
      if (request.method === 'POST') lengths.push([request.headers['content-length'], body.length]);
      const reply = await web.fetch(`${origin}${request.url}`, {
        method: request.method as string,
        body,
        headers: {
          Authorization: request.headers.authorization ?? '',
          'X-KeepRate-Client': String(request.headers['x-keeprate-client']),
          'X-KeepRate-PoW': String(request.headers['x-keeprate-pow']),
        },
      });
      response.writeHead(reply.status).end(Buffer.from(await reply.arrayBuffer()));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const bundle = path.join(work, 'keeprate-test.mjs');
      const local = { site: origin, api: origin };
      await build({
        absWorkingDir: PACKAGE,
        entryPoints: ['src/main.ts'],
        outfile: bundle,
        bundle: true,
        platform: 'node',
        format: 'esm',
        target: 'node20.11',
        define: {
          ...defines(),
          __KR_BUILD__: JSON.stringify(testBuild({ origins: { production: local, staging: local } })),
        },
      });
      const node = process.env.KR_SMOKE_NODE || process.execPath;
      const env = { ...childEnv(demo, cleanEnv()), NO_COLOR: '1' };
      const cli = (args: string[]) =>
        new Promise<Run>((resolve) => {
          execFile(node, [bundle, ...args], { cwd: demo.cwd, env }, (error, stdout, stderr) =>
            resolve({ status: error ? Number(error.code) : 0, stdout, stderr }),
          );
        });

      const dry = await cli(['share', '--dry-run', '--json']);
      expect(dry.status, dry.stderr).toBe(0);
      const { sha256 } = JSON.parse(dry.stdout);
      const sent = await cli(['share', '--confirm', sha256.slice(0, 16)]);
      expect(sent.status, sent.stderr).toBe(0);
      expect(sent.stderr).toBe('');
      expect(sent.stdout).toContain("Thanks! You're founding contributor #1.");
      expect(lengths).toEqual([[String(lengths[0]?.[1]), lengths[0]?.[1]]]);
      expect((await cli(['whoami', '--remote'])).stdout).toContain('"contributor_no": 1');
      expect((await cli(['forget'])).stdout).toContain('Deleted');
    } finally {
      server.close();
    }
  });
});
