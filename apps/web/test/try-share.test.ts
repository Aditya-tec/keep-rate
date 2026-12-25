// The parts of sharing from the browser: signed data (SR-08, rollback), the API answers (SR-35), the stored
// identity and the client version.
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { compareVersions, type KeyRing, parseClientId } from '@keeprate/protocol';
import { describe, expect, it } from 'vitest';
import { callApi } from '../src/scripts/try/api';
import { WEB_CLIENT } from '../src/scripts/try/copy';
import type { Fetch } from '../src/scripts/try/http';
import {
  IDENTITY_KEY,
  newIdentity,
  readIdentity,
  type Store,
  saveIdentity,
} from '../src/scripts/try/identity';
import { loadSiteData, type Newest } from '../src/scripts/try/signed-data';
import { formatPayload } from '../src/scripts/try/submit';

const NOW = Date.parse('2026-12-25T12:00:00.000Z');
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const keys: KeyRing = {
  byKeyId: {
    test: Buffer.from(publicKey.export({ format: 'jwk' }).x as string, 'base64url').toString('base64'),
  },
  revoked: [],
};

const CONFIG = { schema: 1, submissionsPaused: false, powBits: 20, minClientVersion: '1.0.0', message: null };
const CATALOG = { schema: 1, generatedAt: '', entries: [], plugins: {}, locks: {} };

function site(
  options: { generatedAt?: string; served?: Record<string, string>; signWith?: typeof privateKey } = {},
) {
  const files: Record<string, string> = {
    'config.json': JSON.stringify(CONFIG),
    'catalog.json': JSON.stringify(CATALOG),
  };
  const manifest = JSON.stringify({
    schema: 1,
    generatedAt: options.generatedAt ?? '2026-12-25T10:00:00.000Z',
    keyId: 'test',
    files: Object.fromEntries(
      Object.entries(files).map(([name, text]) => [
        name,
        { sha256: createHash('sha256').update(text).digest('hex'), bytes: Buffer.byteLength(text) },
      ]),
    ),
  });
  const all: Record<string, string> = {
    'manifest.json': manifest,
    'manifest.json.sig': sign(null, Buffer.from(manifest), options.signWith ?? privateKey).toString('base64'),
    ...files,
    ...options.served,
  };
  const requests: [string, RequestInit][] = [];
  const fetch: Fetch = async (url, init) => {
    requests.push([url, init]);
    const body = all[url.replace('/data/v1/', '')];
    return new Response(body ?? 'gone', { status: body === undefined ? 404 : 200 });
  };
  return { fetch, requests };
}

function memory(initial: string | null = null): Newest & { value: string | null } {
  const store = {
    value: initial,
    read: () => store.value,
    write: (value: string) => {
      store.value = value;
    },
  };
  return store;
}

const load = (fetch: Fetch, newest: Newest = memory()) => loadSiteData({ keys, now: NOW, newest, fetch });

describe('signed public data', () => {
  it('is verified, fetched without cookies or redirects, and its date remembered', async () => {
    const { fetch, requests } = site();
    const newest = memory();
    await expect(load(fetch, newest)).resolves.toEqual({ config: CONFIG, catalog: CATALOG });
    expect(newest.value).toBe('2026-12-25T10:00:00.000Z');
    expect(requests.map(([url]) => url)).toEqual(
      ['manifest.json', 'manifest.json.sig', 'config.json', 'catalog.json'].map((name) => `/data/v1/${name}`),
    );
    for (const [, init] of requests) expect(init).toMatchObject({ credentials: 'omit', redirect: 'error' });
  });

  it('is refused when tampered with, wrongly signed, stale or too large', async () => {
    const other = generateKeyPairSync('ed25519').privateKey;
    for (const options of [
      { served: { 'catalog.json': JSON.stringify({ ...CATALOG, generatedAt: 'x' }) } },
      { served: { 'catalog.json': JSON.stringify(CATALOG) + ' '.repeat(10) } },
      { signWith: other },
      { generatedAt: '2026-12-01T00:00:00.000Z' },
      { generatedAt: '2026-12-28T00:00:00.000Z' },
    ]) {
      await expect(load(site(options).fetch), JSON.stringify(options)).rejects.toMatchObject({
        problem: 'invalid',
      });
    }
    await expect(load(async () => new Response('', { status: 503 }))).rejects.toMatchObject({
      problem: 'unavailable',
    });
    await expect(
      load(async () => {
        throw new TypeError('offline');
      }),
    ).rejects.toMatchObject({ problem: 'unavailable' });
  });

  it('is refused when older than what was accepted before, unless that note cannot be true', async () => {
    const newest = memory('2026-12-25T11:00:00.000Z');
    await expect(load(site().fetch, newest)).rejects.toMatchObject({ problem: 'older' });
    expect(newest.value).toBe('2026-12-25T11:00:00.000Z');
    const damaged = memory('2099-01-01T00:00:00.000Z');
    await expect(load(site().fetch, damaged)).resolves.toBeDefined();
    expect(damaged.value).toBe('2026-12-25T10:00:00.000Z');
  });
});

