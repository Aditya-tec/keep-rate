import { createHash, createPublicKey, generateKeyPairSync, verify as nodeVerify, sign } from 'node:crypto';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  type Ed25519Verify,
  type KeyRing,
  parseManifest,
  selectKeyRing,
  utf8Encode,
  verifyFileEntry,
  verifyManifest,
  webCryptoEd25519Verify,
} from '../src';

function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  return { privateKey, publicKey: raw.toString('base64') };
}

const signer = keyPair();
const other = keyPair();
const NOW = Date.parse('2026-12-24T12:00:00Z');
const DAY = 86_400_000;
const catalog = utf8Encode('{"schema":1}');

const manifestObject = (generatedAt = '2026-12-24T00:00:00.000Z', keyId = 'kr-prod-2026a') => ({
  schema: 1,
  generatedAt,
  keyId,
  files: {
    'catalog.json': { sha256: createHash('sha256').update(catalog).digest('hex'), bytes: catalog.length },
    'names/0a.json': { sha256: '0'.repeat(64), bytes: 0 },
  },
});

function signed(value: unknown = manifestObject(), key = signer) {
  const manifestBytes = utf8Encode(typeof value === 'string' ? value : JSON.stringify(value));
  return { manifestBytes, sigBase64: `${sign(null, manifestBytes, key.privateKey).toString('base64')}\n` };
}

const keys: KeyRing = { byKeyId: { 'kr-prod-2026a': signer.publicKey }, revoked: [] };
const run = async (input: ReturnType<typeof signed>, extra: object = {}) => {
  const result = await verifyManifest({ ...input, keys, now: NOW, ...extra });
  return result.ok ? 'ok' : result.reason;
};

describe('verifyManifest', () => {
  // This also verifies that WebCrypto Ed25519 works on the Node running the tests.
  it('accepts a correctly signed, fresh manifest through WebCrypto', async () => {
    const result = await verifyManifest({ ...signed(), keys, now: new Date(NOW) });
    expect(result).toEqual({ ok: true, manifest: manifestObject() });
  });

  it('accepts an injected verifier', async () => {
    const verify: Ed25519Verify = async (publicKey, message, signature) => {
      const key = createPublicKey({
        key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(publicKey).toString('base64url') },
        format: 'jwk',
      });
      return nodeVerify(null, message, key, signature);
    };
    expect(await run(signed(), { verify })).toBe('ok');
    expect(await run(signed(manifestObject(), other), { verify })).toBe('bad_signature');
  });

  it('rejects tampering and wrong keys', async () => {
    const good = signed();
    const tampered = utf8Encode(JSON.stringify(manifestObject()).replace('catalog.json', 'catalog.jsoN'));
    expect(await run({ ...good, manifestBytes: tampered })).toBe('bad_signature');
    expect(await run(signed(manifestObject(), other))).toBe('bad_signature');
    expect(await run({ ...good, sigBase64: '' })).toBe('bad_signature');
    expect(await run({ ...good, sigBase64: 'not base64!' })).toBe('bad_signature');
    expect(await run(good, { keys: { byKeyId: { 'kr-prod-2026a': 'AAAA' }, revoked: [] } })).toBe(
      'bad_signature',
    );
    expect(await run(good, { keys: { byKeyId: { 'kr-prod-2026a': '!!' }, revoked: [] } })).toBe(
      'bad_signature',
    );
  });

  it('fails closed when the verifier throws or returns false', async () => {
    const broken: Ed25519Verify = async () => {
      throw new Error('unsupported');
    };
    expect(await run(signed(), { verify: broken })).toBe('bad_signature');
    expect(await run(signed(), { verify: async () => false })).toBe('bad_signature');
  });

  it('rejects unknown and revoked keys', async () => {
    expect(await run(signed(manifestObject(undefined, 'kr-stg-2026a')))).toBe('unknown_key');
    expect(await run(signed(manifestObject(undefined, 'constructor')))).toBe('unknown_key');
    expect(await run(signed(), { keys: { ...keys, revoked: ['kr-prod-2026a'] } })).toBe('revoked_key');
  });

  it('enforces the freshness window', async () => {
    const at = (offset: number) => run(signed(manifestObject(new Date(NOW + offset).toISOString())));
    expect(await at(-14 * DAY)).toBe('ok');
    expect(await at(-14 * DAY - 1000)).toBe('stale');
    expect(await at(DAY)).toBe('ok');
    expect(await at(DAY + 1000)).toBe('future');
    expect(await run(signed(), { now: Number.NaN })).toBe('stale');
  });

  it.each<[string, unknown]>([
    ['not JSON', '{'],
    ['array', []],
    ['schema', { ...manifestObject(), schema: 2 }],
    ['keyId type', { ...manifestObject(), keyId: 1 }],
    ['keyId empty', { ...manifestObject(), keyId: '' }],
    ['date type', { ...manifestObject(), generatedAt: NOW }],
    ['date format', { ...manifestObject(), generatedAt: '2026-12-24' }],
    ['impossible date', { ...manifestObject(), generatedAt: '2026-99-99T00:00:00Z' }],
    ['files type', { ...manifestObject(), files: [] }],
    ['traversal', { ...manifestObject(), files: { '../x': { sha256: '0'.repeat(64), bytes: 1 } } }],
    ['absolute', { ...manifestObject(), files: { '/x': { sha256: '0'.repeat(64), bytes: 1 } } }],
    ['entry type', { ...manifestObject(), files: { x: 1 } }],
    ['digest', { ...manifestObject(), files: { x: { sha256: 'zz', bytes: 1 } } }],
    ['digest type', { ...manifestObject(), files: { x: { sha256: 1, bytes: 1 } } }],
    ['size', { ...manifestObject(), files: { x: { sha256: '0'.repeat(64), bytes: -1 } } }],
    ['size type', { ...manifestObject(), files: { x: { sha256: '0'.repeat(64), bytes: '1' } } }],
  ])('reports malformed: %s', async (_name, value) => {
    expect(await run(signed(value))).toBe('malformed');
  });

  it('reports malformed for invalid UTF-8 and never throws on random bytes', async () => {
    expect(await run({ manifestBytes: new Uint8Array([0xff]), sigBase64: '' })).toBe('malformed');
    await fc.assert(
      fc.asyncProperty(fc.uint8Array(), fc.string(), async (manifestBytes, sigBase64) => {
        expect((await verifyManifest({ manifestBytes, sigBase64, keys, now: NOW })).ok).toBe(false);
      }),
    );
  });

  it('exposes the WebCrypto verifier', async () => {
    const { manifestBytes, sigBase64 } = signed();
    const publicKey = Buffer.from(signer.publicKey, 'base64');
    const signature = Buffer.from(sigBase64.trim(), 'base64');
    expect(await webCryptoEd25519Verify(publicKey, manifestBytes, signature)).toBe(true);
  });
});

