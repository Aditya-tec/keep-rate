import { createHash, randomBytes } from 'node:crypto';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  base64UrlEncode,
  bodyHash,
  formatAuthorizationHeader,
  formatPowHeader,
  generateSecret,
  leadingZeroBits,
  parseAuthorizationHeader,
  parsePowHeader,
  parseSecret,
  powChallenge,
  powHour,
  publicInstallId,
  publicInstallIdSync,
  solvePow,
  solvePowChunk,
  utf8Encode,
  verifyPow,
} from '../src';

const nodeHash = (data: Uint8Array) => createHash('sha256').update(data).digest();
const BITS = 8;
const hour = 490_000;
const nowSeconds = hour * 3600 + 100;
const installId = 'abc';
const hash = '0'.repeat(64);
const base = { publicInstallId: installId, bodyHashHex: hash };

describe('proof of work', () => {
  it('counts leading zero bits', () => {
    expect(leadingZeroBits(new Uint8Array([0x80]))).toBe(0);
    expect(leadingZeroBits(new Uint8Array([0x01]))).toBe(7);
    expect(leadingZeroBits(new Uint8Array([0, 0x10]))).toBe(11);
    expect(leadingZeroBits(new Uint8Array(4))).toBe(32);
  });

  it('builds the challenge of spec 4.7', async () => {
    expect(powChallenge(5, 'id', 'ff')).toBe('kr-pow-v1|5|id|ff');
    expect(powHour(7199)).toBe(1);
    expect(await bodyHash(utf8Encode('{}'))).toBe(createHash('sha256').update('{}').digest('hex'));
  });

  it('solves with the built-in or an injected hash, and the solution is correct', () => {
    const nonce = solvePow({ ...base, hour, bits: BITS });
    expect(solvePow({ ...base, hour, bits: BITS, hashSync: nodeHash })).toBe(nonce);
    const digest = createHash('sha256').update(`kr-pow-v1|${hour}|${installId}|${hash}|${nonce}`).digest();
    expect(leadingZeroBits(digest)).toBeGreaterThanOrEqual(BITS);
  });

  it('can be solved in slices', () => {
    const whole = solvePow({ ...base, hour, bits: BITS, hashSync: nodeHash });
    let found: string | undefined;
    for (let start = 0; found === undefined; start += 7) {
      found = solvePowChunk({ ...base, hour, bits: BITS, start, count: 7, hashSync: nodeHash });
    }
    expect(found).toBe(whole);
    expect(solvePowChunk({ ...base, hour, bits: 40, start: 0, count: 3 })).toBeUndefined();
  });

  it('keeps going past one internal slice', () => {
    let calls = 0;
    const counting = () => new Uint8Array([++calls > 70_000 ? 0 : 255]);
    expect(solvePow({ ...base, hour, bits: 8, hashSync: counting })).toBe('70000');
  });

  it('rejects unusable difficulty', () => {
    for (const bits of [-1, 41, 1.5, Number.NaN]) {
      expect(() => solvePow({ ...base, hour, bits })).toThrow(RangeError);
    }
  });

  it('solve and verify are symmetric', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.nat(1_000_000),
        fc.string(),
        fc.stringMatching(/^[0-9a-f]{64}$/),
        async (h, id, body) => {
          const params = { publicInstallId: id, bodyHashHex: body };
          const nonce = solvePow({ ...params, hour: h, bits: 4, hashSync: nodeHash });
          const header = formatPowHeader(h, nonce);
          expect(parsePowHeader(header)).toEqual({ hour: h, nonce });
          expect(await verifyPow({ ...params, header, nowSeconds: h * 3600, minBits: 4 })).toEqual({
            ok: true,
            hour: h,
          });
          expect(
            await verifyPow({ ...params, header, nowSeconds: (h + 1) * 3600, minBits: 4, hash: nodeHash }),
          ).toEqual({
            ok: true,
            hour: h,
          });
        },
      ),
      { numRuns: 50 },
    );
  });

  describe('verification failures', () => {
    const nonce = solvePow({ ...base, hour, bits: 12, hashSync: nodeHash });
    const header = formatPowHeader(hour, nonce);
    const verify = (extra: object) => verifyPow({ ...base, header, nowSeconds, minBits: 12, ...extra });

    it('accepts the current and previous hour only', async () => {
      expect(await verify({})).toEqual({ ok: true, hour });
      expect(await verify({ nowSeconds: nowSeconds + 3600 })).toEqual({ ok: true, hour });
      expect(await verify({ nowSeconds: nowSeconds + 7200 })).toEqual({ ok: false, reason: 'stale' });
      expect(await verify({ nowSeconds: nowSeconds - 3600 })).toEqual({ ok: false, reason: 'stale' });
      expect(await verify({ header: formatPowHeader(hour - 1, nonce) })).toEqual({
        ok: false,
        reason: 'insufficient',
      });
    });

    it('rejects a wrong id, body or too few bits', async () => {
      const insufficient = { ok: false, reason: 'insufficient' };
      expect(await verify({ publicInstallId: 'other' })).toEqual(insufficient);
      expect(await verify({ bodyHashHex: '1'.repeat(64) })).toEqual(insufficient);
      expect(await verify({ minBits: 30 })).toEqual(insufficient);
    });

    it.each([
      null,
      undefined,
      '',
      'v2.1.2',
      'v1.1',
      'v1..2',
      'v1.01.2',
      'v1.1.a',
      'v1.1.-2',
      ` v1.${hour}.1`,
      `v1.${hour}.1 `,
      `v1.${hour}.${'1'.repeat(21)}`,
      'v1.12345678901.1',
    ])('rejects the malformed header %j', async (bad) => {
      expect(await verify({ header: bad })).toEqual({ ok: false, reason: 'malformed' });
      expect(parsePowHeader(bad)).toBeUndefined();
    });
  });
});

