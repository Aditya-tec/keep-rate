// CLI against the real Worker (spec 13.2, "share flow against a local wrangler dev API"): share,
// whoami --remote, forget. Slow and needs wrangler, so it runs only with CLI_INTEGRATION=1:
//   CLI_INTEGRATION=1 pnpm --filter keeprate-cli test integration
// Everything is local: a signed synthetic site served from this process, D1 in a temporary folder.
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { randomBytes, sign } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { type AddressInfo, createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBloom, sha256Sync, toHex, validatePayload } from '@keeprate/protocol';
import { type ClaudeHome, makeClaudeHome } from '@keeprate/testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BUILD } from '../src/build-info';
import { catalogEntries, FakeWeb, identityFile, makeKey, type RunOptions, runCli } from './helpers';

const enabled = process.env.CLI_INTEGRATION === '1';
const API_DIR = fileURLToPath(new URL('../../../apps/api/', import.meta.url));
const WRANGLER = path.join(API_DIR, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const KEY = makeKey('kr-integration');
const POW_BITS = 8;

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createTcpServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

/** Ends wrangler and the workerd processes it started. */
function stop(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return;
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(child.pid), '/t', '/f']);
    else process.kill(-child.pid, 'SIGTERM');
  } catch {
    // Already gone.
  }
}

describe.skipIf(!enabled)('against wrangler dev', () => {
  let home: ClaudeHome;
  let state: string;
  let site: Server;
  let worker: ChildProcess;
  let log = '';
  let options: RunOptions;

  beforeAll(async () => {
    home = await makeClaudeHome('demo', { now: new Date() });
    state = await mkdtemp(path.join(tmpdir(), 'kr-int-'));

    // The signed site: manifest, config, catalog and the bloom filter the Worker checks IDs against.
    const entries = catalogEntries(home);
    const data = new FakeWeb({
      now: new Date(),
      entries,
      key: KEY,
      config: { powBits: 16, minClientVersion: '0.0.0' },
    });
    const bloom = buildBloom(entries.map((entry) => entry.id));
    const manifest = JSON.parse(data.files.get('manifest.json')?.toString() ?? '');
    manifest.files['catalog-ids.bloom'] = { sha256: toHex(sha256Sync(bloom)), bytes: bloom.length };
    const manifestBytes = Buffer.from(JSON.stringify(manifest));
    data.files.set('catalog-ids.bloom', bloom);
    data.files.set('manifest.json', manifestBytes);
    data.files.set(
      'manifest.json.sig',
      Buffer.from(sign(null, manifestBytes, KEY.privateKey).toString('base64')),
    );
    site = createServer((request, response) => {
      const file = data.files.get((request.url ?? '').split('?')[0]?.replace('/data/v1/', '') ?? '');
      response.writeHead(file ? 200 : 404).end(file ? Buffer.from(file) : '');
    });
    await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
    const siteOrigin = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
    const port = await freePort();
    const apiOrigin = `http://127.0.0.1:${port}`;

    const persist = ['--local', '--env', 'staging', '--persist-to', state];
    const env = { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' };
    execFileSync(process.execPath, [WRANGLER, 'd1', 'migrations', 'apply', 'keeprate-staging', ...persist], {
      cwd: API_DIR,
      env,
      stdio: 'pipe',
    });
    const secret = () => randomBytes(32).toString('base64');
    const keys = JSON.stringify({ staging: { current: { keyId: KEY.keyId, publicKey: KEY.publicKey } } });
    const vars = {
      KR_POW_BITS: String(POW_BITS),
      KR_MIN_CLIENT: '0.0.0',
      KR_PUBLIC_KEYS_JSON: keys,
      SITE_ORIGIN: siteOrigin,
      KR_PEPPER: secret(),
      KR_NET_MASTER: secret(),
      KR_RL_KEY: secret(),
    };
    worker = spawn(
      process.execPath,
      [
        WRANGLER,
        'dev',
        ...persist,
        '--ip',
        '127.0.0.1',
        '--port',
        String(port),
        '--inspector-port',
        String(await freePort()),
        ...Object.entries(vars).flatMap(([name, value]) => ['--var', `${name}:${value}`]),
      ],
      { cwd: API_DIR, env, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    worker.stdout?.on('data', (chunk) => (log += chunk));
    worker.stderr?.on('data', (chunk) => (log += chunk));

    const deadline = Date.now() + 90_000;
    for (;;) {
      try {
        if ((await fetch(`${apiOrigin}/v1/health`)).ok) break;
      } catch {
        // Not listening yet.
      }
      if (Date.now() > deadline || worker.exitCode !== null)
        throw new Error(`wrangler did not start:\n${log}`);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }

    options = {
      env: { KEEPRATE_SITE: siteOrigin, KEEPRATE_API: apiOrigin },
      now: new Date(),
      io: {
        now: () => new Date(),
        fetch: (input, init) => fetch(input, init),
        // The local server stands in for staging, so the staging key ring applies.
        build: {
          version: BUILD.version,
          origins: { production: BUILD.origins.production, staging: { site: siteOrigin, api: apiOrigin } },
          publicKeys: { staging: { current: { keyId: KEY.keyId, publicKey: KEY.publicKey } } },
        },
      },
    };
  }, 180_000);

  afterAll(async () => {
    if (worker) stop(worker);
    site?.close();
    await home?.cleanup();
    if (state)
      await rm(state, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }).catch(() => {});
  });

  it('share, whoami --remote, forget, then nothing is stored', async () => {
    const dry = await runCli(home, ['share', '--dry-run', '--json'], options);
    expect(dry.code, dry.stderr).toBe(0);
    const { payload, sha256 } = JSON.parse(dry.stdout);
    expect(validatePayload(payload, { clientHeader: `cli/${BUILD.version}` }).ok).toBe(true);
    expect(payload.skills.length).toBeGreaterThan(20);

    const sent = await runCli(home, ['share', '--confirm', sha256.slice(0, 16)], options);
    expect(sent.code, `${sent.stderr}\n${log}`).toBe(0);
    expect(sent.stdout).toContain("Thanks! You're founding contributor #1.");

    const stored = await runCli(home, ['whoami', '--remote'], options);
    expect(stored.code, stored.stderr).toBe(0);
    const snapshot = JSON.parse(stored.stdout.slice(stored.stdout.indexOf('{')));
    expect(snapshot).toMatchObject({
      contributor_no: 1,
      client: `cli/${BUILD.version.split('.').slice(0, 2).join('.')}`,
      n_installed: payload.totals.installed,
      n_eligible: payload.totals.eligible,
      n_used: payload.totals.used,
      // The Worker verified the signed bloom filter from our site.
      ids_verified: 1,
    });
    expect(snapshot.skills).toEqual(payload.skills);

    // A second share within ten minutes is throttled.
    const again = await runCli(home, ['share', '--confirm', sha256.slice(0, 16)], options);
    expect(again.code).toBe(7);

    const identity = await readFile(identityFile(home), 'utf8');
    const forgotten = await runCli(home, ['forget'], options);
    expect(forgotten.code, forgotten.stderr).toBe(0);
    expect(forgotten.stdout).toBe('Deleted: your snapshot on the server and the local identity.\n');

    // The same secret again: the server answers 404.
    await writeFile(identityFile(home), identity);
    const gone = await runCli(home, ['whoami', '--remote'], options);
    expect(gone.code).toBe(0);
    expect(gone.stdout).toBe('The server has nothing stored for this identity.\n');
    const twice = await runCli(home, ['forget'], options);
    expect(twice.stdout).toBe('The server had nothing stored for you. The local identity was deleted.\n');
  }, 120_000);
});
