// Runs the CLI in-process against a testkit home, with a fake terminal, clock, browser launcher and web.
import { generateKeyPairSync, type KeyObject, sign } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  bodyHash,
  type CatalogEntry,
  parseAuthorizationHeader,
  publicInstallId,
  type RemoteConfig,
  sha256Sync,
  toHex,
  validatePayload,
  verifyPow,
} from '@keeprate/protocol';
import type { ClaudeHome } from '@keeprate/testkit';
import { BUILD, type BuildInfo } from '../src/build-info';
import type { Child, Io, SpawnFn } from '../src/context';
import { locations } from '../src/paths';
import { run } from '../src/run';

export const API = 'https://api.keeprate.test';
export const SITE = BUILD.origins.production.site;
export const STAGING_SITE = BUILD.origins.staging.site;

export interface KeyPair {
  keyId: string;
  privateKey: KeyObject;
  /** base64 raw 32 bytes, as in jobs/keys/public-keys.json. */
  publicKey: string;
}

export function makeKey(keyId: string): KeyPair {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  return { keyId, privateKey, publicKey: raw.toString('base64') };
}

export const PRODUCTION_KEY = makeKey('kr-test-prod');
export const STAGING_KEY = makeKey('kr-test-stg');

const slot = ({ keyId, publicKey }: KeyPair) => ({ keyId, publicKey });

export function testBuild(overrides: Partial<BuildInfo> = {}): BuildInfo {
  return {
    version: '1.0.0',
    origins: {
      production: { site: SITE, api: API },
      staging: { site: STAGING_SITE, api: 'https://api-staging.keeprate.test' },
    },
    publicKeys: {
      production: { current: slot(PRODUCTION_KEY), revoked: [] },
      staging: { current: slot(STAGING_KEY) },
    },
    ...overrides,
  };
}

/** A catalog entry for every skill of the home that has a well-defined fingerprint, except `secret` ones. */
export function catalogEntries(home: ClaudeHome, secret: readonly string[] = []): CatalogEntry[] {
  const seen = new Set<string>();
  return home.expected.skills.flatMap((skill, index) => {
    const fp = skill.fingerprint;
    if (!fp || secret.includes(skill.invokeName) || seen.has(fp)) return [];
    seen.add(fp);
    return [
      {
        id: `gh:fx-lab/skills:skills/s${index}`,
        n: 'x',
        fp,
        r: 'fx-lab/skills',
        p: `skills/s${index}`,
        st: 1,
      },
    ];
  });
}

export const CONFIG: RemoteConfig = {
  schema: 1,
  submissionsPaused: false,
  powBits: 16,
  minClientVersion: '1.0.0',
  message: null,
};

export interface Request {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: Uint8Array;
}

export interface SiteOptions {
  now: Date;
  entries?: CatalogEntry[];
  config?: Partial<RemoteConfig> | Record<string, unknown>;
  catalog?: Record<string, unknown>;
  key?: KeyPair;
  /** Age of the manifest in days. */
  age?: number;
}

/** A fake internet: the signed static site and an API that behaves like the Worker. */
export class FakeWeb {
  readonly requests: Request[] = [];
  readonly files = new Map<string, Uint8Array>();
  readonly snapshots = new Map<string, Record<string, unknown>>();
  contributor = 0;
  /** Replaces the API's answer. */
  apiOverride: ((request: Request) => Response | Promise<Response>) | undefined;
  down = false;

  constructor(readonly options: SiteOptions) {
    this.publish();
  }

  /** (Re)signs the site data. */
  publish(changes: Partial<SiteOptions> = {}): void {
    const {
      now,
      entries = [],
      config = {},
      catalog,
      key = PRODUCTION_KEY,
      age = 0,
    } = { ...this.options, ...changes };
    const generatedAt = new Date(now.getTime() - age * 86_400_000 - 60_000).toISOString();
    const data = {
      'config.json': { ...CONFIG, ...config },
      'catalog.json': catalog ?? { schema: 1, generatedAt, entries, plugins: {}, locks: {} },
    };
    const files: Record<string, { sha256: string; bytes: number }> = {};
    for (const [name, value] of Object.entries(data)) {
      const bytes = Buffer.from(JSON.stringify(value));
      this.files.set(name, bytes);
      files[name] = { sha256: toHex(sha256Sync(bytes)), bytes: bytes.length };
    }
    const manifest = Buffer.from(JSON.stringify({ schema: 1, generatedAt, keyId: key.keyId, files }));
    this.files.set('manifest.json', manifest);
    this.files.set('manifest.json.sig', Buffer.from(sign(null, manifest, key.privateKey).toString('base64')));
  }