describe('API answers', () => {
  const answer =
    (status: number, body: string | null = null): Fetch =>
    async () =>
      new Response(body, { status });
  const call = (fetch: Fetch, method: 'GET' | 'POST' | 'DELETE') =>
    callApi(fetch, 'https://api.test', method, 'kr1_x');

  it('trusts only the API’s own success status (SR-35)', async () => {
    expect(await call(answer(200, '{"ok":true}'), 'POST')).toEqual({ kind: 'ok', body: { ok: true } });
    expect(await call(answer(204), 'DELETE')).toEqual({ kind: 'ok', body: undefined });
    expect(await call(answer(200, '<html>captive portal'), 'DELETE')).toEqual({ kind: 'busy' });
    expect(await call(answer(404, '{"error":"not_found"}'), 'DELETE')).toEqual({ kind: 'not_found' });
    expect(await call(answer(404, 'no such page'), 'DELETE')).toMatchObject({
      kind: 'rejected',
      status: 404,
    });
  });

  it('tells a refusal from a server that did not answer', async () => {
    for (const status of [429, 500, 503])
      expect(await call(answer(status), 'POST')).toEqual({ kind: 'busy' });
    expect(await call(answer(403, 'error code: 1027'), 'POST')).toEqual({ kind: 'busy' });
    expect(
      await call(async () => {
        throw new TypeError('offline');
      }, 'POST'),
    ).toEqual({ kind: 'no_answer' });
    expect(await call(answer(400, '{"error":"<b>","message":"bad \\u001b[31m"}'), 'POST')).toEqual({
      kind: 'rejected',
      status: 400,
      code: 'error',
      message: expect.not.stringContaining('\u001b'),
    });
  });

  it('sends the secret only in the Authorization header', async () => {
    let seen: [string, RequestInit] | undefined;
    await call(async (url, init) => {
      seen = [url, init];
      return new Response('{}');
    }, 'GET');
    expect(seen?.[0]).toBe('https://api.test/v1/snapshot');
    expect(seen?.[1]).toMatchObject({
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      headers: { Authorization: 'KeepRate kr1_x' },
    });
  });
});

describe('the stored identity', () => {
  const store = (): Store & { values: Map<string, string> } => {
    const values = new Map<string, string>();
    return {
      values,
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => void values.set(key, value),
      removeItem: (key) => void values.delete(key),
    };
  };

  it('round-trips and ignores what is not one', () => {
    const kept = store();
    const identity = {
      ...newIdentity(new Date(NOW), new Uint8Array(32).fill(7)),
      contributor: 12,
      keySaved: true,
    };
    saveIdentity(kept, identity);
    expect(readIdentity(kept)).toEqual(identity);
    for (const bad of ['', 'null', '{', '{"v":1,"secret":"kr1_short"}', '{"v":2}']) {
      kept.values.set(IDENTITY_KEY, bad);
      expect(readIdentity(kept), bad).toBeUndefined();
    }
  });
});

describe('the web client', () => {
  it('is a valid client id at least as new as the API requires', () => {
    const client = parseClientId(WEB_CLIENT);
    expect(client?.kind).toBe('web');
    const wrangler = readFileSync(new URL('../../api/wrangler.toml', import.meta.url), 'utf8');
    const minimums = [...wrangler.matchAll(/^KR_MIN_CLIENT\s*=\s*"([^"]+)"/gm)].map(
      (match) => match[1] as string,
    );
    expect(minimums.length).toBeGreaterThan(0);
    for (const minimum of minimums) expect(compareVersions(client?.version ?? '', minimum)).not.toBe(-1);
  });

  it('shows a payload as valid JSON, one skill per line', () => {
    const json = '{"v":1,"skills":[{"id":"gh:a/b:c","u":1},{"id":"gh:a/b:d","u":0}]}';
    const shown = formatPayload(json);
    expect(JSON.parse(shown)).toEqual(JSON.parse(json));
    expect(shown.split('\n')).toHaveLength(7);
    expect(formatPayload('{"v":1,"skills":[]}')).toContain('"skills": []');
  });
});
