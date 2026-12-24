import { createPrivateKey, generateKeyPairSync } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { selectKeyRing, verifyFileEntry, verifyManifest } from '@keeprate/protocol';
import { describe, expect, it, vi } from 'vitest';
import { generateKeys, main as generateMain, testKeys, writePrivateKeys } from '../src/keys/generate';
import { keyRingFor, loadPublicKeys, type PublicKeys } from '../src/keys/public';
import { listFiles, signData, main as signMain } from '../src/publish/sign';
import { keys, publicKeysFile, tempDir, writeAll } from './fixtures/a/helpers';

const NOW = new Date('2026-12-24T10:00:00.000Z');
const FILES = { 'catalog.json': '{"a":1}', 'names/0a.json': '{}', 'config.json': '{}' };

async function verify(dir: string, env: 'production' | 'staging' = 'production') {
  return verifyManifest({
    manifestBytes: readFileSync(join(dir, 'manifest.json')),
    sigBase64: readFileSync(join(dir, 'manifest.json.sig'), 'utf8'),
    keys: selectKeyRing(keys.publicKeys, { env }),
    now: NOW,
  });
}

const options = (dataDir: string) => ({
  dataDir,
  env: 'production' as const,
  privateKeyPem: keys.privatePem.production,
  publicKeys: keys.publicKeys,
  now: NOW,
});

describe('keys', () => {
  it('generates three different Ed25519 keys in the committed format', () => {
    const made = generateKeys();
    const { production, staging } = made.publicKeys;
    expect([production.current.keyId, production.next?.keyId, staging.current.keyId]).toEqual([
      'kr-prod-2026a',
      'kr-prod-2027a',
      'kr-stg-2026a',
    ]);
    expect(production.revoked).toEqual([]);
    const publics = [production.current, production.next, staging.current].map((k) => k?.publicKey ?? '');
    expect(new Set(publics).size).toBe(3);
    for (const key of publics) expect(Buffer.from(key, 'base64')).toHaveLength(32);
    expect(createPrivateKey(made.privatePem.production).asymmetricKeyType).toBe('ed25519');
    expect(Object.keys(selectKeyRing(made.publicKeys, { env: 'production' }).byKeyId)).toHaveLength(2);
  });

  it('gives tests the same keys every time, never under the real key IDs', () => {
    expect(testKeys()).toEqual(testKeys());
    expect(testKeys().publicKeys.production.current.keyId).not.toMatch(/^kr-prod/);
  });

  it('writes private keys once, with owner-only permissions', () => {
    const dir = join(tempDir(), 'secrets');
    writePrivateKeys(dir, keys);
    const file = join(dir, 'kr-prod-2026a.pem');
    expect(readFileSync(file, 'utf8')).toContain('PRIVATE KEY');
    if (process.platform !== 'win32') {
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      expect(statSync(file).mode & 0o777).toBe(0o600);
    }
    expect(() => writePrivateKeys(dir, generateKeys())).toThrow(/refusing to overwrite/);
    expect(readFileSync(file, 'utf8')).toBe(keys.privatePem.production);

    const partial = writeAll(join(tempDir(), 's'), { 'kr-stg-2026a.pem': 'mine' });
    expect(() => writePrivateKeys(partial, keys)).toThrow(/kr-stg-2026a/);
    expect(existsSync(join(partial, 'kr-prod-2026a.pem'))).toBe(false);
  });

  it('prints only public material and writes the repository file only when asked', () => {
    let printed = '';
    let noted = '';
    const publicFile = join(tempDir(), 'public-keys.json');
    const deps = (dir: string) => ({
      secretsDir: dir,
      publicFile,
      print: (t: string) => {
        printed += t;
      },
      note: (t: string) => {
        noted += t;
      },
    });
    expect(generateMain([], deps(join(tempDir(), 'a')))).toBe(0);
    expect(existsSync(publicFile)).toBe(false);
    expect((JSON.parse(printed) as PublicKeys).staging.current.keyId).toBe('kr-stg-2026a');
    printed = '';
    generateMain(['--write-public'], deps(join(tempDir(), 'b')));
    expect(readFileSync(publicFile, 'utf8')).toBe(printed);
    expect(printed + noted).not.toContain('PRIVATE KEY');
    expect(() => generateMain(['--force'], deps(tempDir()))).toThrow(/usage/);
  });

  it('writes to standard output and error by default', () => {
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    generateMain([], { secretsDir: join(tempDir(), 'c') });
    expect(JSON.parse(String(out.mock.calls[0]?.[0]))).toHaveProperty('production');
    expect(String(err.mock.calls[0]?.[0])).toContain('H-06');
    out.mockRestore();
    err.mockRestore();
  });

  it('explains a missing or unusable public key file', () => {
    expect(() => loadPublicKeys(join(tempDir(), 'none.json'))).toThrow(/H-06/);
    expect(() => keyRingFor('staging', {} as PublicKeys)).toThrow(/no usable staging/);
  });
});