describe('identity', () => {
  const bytes = Uint8Array.from({ length: 32 }, (_, i) => i);

  it('encodes a secret as kr1_ + 43 base64url characters', () => {
    const secret = generateSecret(bytes);
    expect(secret).toBe(`kr1_${Buffer.from(bytes).toString('base64url')}`);
    expect(secret).toMatch(/^kr1_[A-Za-z0-9_-]{43}$/);
    expect(parseSecret(secret)).toEqual(bytes);
  });

  it('needs exactly 32 bytes', () => {
    expect(() => generateSecret(new Uint8Array(31))).toThrow(RangeError);
    expect(() => generateSecret(new Uint8Array(33))).toThrow(RangeError);
  });

  it('round-trips random secrets', () => {
    for (let i = 0; i < 50; i++) {
      const random = new Uint8Array(randomBytes(32));
      expect(parseSecret(generateSecret(random))).toEqual(random);
    }
  });

  it('rejects anything else', () => {
    const secret = generateSecret(bytes);
    for (const bad of [
      secret.slice(0, -1),
      `${secret}a`,
      `KR1_${secret.slice(4)}`,
      `${secret.slice(0, -1)}=`,
      '',
      5,
      null,
    ]) {
      expect(parseSecret(bad)).toBeUndefined();
    }
  });

  it('derives the public id from "kr-id-v1:" followed by the raw secret bytes', async () => {
    const expected = createHash('sha256')
      .update(Buffer.concat([Buffer.from('kr-id-v1:'), bytes]))
      .digest('base64url');
    expect(await publicInstallId(bytes)).toBe(expected);
    expect(publicInstallIdSync(bytes)).toBe(expected);
    expect(publicInstallIdSync(bytes, nodeHash)).toBe(expected);
    expect(base64UrlEncode(bytes)).not.toBe(expected);
  });

  it('parses the Authorization header strictly', () => {
    const secret = generateSecret(bytes);
    expect(formatAuthorizationHeader(secret)).toBe(`KeepRate ${secret}`);
    expect(parseAuthorizationHeader(`KeepRate ${secret}`)).toEqual(bytes);
    for (const bad of [
      secret,
      `Bearer ${secret}`,
      `keeprate ${secret}`,
      `KeepRate  ${secret}`,
      `KeepRate ${secret} `,
      '',
      null,
      undefined,
    ]) {
      expect(parseAuthorizationHeader(bad)).toBeUndefined();
    }
  });
});
