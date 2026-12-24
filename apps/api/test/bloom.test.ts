// Spec 7.2 step 9: catalog membership through the signed bloom filter.
import { env } from 'cloudflare:workers';
import { selectKeyRing } from '@keeprate/protocol';
import { describe, expect, it, vi } from 'vitest';
import publicKeys from '../../../jobs/keys/public-keys.json';
import { BLOOM_RECHECK_MS, BLOOM_RETRY_MS, BLOOM_TTL_MS, createBloomSource, keyRing } from '../src/bloom';
import {
  clockedApp,
  type ErrorBody,
  harness,
  IDS,
  makePayload,
  makeSite,
  newSecret,
  SITE,
  START,
  snapshotRequest,
  submitRequest,
} from './helpers';
import { consoleLines } from './registry';

const NEW_ID = 'gh:newcomer/repo:skills/fresh';
const withNew = makePayload({
  skills: [...IDS, NEW_ID].map((id) => ({ id, used: false, uses: 0, eligible: true, method: 'fp' })),
});

type Site = Awaited<ReturnType<typeof makeSite>>;

function run(site: Site) {
  const { app, clock, requested } = clockedApp((url, init) => site.fetcher(url, init));
  const h = harness({ KR_PUBLIC_KEYS_JSON: site.publicKeys });
  /** Submits as a new install and returns the response with what was stored as ids_verified. */
  const submit = async (payload = makePayload()) => {
    const secret = newSecret();
    const request = await submitRequest({ secret, payload, nowMs: clock.now });
    const response = await app.fetch(request, h.env);
    if (response.status !== 200) return { response, verified: undefined };
    const read = await app.fetch(snapshotRequest('GET', secret), h.env);
    const { snapshot } = (await read.json()) as { snapshot: { ids_verified: number } };
    return { response, verified: snapshot.ids_verified };
  };
  return { clock, requested, h, submit };
}

describe('catalog membership', () => {
  it('marks a submission verified when every ID is in the signed filter', async () => {
    const site = await makeSite();
    const { submit, requested } = run(site);
    expect((await submit()).verified).toBe(1);
    expect(requested).toEqual([
      `${SITE}/data/v1/manifest.json`,
      `${SITE}/data/v1/manifest.json.sig`,
      `${SITE}/data/v1/catalog-ids.bloom`,
    ]);
  });

  it('rejects an unknown ID by position, without echoing it or touching D1', async () => {
    const site = await makeSite();
    const { submit, h } = run(site);
    const { response } = await submit(withNew);
    expect(response.status).toBe(400);
    const text = await response.text();
    expect(text).not.toContain('newcomer');
    const index = withNew.skills.findIndex((skill) => skill.id === NEW_ID);
    expect((JSON.parse(text) as ErrorBody).message).toBe(
      `invalid field: skills[${index}].id (not_in_catalog)`,
    );
    expect(h.executed).toEqual([]);
  });

  it('loads once per isolate and again after an hour', async () => {
    const site = await makeSite();
    const { submit, requested, clock } = run(site);
    await submit();
    clock.now += BLOOM_TTL_MS - 1;
    await submit();
    expect(requested).toHaveLength(3);
    clock.now += 1;
    expect((await submit()).verified).toBe(1);
    expect(requested).toHaveLength(6);
  });

  it('reloads for an unknown ID once the filter is a few minutes old', async () => {
    const site = await makeSite();
    const { submit, requested, clock } = run(site);
    await submit();
    await site.publish([...IDS, NEW_ID], START);
    // Too soon: the cached filter decides, so unknown IDs cannot force a download per request.
    expect((await submit(withNew)).response.status).toBe(400);
    expect(requested).toHaveLength(3);
    clock.now += BLOOM_RECHECK_MS;
    expect((await submit(withNew)).verified).toBe(1);
    expect(requested).toHaveLength(6);
  });

  it('still rejects an ID that a reload does not know, or cannot check', async () => {
    const site = await makeSite();
    const { submit, clock } = run(site);
    await submit();
    clock.now += BLOOM_RECHECK_MS;
    expect((await submit(withNew)).response.status).toBe(400);
    clock.now += BLOOM_RECHECK_MS;
    site.files.clear();
    expect((await submit(withNew)).response.status).toBe(400);
    expect((await submit()).verified).toBe(1);
  });

  it('needs no filter for an empty skill list', async () => {
    const site = await makeSite();
    const { submit, requested } = run(site);
    expect((await submit(makePayload({ skills: [] }))).verified).toBe(1);
    expect(requested).toEqual([]);
  });
});

