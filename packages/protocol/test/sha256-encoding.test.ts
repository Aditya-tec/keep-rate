import { createHash } from 'node:crypto';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  base64Decode,
  base64Encode,
  base64UrlDecode,
  base64UrlEncode,
  sha256,
  sha256Sync,
  sha256WithPrefix,
  toHex,
  utf8Decode,
  utf8Encode,
} from '../src';

const nodeSha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

describe('sha256', () => {
  it('matches known vectors', () => {
    expect(toHex(sha256Sync(utf8Encode('')))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    expect(toHex(sha256Sync(utf8Encode('abc')))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('matches node:crypto at every padding boundary, including on subarray views', () => {
    const backing = Uint8Array.from({ length: 300 }, (_, i) => (i * 31) & 0xff);
    for (let length = 0; length <= 200; length++) {
      const view = backing.subarray(3, 3 + length);
      expect(toHex(sha256Sync(view))).toBe(nodeSha(view));
    }
  });

  it('matches node:crypto and WebCrypto on random input', async () => {
    await fc.assert(
      fc.asyncProperty(fc.uint8Array({ maxLength: 2000 }), async (data) => {
        expect(toHex(sha256Sync(data))).toBe(nodeSha(data));
        expect(toHex(await sha256(data))).toBe(nodeSha(data));
      }),
    );
  });
});

describe('sha256WithPrefix', () => {
  it('equals sha256Sync for every message that starts with the prefix', async () => {
    await fc.assert(
      fc.property(
        fc.uint8Array({ maxLength: 200 }),
        fc.array(fc.uint8Array({ maxLength: 90 })),
        (prefix, tails) => {
          const hash = sha256WithPrefix(prefix);
          for (const tail of tails) {
            const message = Uint8Array.from([...prefix, ...tail]);
            expect(toHex(hash(message))).toBe(nodeSha(message));
            sha256Sync(tail); // interleaved use must not disturb the saved state
          }
        },
      ),
    );
  });
});

describe('encodings', () => {
  it('agree with Buffer and round-trip', async () => {
    await fc.assert(
      fc.property(fc.uint8Array({ maxLength: 200 }), (data) => {
        const std = Buffer.from(data).toString('base64');
        const url = Buffer.from(data).toString('base64url');
        expect(base64Encode(data)).toBe(std);
        expect(base64UrlEncode(data)).toBe(url);
        expect(base64Decode(std)).toEqual(Uint8Array.from(data));
        expect(base64Decode(std.replace(/=+$/, ''))).toEqual(Uint8Array.from(data));
        expect(base64UrlDecode(url)).toEqual(Uint8Array.from(data));
        expect(toHex(data)).toBe(Buffer.from(data).toString('hex'));
      }),
    );
  });

  it('rejects bad input', () => {
    for (const bad of ['a', 'ab=', 'a-b=', 'ab!d', 'abcde', '=abc'])
      expect(base64Decode(bad)).toBeUndefined();
    for (const bad of ['a', 'ab+d', 'ab/d', 'ab==', 'ab c']) expect(base64UrlDecode(bad)).toBeUndefined();
    expect(base64Decode('AA==')).toEqual(new Uint8Array([0]));
  });

  it('decodes UTF-8 strictly and keeps a BOM', () => {
    expect(utf8Decode(utf8Encode('\uFEFFé中🚀'))).toBe('\uFEFFé中🚀');
    expect(utf8Decode(new Uint8Array([0xff, 0xfe, 0x41]))).toBeUndefined();
  });
});
