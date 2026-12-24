// SR-08: a signature, hash, age or key failure stops the share with exit code 4, before anything is sent.
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type ClaudeHome, makeClaudeHome } from '@keeprate/testkit';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { locations } from '../src/paths';
import {
  type FakeWeb,
  identityFile,
  makeKey,
  PRODUCTION_KEY,
  type RunOptions,
  runCli,
  STAGING_KEY,
  STAGING_SITE,
  testBuild,
  webFor,
} from './helpers';

let home: ClaudeHome;
beforeAll(async () => {
  home = await makeClaudeHome('both-sources-merge');
});
afterAll(() => home.cleanup());

beforeEach(async () => {
  // Cached files would otherwise hide a tampered download.
  const { cacheDir } = locations(home.env, process.platform);
  await import('node:fs/promises').then((fs) => fs.rm(cacheDir, { recursive: true, force: true }));
});

async function expectRejected(web: FakeWeb, reason: RegExp, options: RunOptions = {}): Promise<void> {
  const answer = { web, stdinTTY: true, outTTY: true, answer: 'y', ...options };
  const result = await runCli(home, ['share'], answer);
  expect(result.code).toBe(4);
  expect(result.stderr).toMatch(reason);
  expect(result.stderr).toContain('Nothing was sent.');
  expect(result.questions).toEqual([]);
  expect(web.requests.every((r) => r.method === 'GET')).toBe(true);
  expect(existsSync(identityFile(home))).toBe(false);
}

const replace = (web: FakeWeb, name: string, change: (text: string) => string) =>
  web.files.set(name, Buffer.from(change(web.files.get(name)?.toString() ?? '')));

