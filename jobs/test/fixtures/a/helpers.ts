// Shared by the a-*.test.ts files: a routed fake fetch, a synthetic GitHub, and a signed synthetic site.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { buildBloom } from '@keeprate/protocol';
import { testKeys } from '../../../src/keys/generate';
import type { KrEnv } from '../../../src/lib/origins';
import { signData } from '../../../src/publish/sign';

export interface Call {
  url: URL;
  method: string;
  headers: Headers;
  body: unknown;
}

export type Handler = (call: Call) => Response | undefined | Promise<Response | undefined>;

export function fakeFetch(...handlers: Handler[]) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const body = typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
    const call = {
      url: new URL(String(input)),
      method: init.method ?? 'GET',
      headers: new Headers(init.headers),
      body,
    };
    calls.push(call);
    for (const handler of handlers) {
      const response = await handler(call);
      if (response) return response;
    }
    return new Response('{"message":"Not Found"}', { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

export const json = (data: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });

export const noSleep = async (): Promise<void> => {};

export const tempDir = (): string => mkdtempSync(join(tmpdir(), 'kr-a-'));

export function writeAll(dir: string, files: Record<string, string | Uint8Array>): string {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  return dir;
}

export interface WorldRepo {
  meta: Record<string, unknown> & { full_name: string; default_branch: string };
  truncated?: boolean;
  files: Record<string, string>;
  /** Extra tree entries (symlinks, oversized blobs). */
  extraTree?: { path: string; mode: string; type: string; sha: string; size: number }[];
}

export interface World {
  repos: Record<string, WorldRepo>;
  search: Record<string, Record<string, unknown>[]>;
}

export function loadWorld(): World {
  return JSON.parse(readFileSync(new URL('./world.json', import.meta.url), 'utf8')) as World;
}

export const fixturePath = (name: string): string => join(import.meta.dirname, name);

const sha = (text: string): string => `sha-${text.length}-${Buffer.from(text).toString('base64url').slice(-12)}`;

/** api.github.com and raw.githubusercontent.com over a World, with ETags. */
export function githubHandler(world: World): Handler {
  const find = (name: string) =>
    Object.entries(world.repos).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
  const conditional = (call: Call, etag: string, data: unknown) =>
    call.headers.get('if-none-match') === etag
      ? new Response(null, { status: 304, headers: { etag } })
      : json(data, 200, { etag });
  return (call) => {
    const { hostname, pathname, searchParams } = call.url;
    if (hostname === 'raw.githubusercontent.com') {
      const [, owner, name, , ...rest] = pathname.split('/').map(decodeURIComponent);
      const content = find(`${owner}/${name}`)?.files[rest.join('/')];
      return content === undefined ? new Response('404', { status: 404 }) : new Response(content);
    }
    if (hostname !== 'api.github.com') return undefined;
    if (pathname === '/search/repositories') {
      const items = world.search[searchParams.get('q') ?? ''] ?? [];
      return json({ items: searchParams.get('page') === '1' ? items : [] });
    }
    const match = /^\/repos\/([^/]+\/[^/]+)(\/git\/trees\/[^/]+)?$/.exec(pathname);
    if (!match) return undefined;
    const repo = find(match[1] as string);
    if (!repo) return json({ message: 'Not Found' }, 404);
    if (!match[2]) return conditional(call, `"m-${match[1]}"`, repo.meta);
    const tree = [
      ...Object.entries(repo.files).map(([path, content]) => ({
        path,
        mode: '100644',
        type: 'blob',
        sha: sha(content),
        size: Buffer.byteLength(content),
      })),
      ...(repo.extraTree ?? []),
    ];
    return conditional(call, `"t-${match[1]}"`, { truncated: repo.truncated === true, tree });
  };
}

export const keys = testKeys();

/** The clock of the signed fixtures. Whatever verifies them gets this as `now`, never the machine's clock. */
export const FIXTURE_NOW = new Date('2026-12-24T00:00:00.000Z');

/** A directory of signed data files, as `sign` leaves it in dist/data/v1. */
export async function signedData(
  files: Record<string, string | Uint8Array>,
  options: { env?: KrEnv; generatedAt?: string } = {},
): Promise<string> {
  const env = options.env ?? 'production';
  const dir = writeAll(tempDir(), files);
  const generatedAt = options.generatedAt ?? FIXTURE_NOW.toISOString();
  await signData({
    dataDir: dir,
    env,
    privateKeyPem: keys.privatePem[env],
    publicKeys: keys.publicKeys,
    generatedAt,
    now: new Date(generatedAt),
  });
  return dir;
}

export function catalogFiles(ids: string[]): Record<string, string | Uint8Array> {
  const entries = ids.map((id) => ({ id, n: 'x', fp: '0'.repeat(32), r: 'a/b', p: 'x', st: 1 }));
  return {
    'catalog.json': JSON.stringify({ schema: 1, generatedAt: '2026-12-24T00:00:00.000Z', entries, plugins: {}, locks: {} }),
    'catalog-ids.bloom': buildBloom(ids),
    'config.json': '{"schema":1}',
    'skills/0a.json': '{}',
  };
}

/** Serves `<site>/data/v1/**` from a directory. */
export function siteHandler(site: string, dir: string): Handler {
  const prefix = `${new URL(site).pathname.replace(/\/$/, '')}/data/v1/`;
  return (call) => {
    if (call.url.origin !== new URL(site).origin || !call.url.pathname.startsWith(prefix)) return undefined;
    const name = call.url.pathname.slice(prefix.length);
    const present = readdirSync(dir, { recursive: true }).map((f) => String(f).replaceAll('\\', '/'));
    return present.includes(name)
      ? new Response(new Uint8Array(readFileSync(join(dir, name))))
      : new Response('404', { status: 404 });
  };
}

export const ORIGINS = {
  production: { site: 'https://site.example', api: 'https://api.example' },
  staging: { site: 'https://staging.site.example', api: 'https://staging.api.example' },
};

export function originsFile(): string {
  return join(writeAll(tempDir(), { 'origins.json': JSON.stringify(ORIGINS) }), 'origins.json');
}

export function publicKeysFile(): string {
  return join(writeAll(tempDir(), { 'public-keys.json': JSON.stringify(keys.publicKeys) }), 'public-keys.json');
}