  readonly fetch = (async (input: string, init: RequestInit = {}) => {
    const url = String(input);
    const request: Request = {
      method: init.method ?? 'GET',
      url,
      headers: { ...(init.headers as Record<string, string>) },
      body: (init.body as Uint8Array | undefined) ?? new Uint8Array(0),
    };
    this.requests.push(request);
    if (this.down) throw new TypeError('fetch failed');
    const data = /\/data\/v1\/(.+)$/.exec(url)?.[1];
    if (data !== undefined) {
      const bytes = this.files.get(data);
      return bytes ? new Response(Buffer.from(bytes)) : new Response('not found', { status: 404 });
    }
    return this.apiOverride ? this.apiOverride(request) : this.api(request);
  }) as unknown as typeof fetch;

  private async api(request: Request): Promise<Response> {
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    const secret = parseAuthorizationHeader(request.headers.Authorization);
    if (!secret) return json(401, { ok: false, error: 'unauthorized', message: 'no' });
    const id = await publicInstallId(secret);
    if (request.method === 'POST') {
      const pow = await verifyPow({
        header: request.headers['X-KeepRate-PoW'],
        nowSeconds: Math.floor(this.options.now.getTime() / 1000),
        publicInstallId: id,
        bodyHashHex: await bodyHash(request.body),
        minBits: 16,
      });
      if (!pow.ok) return json(403, { ok: false, error: 'pow_invalid', message: pow.reason });
      const checked = validatePayload(JSON.parse(Buffer.from(request.body).toString('utf8')), {
        clientHeader: request.headers['X-KeepRate-Client'],
      });
      if (!checked.ok) return json(400, { ok: false, error: 'bad_request', message: checked.path });
      this.snapshots.set(id, { contributor_no: ++this.contributor, ...checked.value });
      return json(200, { ok: true, contributor: this.contributor, day: '2026-12-20', refreshHours: 2 });
    }
    const missing = () => json(404, { ok: false, error: 'not_found', message: '' });
    if (request.method === 'DELETE') {
      return this.snapshots.delete(id) ? new Response(null, { status: 204 }) : missing();
    }
    const snapshot = this.snapshots.get(id);
    return snapshot ? json(200, { ok: true, snapshot }) : missing();
  }
}

export interface Spawned {
  command: string;
  args: readonly string[];
  options: Record<string, unknown>;
}

export function fakeSpawn(spawned: Spawned[], result: 'spawn' | 'error' = 'spawn'): SpawnFn {
  return (command, args, options) => {
    spawned.push({ command, args, options: options as Record<string, unknown> });
    const child = new EventEmitter() as EventEmitter & Child;
    child.unref = () => {};
    queueMicrotask(() => child.emit(result, new Error('ENOENT')));
    return child;
  };
}

export interface RunOptions {
  env?: Record<string, string | undefined>;
  web?: FakeWeb;
  build?: Partial<BuildInfo>;
  now?: Date;
  stdinTTY?: boolean;
  outTTY?: boolean;
  answer?: string;
  cwd?: string;
  io?: Partial<Io>;
}

export interface Result {
  code: number;
  stdout: string;
  stderr: string;
  questions: string[];
  spawned: Spawned[];
}

export async function runCli(home: ClaudeHome, argv: string[], options: RunOptions = {}): Promise<Result> {
  let stdout = '';
  let stderr = '';
  const questions: string[] = [];
  const spawned: Spawned[] = [];
  const io: Io = {
    argv,
    env: { ...home.env, NO_COLOR: '1', ...options.env },
    cwd: options.cwd ?? home.cwd,
    platform: process.platform,
    out: { write: (text: string) => (stdout += text), isTTY: options.outTTY ?? false },
    err: { write: (text: string) => (stderr += text), isTTY: options.outTTY ?? false },
    stdinIsTTY: options.stdinTTY ?? false,
    ask: async (question) => {
      questions.push(question);
      return options.answer ?? '';
    },
    now: () => options.now ?? home.now,
    fetch:
      options.web?.fetch ??
      (() => {
        throw new Error('this test expects no network');
      }),
    spawn: fakeSpawn(spawned),
    build: testBuild(options.build),
    managedDirs: [home.managedDir],
    ...options.io,
  };
  const code = await run(io);
  return { code, stdout, stderr, questions, spawned };
}

export const identityFile = (home: ClaudeHome): string => locations(home.env, process.platform).identityFile;

/** A web whose catalog knows every skill of the home. */
export function webFor(home: ClaudeHome, options: Partial<SiteOptions> = {}): FakeWeb {
  return new FakeWeb({ now: home.now, entries: catalogEntries(home), ...options });
}

/** Anything a terminal would interpret: controls (except newline), ANSI, bidi and zero-width characters. */
export const FORBIDDEN_CHARS =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching them is the point
  /[\x00-\x09\x0b-\x1f\x7f-\x9f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;