describe('sign', () => {
  it('signs every data file and verifies with the protocol', async () => {
    const dir = writeAll(tempDir(), FILES);
    writeFileSync(join(dir, 'manifest.json'), 'old');
    const manifest = await signData(options(dir));
    expect(Object.keys(manifest.files)).toEqual(['catalog.json', 'config.json', 'names/0a.json']);
    expect(manifest).toMatchObject({ schema: 1, keyId: 'kr-test-prod-a', generatedAt: NOW.toISOString() });
    const result = await verify(dir);
    expect(result.ok).toBe(true);
    if (result.ok) {
      await expect(verifyFileEntry(result.manifest, 'names/0a.json', Buffer.from('{}'))).resolves.toBe(true);
      await expect(verifyFileEntry(result.manifest, 'catalog.json', Buffer.from('{"a":2}'))).resolves.toBe(
        false,
      );
    }
    expect(listFiles(dir)).toContain('manifest.json.sig');
  });

  it('is detected when the manifest or signature is changed', async () => {
    const dir = writeAll(tempDir(), FILES);
    await signData(options(dir));
    const file = join(dir, 'manifest.json');
    writeFileSync(file, readFileSync(file, 'utf8').replace('"bytes":7', '"bytes":8'));
    await expect(verify(dir)).resolves.toEqual({ ok: false, reason: 'bad_signature' });
    await signData(options(dir));
    await expect(verify(dir, 'staging')).resolves.toEqual({ ok: false, reason: 'unknown_key' });
  });

  it('refuses a key that is not the committed one, leaving no manifest behind', async () => {
    const dir = writeAll(tempDir(), FILES);
    await expect(signData({ ...options(dir), privateKeyPem: keys.privatePem.staging })).rejects.toThrow(
      /does not match the committed production key/,
    );
    expect(existsSync(join(dir, 'manifest.json'))).toBe(false);
    expect(existsSync(join(dir, 'manifest.json.sig'))).toBe(false);
  });

  it('refuses unreadable or non-Ed25519 keys without echoing them', async () => {
    const dir = writeAll(tempDir(), FILES);
    const error = await signData({ ...options(dir), privateKeyPem: 'sensitive-junk' }).catch(
      (e: Error) => e.message,
    );
    expect(error).toContain('not a readable PKCS#8');
    expect(error).not.toContain('sensitive-junk');
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
      type: 'pkcs8',
      format: 'pem',
    });
    await expect(signData({ ...options(dir), privateKeyPem: rsa.toString() })).rejects.toThrow(
      /not an Ed25519/,
    );
    const flattened = keys.privatePem.production.replaceAll('\n', '\\n');
    await expect(signData({ ...options(dir), privateKeyPem: flattened })).resolves.toBeDefined();
  });

  it('refuses an empty directory, a bad timestamp or a file name clients would reject', async () => {
    await expect(signData(options(tempDir()))).rejects.toThrow(/no catalog.json/);
    const dir = writeAll(tempDir(), FILES);
    await expect(signData({ ...options(dir), generatedAt: 'yesterday' })).rejects.toThrow(/GENERATED_AT/);
    await expect(signData({ ...options(dir), generatedAt: '2020-01-01T00:00:00Z' })).rejects.toThrow(/stale/);
    writeAll(dir, { '.hidden': 'x' });
    await expect(signData(options(dir))).rejects.toThrow(/rejected by clients/);
  });

  it('runs from the environment and publishes generatedAt', async () => {
    const dir = writeAll(tempDir(), FILES);
    const output = join(tempDir(), 'out');
    const generatedAt = new Date().toISOString();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const env = {
      KR_ENV: 'staging',
      KR_SIGNING_KEY: keys.privatePem.staging,
      GENERATED_AT: generatedAt,
      GITHUB_OUTPUT: output,
    };
    await expect(signMain(env, { dataDir: dir, publicKeysFile: publicKeysFile() })).resolves.toBe(0);
    expect(readFileSync(output, 'utf8')).toBe(`generatedAt=${generatedAt}\n`);
    expect(log.mock.calls.flat().join()).not.toContain('PRIVATE');
    await expect(signMain({}, { dataDir: dir })).rejects.toThrow(/KR_SIGNING_KEY/);
    log.mockRestore();
  });
});
