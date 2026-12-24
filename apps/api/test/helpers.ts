// Builders for valid requests, a signed synthetic site, and spies for D1 and the rate limiters.
import { env as workerEnv } from 'cloudflare:workers';
import {
  base64Encode,
  bodyHash,
  buildBloom,
  buildPayload,
  canonicalPayloadJson,
  formatAuthorizationHeader,
  formatPowHeader,
  generateSecret,
  type PayloadInput,
  type PayloadV1,
  parseSecret,
  powHour,
  publicInstallId,
  sha256,
  solvePow,
  toHex,
  utf8Encode,
} from '@keeprate/protocol';
import { type App, createApp } from '../src/app';
import type { FetchLike } from '../src/bloom';
import type { Env, RateLimiter } from '../src/env';
import { usedSecrets } from './registry';

export const API = 'https://api.test';
export const SITE = 'https://staging.keeprate-app.pages.dev';
/** 2026-12-24T12:30:00Z */
export const START = Date.UTC(2026, 11, 24, 12, 30);
export const IP = '203.0.113.7';

export const IDS = [
  'gh:acme/skills:skills/alpha',
  'gh:acme/skills:skills/beta',
  'gh:example/tools:skills/gamma',
];

export function newSecret(): string {
  const secret = generateSecret(crypto.getRandomValues(new Uint8Array(32)));
  usedSecrets.add(secret);
  return secret;
}

export function makePayload(overrides: Partial<PayloadInput> = {}): PayloadV1 {
  return buildPayload({
    client: 'cli/1.0.0',
    observedDays: 30,
    activeDays: 12,
    sources: 3,
    totals: { installed: 10, eligible: 8, used: 3 },
    unmatched: 2,
    skills: IDS.map((id, i) => ({ id, used: i === 0, uses: i === 0 ? 4 : 0, eligible: true, method: 'fp' })),
    ...overrides,
  });
}

export async function powFor(
  secret: string,
  body: Uint8Array,
  options: { nowMs?: number; hour?: number; bits?: number } = {},
): Promise<string> {
  const bytes = parseSecret(secret);
  if (!bytes) throw new Error('not a secret');
  const hour = options.hour ?? powHour(Math.floor((options.nowMs ?? START) / 1000));
  const nonce = solvePow({
    hour,
    publicInstallId: await publicInstallId(bytes),
    bodyHashHex: await bodyHash(body),
    bits: options.bits ?? 8,
  });
  return formatPowHeader(hour, nonce);
}

export interface SubmitOptions {
  secret?: string;
  /** Raw body; defaults to the canonical JSON of `payload`. */
  body?: string | Uint8Array;
  /** Sent instead of `body` on the wire; the proof of work still covers `body`. */
  stream?: ReadableStream<Uint8Array>;
  payload?: PayloadV1;
  ip?: string | null;
  nowMs?: number;
  bits?: number;
  /** Replaces or (with null) removes headers. */
  headers?: Record<string, string | null>;
}

export async function submitRequest(options: SubmitOptions = {}): Promise<Request> {
  const secret = options.secret ?? newSecret();
  const source = options.body ?? canonicalPayloadJson(options.payload ?? makePayload());
  const body = new Uint8Array(typeof source === 'string' ? utf8Encode(source) : source);
  const headers = new Headers({
    'Content-Type': 'application/json',
    'Content-Length': String(body.length),
    Authorization: formatAuthorizationHeader(secret),
    'X-KeepRate-Client': 'cli/1.0.0',
    'X-KeepRate-PoW': await powFor(secret, body, options),
  });
  if (options.ip !== null) headers.set('CF-Connecting-IP', options.ip ?? IP);
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    if (value === null) headers.delete(name);
    else headers.set(name, value);
  }
  return new Request(`${API}/v1/snapshot`, { method: 'POST', headers, body: options.stream ?? body });
}

export function snapshotRequest(
  method: 'GET' | 'DELETE',
  secret: string | null,
  extra: Record<string, string> = {},
): Request {
  const headers = new Headers({ 'CF-Connecting-IP': IP, ...extra });
  if (secret !== null) headers.set('Authorization', formatAuthorizationHeader(secret));
  return new Request(`${API}/v1/snapshot`, { method, headers });
}

export interface StubLimiter extends RateLimiter {
  keys: string[];
  allow: boolean;
}

export function stubLimiter(allow = true): StubLimiter {
  const limiter: StubLimiter = {
    keys: [],
    allow,
    async limit({ key }) {
      limiter.keys.push(key);
      return { success: limiter.allow };
    },
  };
  return limiter;
}

