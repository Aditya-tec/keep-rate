import { constants, deflateRawSync, inflateRawSync } from 'node:zlib';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { deflateRaw, inflateRaw } from '../src';

const CAP = 1 << 20;

/** Compressible and incompressible inputs. */
const payload = fc.oneof(
  fc.uint8Array({ maxLength: 3000 }),
  fc
    .array(fc.constantFrom('fp8', '["', '",', '0', '1', 'abcdef', ' ', '\n', 'é'), { maxLength: 800 })
    .map((parts) => new TextEncoder().encode(parts.join(''))),
  fc
    .tuple(fc.uint8Array({ minLength: 1, maxLength: 20 }), fc.integer({ min: 1, max: 2000 }))
    .map(([unit, times]) =>
      Uint8Array.from({ length: unit.length * times }, (_, i) => unit[i % unit.length]!),
    ),
);

function inflated(data: Uint8Array, cap = CAP) {
  const result = inflateRaw(data, cap);
  if (!result.ok) throw new Error(result.reason);
  return result.bytes;
}

/** Writes a bit stream the way DEFLATE reads it (least significant bit first). */
function bitStream(...fields: [value: number, length: number][]): Uint8Array {
  const out: number[] = [];
  let buffer = 0;
  let size = 0;
  for (const [value, length] of fields) {
    for (let i = 0; i < length; i++) {
      buffer |= ((value >>> i) & 1) << size;
      if (++size === 8) {
        out.push(buffer);
        buffer = 0;
        size = 0;
      }
    }
  }
  if (size > 0) out.push(buffer);
  return Uint8Array.from(out);
}

describe('deflate / inflate against node:zlib', () => {
  it('zlib reads our output', async () => {
    await fc.assert(
      fc.property(payload, (data) => {
        expect(new Uint8Array(inflateRawSync(deflateRaw(data)))).toEqual(Uint8Array.from(data));
      }),
      { numRuns: 300 },
    );
  });

  it('we read our output', async () => {
    await fc.assert(
      fc.property(payload, (data) => {
        expect(inflated(deflateRaw(data))).toEqual(Uint8Array.from(data));
      }),
      { numRuns: 300 },
    );
  });

  it('we read zlib output at every level and strategy', async () => {
    const options = fc.record({
      level: fc.integer({ min: 0, max: 9 }),
      strategy: fc.constantFrom(
        constants.Z_DEFAULT_STRATEGY,
        constants.Z_FIXED,
        constants.Z_HUFFMAN_ONLY,
        constants.Z_RLE,
      ),
    });
    await fc.assert(
      fc.property(payload, options, (data, opts) => {
        expect(inflated(deflateRawSync(data, opts))).toEqual(Uint8Array.from(data));
      }),
      { numRuns: 400 },
    );
  });

  it('handles large inputs: long matches, far distances, several stored blocks', () => {
    const big = new Uint8Array(200_000);
    let state = 1;
    for (let i = 0; i < big.length; i++) {
      state = (state * 48271) % 2147483647;
      big[i] = state >>> 16;
    }
    const stored = deflateRaw(big); // incompressible: stored blocks
    expect(stored.length).toBe(big.length + 4 * 5);
    expect(new Uint8Array(inflateRawSync(stored))).toEqual(big);
    expect(inflated(stored)).toEqual(big);

    const repeated = new Uint8Array(100_000);
    repeated.set(big.subarray(0, 40_000));
    repeated.set(big.subarray(0, 40_000), 40_000); // further back than the 32 KiB window
    repeated.set(big.subarray(20_000, 40_000), 80_000);
    expect(inflated(deflateRaw(repeated))).toEqual(repeated);
    expect(inflated(deflateRawSync(repeated, { level: 9 }))).toEqual(repeated);

    const zeros = new Uint8Array(100_000);
    expect(deflateRaw(zeros).length).toBeLessThan(1000);
    expect(inflated(deflateRaw(zeros))).toEqual(zeros);
  });

  it('is deterministic and handles empty input', () => {
    const data = new TextEncoder().encode('hello hello hello');
    expect(deflateRaw(data)).toEqual(deflateRaw(data));
    expect(inflated(deflateRaw(new Uint8Array()), 0)).toEqual(new Uint8Array());
  });
});

