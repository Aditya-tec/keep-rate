import { createHash } from 'node:crypto';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { bloomHas, bloomHasSync, buildBloom, parseBloom } from '../src';

const nodeHash = (data: Uint8Array) => createHash('sha256').update(data).digest();
const id = (i: number, tag = 'member') => `gh:owner/repo:${tag}/${i}`;

describe('bloom filter', () => {
  it('has the documented binary layout', () => {
    const bytes = buildBloom(['gh:a/b:c', 'gh:a/b:c', 'gh:a/b:d']);
    const view = new DataView(bytes.buffer);
    expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe('KRBF');
    expect(view.getUint8(4)).toBe(1);
    const m = view.getUint32(5);
    expect(m).toBe(64);
    expect(view.getUint8(9)).toBe(10);
    expect(view.getUint32(10)).toBe(2); // distinct ids
    expect(bytes.length).toBe(14 + Math.ceil(m / 8));

    // Re-derive the bits from the definition in spec 4.10.
    const expected = new Uint8Array(m / 8);
    for (const item of ['gh:a/b:c', 'gh:a/b:d']) {
      const digest = nodeHash(new TextEncoder().encode(item));
      const h1 = digest.readUInt32BE(0);
      const h2 = digest.readUInt32BE(4) || 1;
      for (let i = 0; i < 10; i++) {
        const index = (h1 + i * h2) % m;
        expected[index >> 3]! |= 1 << (index & 7);
      }
    }
    expect(bytes.subarray(14)).toEqual(expected);
  });

  it('uses h2 = 1 when the second word is zero', () => {
    const hash = () => new Uint8Array(32);
    const bytes = buildBloom(['x'], { hash, k: 3 });
    expect(bytes[14]).toBe(0b111);
    expect(bloomHasSync(parseBloom(bytes)!, 'anything', hash)).toBe(true);
  });

  it('sizes m at about 14.4 bits per item by default', () => {
    const bloom = parseBloom(
      buildBloom(
        Array.from({ length: 1000 }, (_, i) => id(i)),
        { hash: nodeHash },
      ),
    )!;
    expect(bloom.m / bloom.n).toBeGreaterThan(14.3);
    expect(bloom.m / bloom.n).toBeLessThan(14.5);
    expect(bloom.k).toBe(10);
  });

  it('has no false negatives', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.string(), { maxLength: 200 }),
        fc.integer({ min: 1, max: 32 }),
        async (ids, k) => {
          const bloom = parseBloom(buildBloom(ids, { k, fpRate: 0.01 }))!;
          for (const item of ids) {
            expect(bloomHasSync(bloom, item)).toBe(true);
            expect(await bloomHas(bloom, item)).toBe(true);
          }
        },
      ),
      { numRuns: 50 },
    );
  });

  it('keeps false positives at or below 0.2% on 20k ids', () => {
    const members = Array.from({ length: 20_000 }, (_, i) => id(i));
    const bloom = parseBloom(buildBloom(members, { hash: nodeHash }))!;
    expect(members.every((m) => bloomHasSync(bloom, m, nodeHash))).toBe(true);
    let falsePositives = 0;
    for (let i = 0; i < 20_000; i++) if (bloomHasSync(bloom, id(i, 'other'), nodeHash)) falsePositives++;
    expect(falsePositives / 20_000).toBeLessThanOrEqual(0.002);
  });

  it('matches nothing when empty', () => {
    const bloom = parseBloom(buildBloom([]))!;
    expect(bloom.n).toBe(0);
    expect(bloomHasSync(bloom, 'gh:a/b:c')).toBe(false);
  });

  it('parses views with an offset', () => {
    const bytes = buildBloom(['a']);
    const shifted = new Uint8Array(bytes.length + 3);
    shifted.set(bytes, 3);
    expect(bloomHasSync(parseBloom(shifted.subarray(3))!, 'a')).toBe(true);
  });

  it('rejects bad options', () => {
    for (const fpRate of [0, 1, -1, Number.NaN]) expect(() => buildBloom([], { fpRate })).toThrow(RangeError);
    for (const k of [0, 33, 1.5]) expect(() => buildBloom([], { k })).toThrow(RangeError);
  });

  it('rejects bad headers and sizes', () => {
    const good = buildBloom(['a']);
    const patch = (at: number, value: number) => {
      const copy = good.slice();
      copy[at] = value;
      return copy;
    };
    for (const bad of [
      new Uint8Array(),
      good.subarray(0, 13),
      good.subarray(0, good.length - 1),
      Uint8Array.from([...good, 0]),
      patch(0, 0),
      patch(4, 2),
      patch(8, 0), // m = 0
      patch(9, 0),
      patch(9, 33),
    ]) {
      expect(parseBloom(bad)).toBeUndefined();
    }
  });

  it('never throws on random bytes', async () => {
    await fc.assert(
      fc.property(fc.uint8Array({ maxLength: 64 }), fc.boolean(), (bytes, magic) => {
        if (magic && bytes.length >= 5) bytes.set([0x4b, 0x52, 0x42, 0x46, 1]);
        const bloom = parseBloom(bytes);
        if (bloom) bloomHasSync(bloom, 'x');
      }),
      { numRuns: 1000 },
    );
  });
});