describe('verifyFileEntry', () => {
  it('checks size and SHA-256', async () => {
    const manifest = parseManifest(utf8Encode(JSON.stringify(manifestObject())))!;
    expect(await verifyFileEntry(manifest, 'catalog.json', catalog)).toBe(true);
    expect(await verifyFileEntry(manifest, 'catalog.json', utf8Encode('{"schema":2}'))).toBe(false);
    expect(await verifyFileEntry(manifest, 'catalog.json', catalog.subarray(1))).toBe(false);
    expect(await verifyFileEntry(manifest, 'config.json', catalog)).toBe(false);
    expect(await verifyFileEntry(manifest, '__proto__', catalog)).toBe(false);
  });
});

describe('selectKeyRing', () => {
  const file = {
    production: {
      current: { keyId: 'kr-prod-2026a', publicKey: signer.publicKey },
      next: { keyId: 'kr-prod-2027a', publicKey: other.publicKey },
      revoked: ['kr-prod-2025a', 7],
    },
    staging: { current: { keyId: 'kr-stg-2026a', publicKey: other.publicKey } },
  };

  it('keeps the environments apart', () => {
    expect(selectKeyRing(file, { env: 'production' })).toEqual({
      byKeyId: { 'kr-prod-2026a': signer.publicKey, 'kr-prod-2027a': other.publicKey },
      revoked: ['kr-prod-2025a'],
    });
    expect(selectKeyRing(file, { env: 'staging' })).toEqual({
      byKeyId: { 'kr-stg-2026a': other.publicKey },
      revoked: [],
    });
  });

  it('skips unusable entries', () => {
    const empty = { byKeyId: {}, revoked: [] };
    for (const bad of [null, 1, [], {}, { production: 1 }]) {
      expect(selectKeyRing(bad, { env: 'production' })).toEqual(empty);
    }
    const partial = {
      production: {
        current: { keyId: 'a', publicKey: '...' },
        next: { keyId: 1, publicKey: signer.publicKey },
        revoked: 'no',
      },
      staging: { current: { keyId: 'b' }, next: { keyId: 'c', publicKey: 'AAAA' } },
    };
    expect(selectKeyRing(partial, { env: 'production' })).toEqual(empty);
    expect(selectKeyRing(partial, { env: 'staging' })).toEqual(empty);
  });
});