describe('inflate hardening', () => {
  const invalid = { ok: false, reason: 'invalid' };
  const tooLarge = { ok: false, reason: 'too_large' };

  it('enforces the output cap for every block type', () => {
    const data = new TextEncoder().encode('abcabcabcabcabcabcabcabc');
    for (const packed of [deflateRawSync(data, { level: 0 }), deflateRaw(data), deflateRawSync(data)]) {
      expect(inflateRaw(packed, data.length).ok).toBe(true);
      expect(inflateRaw(packed, data.length - 1)).toEqual(tooLarge);
      expect(inflateRaw(packed, 1)).toEqual(tooLarge);
    }
  });

  it('stops a zip bomb at the cap', () => {
    const bomb = deflateRawSync(new Uint8Array(64 * 1024 * 1024), { level: 9 });
    expect(bomb.length).toBeLessThan(100_000);
    expect(inflateRaw(bomb, 64 * 1024)).toEqual(tooLarge);
  });

  it('rejects truncated input and trailing bytes', () => {
    const data = new TextEncoder().encode('some text some text '.repeat(50));
    for (const level of [0, 6]) {
      const packed = deflateRawSync(data, { level });
      for (let cut = 0; cut < packed.length; cut++) {
        expect(inflateRaw(packed.subarray(0, cut), CAP).ok).toBe(false);
      }
      expect(inflateRaw(Uint8Array.from([...packed, 0]), CAP)).toEqual(invalid);
    }
  });

  // [BFINAL, 1] [BTYPE, 2] then block-specific fields.
  const dynamicHeader = (literals: number, distances: number, codes: number): [number, number][] => [
    [1, 1],
    [2, 2],
    [literals - 257, 5],
    [distances - 1, 5],
    [codes - 4, 4],
  ];
  // Code-length code lengths are sent in the order 16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15.
  const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
  const codeLengths = (lengths: Record<number, number>): [number, number][] =>
    ORDER.map((symbol) => [lengths[symbol] ?? 0, 3]);
  // Code-length code {0: 1 bit, 18: 2 bits, 16: 2 bits}: canonical codes 0, 10 (=16), 11 (=18).
  const tiny = codeLengths({ 0: 1, 16: 2, 18: 2 });
  const zero: [number, number] = [0b0, 1];
  const copy = (times: number): [number, number][] => [
    [0b01, 2],
    [times - 3, 2],
  ];
  const zeros = (times: number): [number, number][] => [
    [0b11, 2],
    [times - 11, 7],
  ];

  const cases: [string, [number, number][]][] = [
    [
      'reserved block type',
      [
        [1, 1],
        [3, 2],
      ],
    ],
    [
      'stored length check mismatch',
      [
        [1, 1],
        [0, 2],
        [0, 5],
        [1, 16],
        [1, 16],
        [65, 8],
      ],
    ],
    [
      'stored block longer than input',
      [
        [1, 1],
        [0, 2],
        [0, 5],
        [5, 16],
        [0xfffa, 16],
        [65, 8],
      ],
    ],
    ['too many literal codes', dynamicHeader(288, 1, 19)],
    ['too many distance codes', dynamicHeader(257, 31, 19)],
    [
      'over-subscribed code-length code',
      [...dynamicHeader(257, 1, 19), ...codeLengths({ 0: 1, 8: 1, 7: 1 })],
    ],
    ['incomplete code-length code', [...dynamicHeader(257, 1, 19), ...codeLengths({ 0: 2, 8: 2 })]],
    ['repeat with no previous length', [...dynamicHeader(257, 1, 19), ...tiny, ...copy(3)]],
    ['repeat past the end', [...dynamicHeader(257, 1, 19), ...tiny, ...zeros(138), ...zeros(138)]],
    ['no end-of-block code', [...dynamicHeader(257, 1, 19), ...tiny, ...zeros(138), ...zeros(120)]],
    // Fixed block, first symbol is a match (length 3, distance 1) with nothing to copy from.
    [
      'distance before the start',
      [
        [1, 1],
        [1, 2],
        [0b1000000, 7],
        [0, 5],
      ],
    ],
    // Literal/length symbol 286 (8-bit code 11000110, sent most significant bit first) does not exist.
    [
      'unused literal symbol',
      [
        [1, 1],
        [1, 2],
        [0b01100011, 8],
      ],
    ],
    // Distance code 30 (11110) does not exist.
    [
      'unused distance symbol',
      [
        [1, 1],
        [1, 2],
        [0b10001100, 8],
        [0b1000000, 7],
        [0b01111, 5],
        [0, 16],
      ],
    ],
  ];

  it.each(cases)('rejects: %s', (_name, fields) => {
    const data = bitStream(...fields);
    expect(inflateRaw(data, CAP)).toEqual(invalid);
    expect(() => inflateRawSync(data)).toThrow();
  });

  it('rejects incomplete literal and distance codes', () => {
    // Code-length code {0: 1 bit, 2: 2 bits, 18: 2 bits}.
    const table = codeLengths({ 0: 1, 2: 2, 18: 2 });
    const two: [number, number] = [0b01, 2];
    // Only symbols 0 and 256 get a 2-bit code: incomplete.
    const literal = [...dynamicHeader(257, 1, 19), ...table, two, ...zeros(138), ...zeros(117), two, zero];
    expect(inflateRaw(bitStream(...literal), CAP)).toEqual(invalid);
    expect(() => inflateRawSync(bitStream(...literal))).toThrow();
  });

  it('accepts a dynamic block that declares no distance codes', () => {
    // Code-length code {18: 1 bit, 0: 2 bits, 1: 2 bits}; symbols "A" and end-of-block get one bit each.
    const run = (times: number): [number, number][] => [
      [0, 1],
      [times - 11, 7],
    ];
    const one: [number, number] = [0b11, 2];
    const none: [number, number] = [0b01, 2];
    const data = bitStream(
      ...dynamicHeader(257, 1, 19),
      ...codeLengths({ 0: 2, 1: 2, 18: 1 }),
      ...run(65),
      one,
      ...run(138),
      ...run(52),
      one,
      none,
      [0, 1],
      [0, 1],
      [1, 1],
    );
    expect(inflated(data)).toEqual(new TextEncoder().encode('AA'));
    expect(new Uint8Array(inflateRawSync(data))).toEqual(new TextEncoder().encode('AA'));
  });

  it('never throws on random bytes', async () => {
    await fc.assert(
      fc.property(fc.uint8Array({ maxLength: 600 }), (data) => {
        const result = inflateRaw(data, 4096);
        expect(typeof result.ok).toBe('boolean');
      }),
      { numRuns: 3000 },
    );
  });

  it('agrees with zlib on corrupted streams it accepts', async () => {
    await fc.assert(
      fc.property(payload, fc.nat(), fc.integer({ min: 1, max: 255 }), (data, at, flip) => {
        const packed = Uint8Array.from(deflateRawSync(data));
        packed[at % packed.length]! ^= flip;
        const ours = inflateRaw(packed, CAP);
        if (ours.ok) expect(ours.bytes).toEqual(new Uint8Array(inflateRawSync(packed)));
      }),
      { numRuns: 1000 },
    );
  });

  it('reports invalid for a non-array argument instead of throwing', () => {
    expect(inflateRaw(null as unknown as Uint8Array, CAP)).toEqual(invalid);
  });
});
