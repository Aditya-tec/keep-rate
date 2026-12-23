import { deflateRawSync, inflateRawSync } from 'node:zlib';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  ARCHETYPE_KEYS,
  type Band,
  base64UrlEncode,
  decodeReceipt,
  encodeReceipt,
  isReceiptUrl,
  parseShareQuery,
  type Receipt,
  receiptUrl,
  shareUrl,
  utf8Encode,
} from '../src';

const example: Receipt = {
  v: 1,
  w: 30,
  i: 34,
  e: 28,
  u: 6,
  t: 2100,
  a: 'hoarder',
  f: 137,
  s: [
    ['9f2c1a0b7d3e4f51', 41, 3],
    ['0a1b2c3d4e5f6a7b', 0, 2],
  ],
};

const pack = (json: string | Uint8Array, level = 9) =>
  `1.${deflateRawSync(json, { level }).toString('base64url')}`;
const reasonOf = (input: string) => {
  const result = decodeReceipt(input);
  return result.ok ? 'ok' : result.reason;
};

const receiptArbitrary: fc.Arbitrary<Receipt> = fc
  .record({
    v: fc.constant(1 as const),
    w: fc.constantFrom(7 as const, 14 as const, 30 as const),
    counts: fc.tuple(fc.nat(9999), fc.nat(9999), fc.nat(9999)).map((c) => c.sort((a, b) => a - b)),
    t: fc.nat(10_000_000),
    a: fc.constantFrom(...ARCHETYPE_KEYS),
    f: fc.option(fc.integer({ min: 1, max: 1_000_000_000 }), { nil: undefined }),
    s: fc.array(
      fc.tuple(fc.stringMatching(/^[0-9a-f]{16}$/), fc.nat(1_000_000), fc.integer({ min: 0, max: 3 })),
      { maxLength: 60 },
    ),
  })
  .map(({ counts: [u, e, i], f, ...rest }) => ({
    ...rest,
    i: i!,
    e: e!,
    u: u!,
    ...(f === undefined ? {} : { f }),
  }));

describe('receipt fragment', () => {
  it('round-trips', async () => {
    await fc.assert(
      fc.property(receiptArbitrary, (receipt) => {
        const fragment = encodeReceipt(receipt);
        expect(fragment).toMatch(/^1\.[A-Za-z0-9_-]+$/);
        expect(decodeReceipt(fragment)).toEqual({ ok: true, value: receipt });
        expect(decodeReceipt(`#${fragment}`)).toEqual({ ok: true, value: receipt });
      }),
      { numRuns: 300 },
    );
  });

  it('is deflate-raw of the JSON in spec 4.9', () => {
    const packed = Buffer.from(encodeReceipt(example).slice(2), 'base64url');
    expect(inflateRawSync(packed).toString('utf8')).toBe(
      '{"v":1,"w":30,"i":34,"e":28,"u":6,"t":2100,"a":"hoarder","f":137,"s":[["9f2c1a0b7d3e4f51",41,3],["0a1b2c3d4e5f6a7b",0,2]]}',
    );
    expect(decodeReceipt(pack(JSON.stringify(example)))).toEqual({ ok: true, value: example });
  });

  it('clamps counts and keeps the first 60 items', () => {
    const items = Array.from({ length: 75 }, (_, i): [string, number, number] => [
      i.toString(16).padStart(16, '0'),
      5e9,
      7,
    ]);
    const decoded = decodeReceipt(
      encodeReceipt({ ...example, i: 1e9, e: 2e9, u: -3, t: Number.NaN, f: 0, s: items }),
    );
    expect(decoded.ok && decoded.value).toMatchObject({ i: 9999, e: 9999, u: 0, t: 0 });
    expect(decoded.ok && decoded.value.f).toBeUndefined();
    expect(decoded.ok && decoded.value.s).toHaveLength(60);
    expect(decoded.ok && decoded.value.s[0]).toEqual(['0000000000000000', 1_000_000, 3]);
  });

  it('throws on programming errors', () => {
    expect(() => encodeReceipt({ ...example, w: 31 as 30 })).toThrow(TypeError);
    expect(() => encodeReceipt({ ...example, a: 'wizard' as 'hoarder' })).toThrow(TypeError);
    expect(() => encodeReceipt({ ...example, s: [['XYZ', 1, 1]] })).toThrow(TypeError);
  });

  it('rejects other versions and malformed text', () => {
    const body = encodeReceipt(example).slice(2);
    expect(reasonOf(`2.${body}`)).toBe('version');
    expect(reasonOf(`01.${body}`)).toBe('version');
    expect(reasonOf(pack(JSON.stringify({ ...example, v: 2 })))).toBe('version');
    for (const bad of ['', '1.', body, '1.a b', '1.a', '##1.abcd', '12345.abcd', `1.${body}=`]) {
      expect(reasonOf(bad)).toBe('format');
    }
    expect(reasonOf(undefined as unknown as string)).toBe('format');
    expect(reasonOf('1.AAAA')).toBe('compression');
    expect(reasonOf(pack(new Uint8Array([0xff, 0xfe])))).toBe('json');
    expect(reasonOf(pack('{"v":1'))).toBe('json');
  });

  it('rejects oversize input and zip bombs', () => {
    expect(reasonOf(`1.${'A'.repeat(100_000)}`)).toBe('too_large');
    const bomb = pack(new Uint8Array(32 * 1024 * 1024));
    expect(bomb.length).toBeLessThan(64 * 1024);
    expect(reasonOf(bomb)).toBe('too_large');
    expect(reasonOf(pack(' '.repeat(64 * 1024 + 1)))).toBe('too_large');
    const padded = JSON.stringify(example).padEnd(64 * 1024, ' ');
    expect(reasonOf(pack(padded))).toBe('ok');
    expect(reasonOf(pack(padded, 0))).toBe('ok');
  });

  const item = example.s[0]!;
  it.each<[string, unknown]>([
    ['not an object', 5],
    ['array', [example]],
    ['null', null],
    ['unknown key', { ...example, name: 'secret' }],
    ['window', { ...example, w: 31 }],
    ['installed', { ...example, i: 10000 }],
    ['eligible above installed', { ...example, e: 35 }],
    ['used above eligible', { ...example, u: 29 }],
    ['tokens', { ...example, t: -1 }],
    ['tokens fraction', { ...example, t: 1.5 }],
    ['archetype', { ...example, a: 'toString' }],
    ['contributor zero', { ...example, f: 0 }],
    ['contributor null', { ...example, f: null }],
    ['items type', { ...example, s: {} }],
    ['too many items', { ...example, s: Array(61).fill(item) }],
    ['item type', { ...example, s: ['x'] }],
    ['item length', { ...example, s: [[item[0], 1]] }],
    ['fp8 type', { ...example, s: [[1, 1, 1]] }],
    ['fp8 case', { ...example, s: [['9F2C1A0B7D3E4F51', 1, 1]] }],
    ['uses', { ...example, s: [[item[0], 1_000_001, 1]] }],
    ['flags', { ...example, s: [[item[0], 1, 4]] }],
  ])('rejects an invalid field: %s', (_name, value) => {
    expect(['schema', 'version']).toContain(reasonOf(pack(JSON.stringify(value))));
  });

  it('never throws on random strings or random compressed bytes', async () => {
    await fc.assert(
      fc.property(
        fc.oneof(fc.string(), fc.string({ unit: 'binary' })),
        fc.uint8Array({ maxLength: 500 }),
        (text, bytes) => {
          for (const input of [text, `1.${text}`, `#1.${base64UrlEncode(bytes)}`]) {
            expect(typeof decodeReceipt(input).ok).toBe('boolean');
          }
        },
      ),
      { numRuns: 1000 },
    );
    await fc.assert(
      fc.property(fc.jsonValue(), (value) => {
        expect(decodeReceipt(pack(utf8Encode(JSON.stringify(value)))).ok).toBe(false);
      }),
    );
  });
});

