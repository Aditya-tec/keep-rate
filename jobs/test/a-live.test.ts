import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { main as fetchLive } from '../src/catalog/fetch-live';
import { LiveError } from '../src/lib/live';
import { verifyLive, main as verifyLiveMain } from '../src/publish/verify-live';
import {
  catalogFiles,
  FIXTURE_NOW,
  fakeFetch,
  type Handler,
  keys,
  noSleep,
  originsFile,
  publicKeysFile,
  signedData,
  siteHandler,
  tempDir,
} from './fixtures/a/helpers';

const SITE = 'https://site.example';
const IDS = ['gh:a/b:one', 'gh:a/b:two'];

const options = (handler: Handler, extra: object = {}) => ({
  site: SITE,
  env: 'production' as const,
  publicKeys: keys.publicKeys,
  fetchImpl: fakeFetch(handler).fetchImpl,
  sleep: noSleep,
  now: FIXTURE_NOW,
  ...extra,
});

const kind = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(LiveError);
  return (error as LiveError).kind;
};

describe('verify-live', () => {
  it('accepts the deployment of this run', async () => {
    const generatedAt = FIXTURE_NOW.toISOString();
    const dir = await signedData(catalogFiles(IDS), { generatedAt });
    const site = fakeFetch(siteHandler(SITE, dir));
    await expect(
      verifyLive({
        ...options(siteHandler(SITE, dir)),
        fetchImpl: site.fetchImpl,
        expectGeneratedAt: generatedAt,
      }),
    ).resolves.toEqual({ generatedAt, keyId: 'kr-test-prod-a' });
    expect(site.calls.every((c) => c.url.searchParams.has('t'))).toBe(true);
    await expect(
      verifyLive(options(siteHandler(SITE, dir), { expectGeneratedAt: '2020-01-01T00:00:00Z' })),
    ).rejects.toThrow(/expected 2020/);
  });

  it('rejects tampered data, manifests, stale data and the wrong key', async () => {
    const dir = await signedData(catalogFiles(IDS));
    writeFileSync(join(dir, 'config.json'), '{"schema":2}');
    await expect(verifyLive(options(siteHandler(SITE, dir)))).rejects.toThrow(/config.json does not match/);

    const manifest = await signedData(catalogFiles(IDS));
    const file = join(manifest, 'manifest.json');
    writeFileSync(file, `${readFileSync(file, 'utf8')} `);
    await expect(verifyLive(options(siteHandler(SITE, manifest)))).rejects.toThrow(/bad_signature/);

    const old = await signedData(catalogFiles(IDS), { generatedAt: '2025-01-01T00:00:00.000Z' });
    await expect(verifyLive(options(siteHandler(SITE, old)))).rejects.toThrow(/stale/);
    await expect(verifyLive(options(siteHandler(SITE, old), { allowStale: true }))).resolves.toBeDefined();

    const staging = await signedData(catalogFiles(IDS), { env: 'staging' });
    await expect(verifyLive(options(siteHandler(SITE, staging)))).rejects.toThrow(/unknown_key/);

    const noCatalog = await signedData({ 'catalog.json': 'x' });
    writeFileSync(join(noCatalog, 'manifest.json'), '{}');
    await expect(kind(verifyLive(options(siteHandler(SITE, noCatalog))))).resolves.toBe('invalid');
  });

  it('tells an absent site from an unavailable or broken one', async () => {
    await expect(kind(verifyLive(options(() => undefined)))).resolves.toBe('absent');
    const dns: Handler = () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
    };
    await expect(kind(verifyLive(options(dns)))).resolves.toBe('absent');
    const down: Handler = () => {
      throw new TypeError('fetch failed');
    };
    await expect(kind(verifyLive(options(down)))).resolves.toBe('unavailable');
    await expect(kind(verifyLive(options(() => new Response('', { status: 500 }))))).resolves.toBe(
      'unavailable',
    );

    const dir = await signedData(catalogFiles(IDS));
    const without =
      (name: string): Handler =>
      (call) =>
        call.url.pathname.endsWith(name) ? undefined : siteHandler(SITE, dir)(call);
    await expect(kind(verifyLive(options(without('manifest.json.sig'))))).resolves.toBe('invalid');
    await expect(kind(verifyLive(options(without('catalog.json'))))).resolves.toBe('unavailable');
    const unlisted = await signedData({ 'catalog.json': '{}' });
    const live = verifyLive(options(siteHandler(SITE, unlisted)));
    await expect(live).resolves.toBeDefined();
  });

  it('runs from the environment', async () => {
    const generatedAt = FIXTURE_NOW.toISOString();
    const dir = await signedData(catalogFiles(IDS), { generatedAt });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const deps = {
      originsFile: originsFile(),
      publicKeysFile: publicKeysFile(),
      fetchImpl: fakeFetch(siteHandler(SITE, dir)).fetchImpl,
      now: FIXTURE_NOW,
    };
    await expect(verifyLiveMain({ EXPECT_GENERATED_AT: generatedAt }, deps)).resolves.toBe(0);
    log.mockRestore();
  });
});

describe('catalog:fetch-live', () => {
  const run = async (dir: string) => {
    const outDir = tempDir();
    const warnings: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await fetchLive(
        { KR_ENV: 'production' },
        {
          outDir,
          originsFile: originsFile(),
          publicKeysFile: publicKeysFile(),
          fetchImpl: fakeFetch(siteHandler(SITE, dir)).fetchImpl,
          sleep: noSleep,
          now: FIXTURE_NOW,
          warn: (m) => warnings.push(m),
        },
      );
    } finally {
      log.mockRestore();
    }
    return { outDir, warnings };
  };

  it('writes the verified catalog, bloom and empty details', async () => {
    const files = catalogFiles(IDS);
    const { outDir, warnings } = await run(await signedData(files));
    expect(readFileSync(join(outDir, 'catalog.json'), 'utf8')).toBe(files['catalog.json']);
    expect(readFileSync(join(outDir, 'catalog-ids.bloom'))).toEqual(
      Buffer.from(files['catalog-ids.bloom'] as Uint8Array),
    );
    expect(JSON.parse(readFileSync(join(outDir, 'catalog-details.json'), 'utf8'))).toMatchObject({
      entries: {},
    });
    expect(warnings[0]).toContain('catalog-details.json');
  });

  it('rejects a signed but malformed catalog', async () => {
    const dir = await signedData({ ...catalogFiles(IDS), 'catalog.json': '{"schema":9}' });
    await expect(run(dir)).rejects.toThrow(/malformed/);
  });
});