describe('an unusable filter', () => {
  const unverified = async (site: Site, logged?: RegExp) => {
    const { submit } = run(site);
    const before = consoleLines.length;
    expect((await submit(withNew)).verified).toBe(0);
    const lines = consoleLines.slice(before);
    if (logged) {
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('"error":"BloomRejected"');
      expect(lines[0]).toMatch(logged);
    } else {
      expect(lines).toEqual([]);
    }
  };

  it.each(['manifest.json', 'manifest.json.sig', 'catalog-ids.bloom'])(
    'is skipped when %s is missing',
    async (file) => {
      const site = await makeSite();
      site.files.delete(file);
      await unverified(site);
    },
  );

  it('is skipped when the signature is wrong', async () => {
    const site = await makeSite();
    const other = await makeSite();
    site.files.set('manifest.json.sig', other.files.get('manifest.json.sig') as Uint8Array);
    await unverified(site, /bad_signature/);
  });

  it('is skipped when the filter does not match the manifest', async () => {
    const site = await makeSite();
    const bytes = new Uint8Array(site.files.get('catalog-ids.bloom') as Uint8Array);
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] as number) ^ 1;
    site.files.set('catalog-ids.bloom', bytes);
    await unverified(site, /does not match/);
  });

  it('is skipped when the manifest is stale', async () => {
    const site = await makeSite({ generatedAt: START - 15 * 86_400_000 });
    await unverified(site, /stale/);
  });

  it("is skipped when the key is not in this environment's ring", async () => {
    const site = await makeSite({ keyId: 'kr-prod-only' });
    site.publicKeys = JSON.stringify({ production: site.ring, staging: (await makeSite()).ring });
    await unverified(site, /unknown_key/);
  });

  it('is skipped when the signed file is not a bloom filter', async () => {
    const site = await makeSite();
    // Re-sign a manifest whose entry matches bytes that are not a filter.
    const source = createBloomSource({ now: () => START, fetch: site.fetcher });
    const garbage = new TextEncoder().encode('not a filter');
    const real = await import('@keeprate/protocol');
    const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
      'sign',
      'verify',
    ])) as CryptoKeyPair;
    const manifest = new TextEncoder().encode(
      JSON.stringify({
        schema: 1,
        generatedAt: new Date(START).toISOString(),
        keyId: 'k',
        files: {
          'catalog-ids.bloom': { sha256: real.toHex(await real.sha256(garbage)), bytes: garbage.length },
        },
      }),
    );
    const signature = await crypto.subtle.sign({ name: 'Ed25519' }, pair.privateKey, manifest);
    site.files.set('manifest.json', manifest);
    site.files.set(
      'manifest.json.sig',
      new TextEncoder().encode(real.base64Encode(new Uint8Array(signature))),
    );
    site.files.set('catalog-ids.bloom', garbage);
    const raw = (await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer;
    const publicKey = real.base64Encode(new Uint8Array(raw));
    const keys = JSON.stringify({ staging: { current: { keyId: 'k', publicKey } } });
    const before = consoleLines.length;
    expect(await source.get({ ...harness().env, KR_PUBLIC_KEYS_JSON: keys })).toBeUndefined();
    expect(consoleLines[before]).toContain('malformed');
  });

  it('survives a fetch that throws or an unusable SITE_ORIGIN', async () => {
    const site = await makeSite();
    const source = createBloomSource({
      now: () => START,
      fetch: () => Promise.reject(new Error('network down')),
    });
    const keys = { ...harness().env, KR_PUBLIC_KEYS_JSON: site.publicKeys };
    expect(await source.get(keys)).toBeUndefined();
    const other = createBloomSource({ now: () => START, fetch: site.fetcher });
    expect(await other.get({ ...keys, SITE_ORIGIN: 'not a url' })).toBeUndefined();
  });

  it('is not downloaded again for a minute after a failure', async () => {
    const site = await makeSite();
    site.files.clear();
    const { submit, requested, clock } = run(site);
    await submit();
    await submit();
    expect(requested).toHaveLength(2);
    await site.publish(IDS, START);
    clock.now += BLOOM_RETRY_MS;
    expect((await submit()).verified).toBe(1);
  });

  it('is never fetched without public keys', async () => {
    const fetcher = vi.fn();
    const source = createBloomSource({ now: () => START, fetch: fetcher });
    expect(await source.get({ ...harness().env, KR_PUBLIC_KEYS_JSON: '{}' })).toBeUndefined();
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('key ring', () => {
  const key = (keyId: string) => ({ current: { keyId, publicKey: `${'A'.repeat(43)}=` } });
  const embedded = { production: key('embedded-prod'), staging: key('embedded-stg') };
  const ids = (vars: { KR_ENV?: string; KR_PUBLIC_KEYS_JSON?: string }) =>
    Object.keys(keyRing({ ...env, KR_PUBLIC_KEYS_JSON: '', ...vars }, embedded).byKeyId);

  it('uses the embedded keys of the current environment', () => {
    expect(ids({ KR_ENV: 'production' })).toEqual(['embedded-prod']);
    expect(ids({ KR_ENV: 'staging' })).toEqual(['embedded-stg']);
  });

  it('lets KR_PUBLIC_KEYS_JSON override them, and trusts nothing if it is unreadable', () => {
    const override = JSON.stringify({ production: key('from-var') });
    expect(ids({ KR_ENV: 'production', KR_PUBLIC_KEYS_JSON: override })).toEqual(['from-var']);
    expect(ids({ KR_ENV: 'production', KR_PUBLIC_KEYS_JSON: '{broken' })).toEqual([]);
  });

  it.each(['production', 'staging'] as const)('embeds the %s ring of jobs/keys/public-keys.json', (name) => {
    const ring = keyRing({ ...env, KR_ENV: name, KR_PUBLIC_KEYS_JSON: '' });
    expect(ring).toEqual(selectKeyRing(publicKeys, { env: name }));
    const { current } = publicKeys[name];
    expect(ring.byKeyId[current.keyId]).toBe(current.publicKey);
  });

  it('embeds the next production key, so rotation needs no redeploy first', () => {
    const ring = keyRing({ ...env, KR_ENV: 'production', KR_PUBLIC_KEYS_JSON: '' });
    const { current, next, revoked } = publicKeys.production;
    expect(ring.byKeyId).toEqual({ [current.keyId]: current.publicKey, [next.keyId]: next.publicKey });
    expect(ring.revoked).toEqual(revoked);
  });

  it('handles a build without a keys file', () => {
    expect(keyRing({ ...env, KR_PUBLIC_KEYS_JSON: '' }, null).byKeyId).toEqual({});
  });
});

describe('concurrent cold start', () => {
  it('verifies every request that arrives while the filter is still loading', async () => {
    const site = await makeSite();
    const source = createBloomSource({ now: () => START, fetch: site.fetcher });
    const vars = { ...harness().env, KR_PUBLIC_KEYS_JSON: site.publicKeys };
    const [first, second] = await Promise.all([source.get(vars), source.get(vars)]);
    expect(first).toBeDefined();
    expect(second).toBeDefined();
  });
});