export interface Executed {
  sql: string;
  rowsWritten: number;
}

const REAL = Symbol('real');
const SQL = Symbol('sql');
type Wrapped = D1PreparedStatement & { [REAL]: D1PreparedStatement; [SQL]: string };

/** Records every executed statement with the meta.rows_written that D1 reports for it. */
export function spyDb(real: D1Database): { db: D1Database; executed: Executed[] } {
  const executed: Executed[] = [];
  const record = (sql: string, meta: D1Meta) => executed.push({ sql, rowsWritten: meta.rows_written });

  const wrap = (statement: D1PreparedStatement, sql: string): Wrapped =>
    ({
      [REAL]: statement,
      [SQL]: sql,
      bind: (...values: unknown[]) => wrap(statement.bind(...values), sql),
      async all() {
        const result = await statement.all();
        record(sql, result.meta);
        return result;
      },
      async run() {
        const result = await statement.run();
        record(sql, result.meta);
        return result;
      },
    }) as unknown as Wrapped;

  const db = {
    prepare: (sql: string) => wrap(real.prepare(sql), sql),
    async batch(statements: Wrapped[]) {
      const results = await real.batch(statements.map((statement) => statement[REAL]));
      results.forEach((result, i) => {
        record((statements[i] as Wrapped)[SQL], result.meta);
      });
      return results;
    },
  };
  return { db: db as unknown as D1Database, executed };
}

/** The test Worker's bindings with fresh spies. `env` overrides win. */
export function harness(overrides: Partial<Env> = {}) {
  const rl = stubLimiter();
  const rlRead = stubLimiter();
  const spy = spyDb(workerEnv.DB);
  const env: Env = { ...workerEnv, DB: spy.db, RL: rl, RL_READ: rlRead, ...overrides };
  return { env, rl, rlRead, executed: spy.executed };
}

/** An app with a settable clock. Outbound fetches go to `fetcher`, never to the network. */
export function clockedApp(fetcher?: FetchLike): { app: App; clock: { now: number }; requested: string[] } {
  const clock = { now: START };
  const requested: string[] = [];
  const app = createApp({
    now: () => clock.now,
    fetch: async (url, init) => {
      requested.push(url);
      return fetcher ? fetcher(url, init) : new Response('not found', { status: 404 });
    },
  });
  return { app, clock, requested };
}

export interface SiteOptions {
  ids?: string[];
  generatedAt?: number;
  keyId?: string;
}

/** A signed synthetic SITE_ORIGIN/data/v1/ with a catalog-ID filter. */
export async function makeSite(options: SiteOptions = {}) {
  const keyId = options.keyId ?? 'kr-test-a';
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const raw = (await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer;
  const ring = { current: { keyId, publicKey: base64Encode(new Uint8Array(raw)) } };
  const files = new Map<string, Uint8Array>();

  async function publish(ids: string[], generatedAt: number): Promise<void> {
    const bloom = buildBloom(ids);
    const manifest = utf8Encode(
      JSON.stringify({
        schema: 1,
        generatedAt: new Date(generatedAt).toISOString(),
        keyId,
        files: { 'catalog-ids.bloom': { sha256: toHex(await sha256(bloom)), bytes: bloom.length } },
      }),
    );
    const signature = await crypto.subtle.sign({ name: 'Ed25519' }, pair.privateKey, manifest);
    files.set('manifest.json', manifest);
    files.set('manifest.json.sig', utf8Encode(`${base64Encode(new Uint8Array(signature))}\n`));
    files.set('catalog-ids.bloom', bloom);
  }

  await publish(options.ids ?? IDS, options.generatedAt ?? START);
  const fetcher: FetchLike = async (url) => {
    const prefix = `${SITE}/data/v1/`;
    const bytes = url.startsWith(prefix) ? files.get(url.slice(prefix.length)) : undefined;
    return bytes ? new Response(new Uint8Array(bytes)) : new Response('not found', { status: 404 });
  };
  return { fetcher, files, publish, publicKeys: JSON.stringify({ staging: ring }), ring };
}

export interface ErrorBody {
  ok: false;
  error: string;
  message: string;
}

export interface SubmitBody {
  ok: true;
  contributor: number;
  day: string;
  refreshHours: number;
}

export async function errorOf(response: Response): Promise<[number, string]> {
  const body = (await response.json()) as ErrorBody;
  return [response.status, body.error];
}