describe('receipt and share URLs', () => {
  it('builds and validates receipt URLs', () => {
    const url = receiptUrl('https://keeprate.pages.dev/', example);
    expect(url).toBe(`https://keeprate.pages.dev/r/#${encodeReceipt(example)}`);
    expect(isReceiptUrl(url, 'https://keeprate.pages.dev')).toBe(true);
    for (const bad of [
      url.replace('keeprate', 'evil'),
      `${url}&calc`,
      `${url} --flag`,
      `${url}"`,
      'https://keeprate.pages.dev/r/#1.',
      'file:///etc/passwd',
    ]) {
      expect(isReceiptUrl(bad, 'https://keeprate.pages.dev')).toBe(false);
    }
  });

  it('builds share URLs with clamped integers only', () => {
    const origin = 'https://keeprate.pages.dev';
    expect(shareUrl(origin, 'hoarder', 'r2', { i: 34, e: 28, u: 6, t: 2100, f: 137 })).toBe(
      `${origin}/c/hoarder/r2/?i=34&e=28&u=6&t=2100&f=137`,
    );
    expect(shareUrl(`${origin}/`, 'fresh', 'na', { i: 2.9, e: 50, u: 9, t: -1 })).toBe(
      `${origin}/c/fresh/na/?i=2&e=2&u=2&t=0`,
    );
    expect(() => shareUrl(origin, 'x/..' as 'fresh', 'na', { i: 1, e: 1, u: 1, t: 1 })).toThrow(TypeError);
    expect(() => shareUrl(origin, 'fresh', 'r10' as Band, { i: 1, e: 1, u: 1, t: 1 })).toThrow(TypeError);
  });

  it('parses share queries from a string or URLSearchParams', () => {
    const expected = { i: 34, e: 28, u: 6, t: 2100, f: 137 };
    const query = '?i=34&e=28&u=6&t=2100&f=137';
    expect(parseShareQuery(query)).toEqual(expected);
    expect(parseShareQuery(query.slice(1))).toEqual(expected);
    expect(parseShareQuery(new URLSearchParams(query))).toEqual(expected);
    expect(parseShareQuery('i=999999999999999999&e=5&u=9&t=1&i=1&f=abc')).toEqual({
      i: 9999,
      e: 5,
      u: 5,
      t: 1,
    });
  });

  it('rejects missing or non-integer values', () => {
    for (const query of [
      '',
      'i=1&e=1&u=1',
      'i=1&e=1&t=1',
      'i=1&u=1&t=1',
      'e=1&u=1&t=1',
      'i=-1&e=1&u=1&t=1',
      'i=1e3&e=1&u=1&t=1',
    ]) {
      expect(parseShareQuery(query)).toBeUndefined();
      expect(parseShareQuery(new URLSearchParams(query))).toBeUndefined();
    }
  });

  it('round-trips through the URL', async () => {
    await fc.assert(
      fc.property(receiptArbitrary, ({ i, e, u, t, f, a }) => {
        const url = new URL(shareUrl('https://x.invalid', a, 'r1', { i, e, u, t, f }));
        expect(parseShareQuery(url.searchParams)).toEqual({ i, e, u, t, ...(f === undefined ? {} : { f }) });
      }),
    );
  });
});