describe('SR-08', () => {
  it('accepts the intact data', async () => {
    const result = await runCli(home, ['share', '--dry-run'], { web: webFor(home) });
    expect(result.code).toBe(0);
  });

  it('rejects a tampered catalog', async () => {
    const web = webFor(home);
    replace(web, 'catalog.json', (text) => text.replace('fx-lab', 'fx-lbb'));
    await expectRejected(web, /catalog\.json does not match the manifest/);
  });

  it('rejects a catalog or config of the wrong size', async () => {
    const web = webFor(home);
    replace(web, 'config.json', (text) => `${text} `);
    await expectRejected(web, /config\.json is too large/);
  });

  it('rejects a changed manifest and a bad signature', async () => {
    const changed = webFor(home);
    replace(changed, 'manifest.json', (text) => `${text}\n`);
    await expectRejected(changed, /bad_signature/);

    const junk = webFor(home);
    junk.files.set('manifest.json.sig', Buffer.from('bm90IGEgc2lnbmF0dXJl'));
    await expectRejected(junk, /bad_signature/);

    const broken = webFor(home);
    broken.files.set('manifest.json', Buffer.from('<html>'));
    await expectRejected(broken, /malformed/);
  });

  it('rejects an old manifest and one from the future', async () => {
    await expectRejected(webFor(home, { age: 20 }), /stale/);
    await expectRejected(webFor(home, { age: -3 }), /future/);
  });

  it('rejects a wrong, unknown or revoked key', async () => {
    await expectRejected(webFor(home, { key: makeKey(PRODUCTION_KEY.keyId) }), /bad_signature/);
    await expectRejected(webFor(home, { key: makeKey('kr-evil') }), /unknown_key/);
    const { publicKeys } = testBuild();
    const revoked = structuredClone(publicKeys) as { production: { revoked: string[] } };
    revoked.production.revoked.push(PRODUCTION_KEY.keyId);
    await expectRejected(webFor(home), /revoked_key/, { build: { publicKeys: revoked } });
  });

  it('accepts the staging key only for the staging site', async () => {
    await expectRejected(webFor(home, { key: STAGING_KEY }), /unknown_key/);
    const env = { KEEPRATE_SITE: 'http://localhost:4321', KEEPRATE_API: 'http://localhost:8787' };
    await expectRejected(webFor(home, { key: STAGING_KEY }), /unknown_key/, { env });

    const web = webFor(home, { key: STAGING_KEY });
    const staging = await runCli(home, ['share', '--dry-run'], { web, env: { KEEPRATE_SITE: STAGING_SITE } });
    expect(staging.code).toBe(0);
    expect(web.requests[0]?.url).toBe(`${STAGING_SITE}/data/v1/manifest.json`);
    // And the production key is not trusted there.
    await expectRejected(webFor(home), /unknown_key/, { env: { KEEPRATE_SITE: STAGING_SITE } });
  });

  it('rejects validly signed data of the wrong shape', async () => {
    await expectRejected(webFor(home, { config: { powBits: 'many' } }), /config\.json has an unknown format/);
    await expectRejected(webFor(home, { config: { schema: 2 } }), /config\.json has an unknown format/);
    await expectRejected(
      webFor(home, { catalog: { schema: 1, entries: 'x', plugins: {}, locks: {} } }),
      /catalog\.json has an unknown format/,
    );
  });

  it('rejects a manifest that does not list a needed file', async () => {
    const web = webFor(home);
    const text = web.files.get('manifest.json')?.toString() ?? '';
    const manifest = JSON.parse(text);
    delete manifest.files['catalog.json'];
    const bytes = Buffer.from(JSON.stringify(manifest));
    web.files.set('manifest.json', bytes);
    const { sign } = await import('node:crypto');
    web.files.set(
      'manifest.json.sig',
      Buffer.from(sign(null, bytes, PRODUCTION_KEY.privateKey).toString('base64')),
    );
    await expectRejected(web, /catalog\.json is not in the manifest/);
  });

  it('refuses an older signed manifest than one already accepted, until the cache is cleared', async () => {
    const web = webFor(home);
    const dryRun = () => runCli(home, ['share', '--dry-run'], { web });
    web.publish({ age: 1 });
    expect((await dryRun()).code).toBe(0);
    // The same data again, then newer data: both are fine.
    expect((await dryRun()).code).toBe(0);
    web.publish({ age: 0 });
    expect((await dryRun()).code).toBe(0);

    // Replaying yesterday's validly signed, unexpired manifest is a rollback.
    web.publish({ age: 1 });
    await expectRejected(web, /older than data this computer already accepted/);
    await expectRejected(web, /keeprate privacy/);

    const { cacheDir } = locations(home.env, process.platform);
    await import('node:fs/promises').then((fs) => fs.rm(cacheDir, { recursive: true, force: true }));
    expect((await dryRun()).code).toBe(0);
  });

  it('ignores a cached manifest that is not validly signed by a key it trusts', async () => {
    const { cacheDir } = locations(home.env, process.platform);
    const later = new Date(home.now.getTime() + 3_600_000).toISOString();
    const web = webFor(home);
    expect((await runCli(home, ['share', '--dry-run'], { web })).code).toBe(0);
    const forged = JSON.stringify({ schema: 1, generatedAt: later, keyId: PRODUCTION_KEY.keyId, files: {} });
    for (const content of [forged, 'not a manifest']) {
      await writeFile(path.join(cacheDir, 'manifest.json'), content);
      expect((await runCli(home, ['share', '--dry-run'], { web })).code).toBe(0);
    }
    // A manifest of the other environment's key does not count either.
    const env = { KEEPRATE_SITE: STAGING_SITE };
    const staging = webFor(home, { key: STAGING_KEY, age: 1 });
    expect((await runCli(home, ['share', '--dry-run'], { web: staging, env })).code).toBe(0);
  });

  it('downloads again when the cached copy was altered', async () => {
    const web = webFor(home);
    expect((await runCli(home, ['share', '--dry-run'], { web })).code).toBe(0);
    const { cacheDir } = locations(home.env, process.platform);
    const fetched = () => web.requests.filter((r) => r.url.endsWith('catalog.json')).length;
    expect((await runCli(home, ['share', '--dry-run'], { web })).code).toBe(0);
    expect(fetched()).toBe(1);
    await writeFile(path.join(cacheDir, 'catalog.json'), 'tampered');
    expect((await runCli(home, ['share', '--dry-run'], { web })).code).toBe(0);
    expect(fetched()).toBe(2);
  });

  it.each(['manifest.json', 'manifest.json.sig', 'config.json', 'catalog.json'])(
    'exits 7 when %s cannot be had',
    async (name) => {
      const web = webFor(home);
      web.files.delete(name);
      const result = await runCli(home, ['share', '--dry-run'], { web });
      expect(result.code).toBe(7);
      expect(result.stderr).toContain(`did not serve ${name} (HTTP 404)`);
    },
  );

  it('exits 7 when the site is unreachable', async () => {
    const web = webFor(home);
    web.down = true;
    const result = await runCli(home, ['share', '--dry-run'], { web });
    expect(result.code).toBe(7);
    expect(result.stderr).toContain('Could not reach the KeepRate site.');
  });

  it('exits 4 when the manifest is larger than allowed', async () => {
    const web = webFor(home);
    web.files.set('manifest.json', Buffer.alloc(1024 * 1024 + 1, 32));
    await expectRejected(web, /manifest\.json is too large/);
  });
});
