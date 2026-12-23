import { type Bytes, utf8Encode } from './encoding';
import { type HashFn, sha256, sha256Sync } from './sha256';

// Spec 4.10, exact binary layout (all integers big-endian):
//   0..3   ASCII "KRBF"
//   4      u8   version (1)
//   5..8   u32  m, number of bits
//   9      u8   k, number of indexes per item
//   10..13 u32  n, number of items
//   14..   ceil(m / 8) bytes; bit i is (byte[i >> 3] >> (i & 7)) & 1
// Indexes: h1 = SHA-256(id) bytes 0..3, h2 = bytes 4..7 (1 if zero), index_i = (h1 + i*h2) mod m.
export const BLOOM_HEADER_BYTES = 14;
export const BLOOM_VERSION = 1;
const MAGIC = [0x4b, 0x52, 0x42, 0x46];
const MAX_K = 32;

export interface Bloom {
  m: number;
  k: number;
  n: number;
  bits: Uint8Array;
}

function indexes(digest: Uint8Array, m: number, k: number): number[] {
  const view = new DataView(digest.buffer, digest.byteOffset, digest.byteLength);
  const h1 = view.getUint32(0);
  const h2 = view.getUint32(4) || 1;
  const out: number[] = [];
  for (let i = 0; i < k; i++) out.push((h1 + i * h2) % m);
  return out;
}

export interface BuildBloomOptions {
  fpRate?: number | undefined; // default 0.001
  k?: number | undefined; // default 10
  hash?: HashFn | undefined;
}

/** Builds the serialised filter. m is derived from the number of distinct ids, k and fpRate. */
export function buildBloom(ids: Iterable<string>, options: BuildBloomOptions = {}): Bytes {
  const fpRate = options.fpRate ?? 0.001;
  const k = options.k ?? 10;
  const hash = options.hash ?? sha256Sync;
  if (!(fpRate > 0 && fpRate < 1)) throw new RangeError('fpRate must be between 0 and 1');
  if (!Number.isInteger(k) || k < 1 || k > MAX_K) throw new RangeError('k must be 1..32');
  const unique = new Set(ids);
  const n = unique.size;
  const m = Math.max(64, Math.ceil((-k * n) / Math.log(1 - fpRate ** (1 / k))));
  const out = new Uint8Array(BLOOM_HEADER_BYTES + Math.ceil(m / 8));
  const view = new DataView(out.buffer);
  out.set(MAGIC);
  view.setUint8(4, BLOOM_VERSION);
  view.setUint32(5, m);
  view.setUint8(9, k);
  view.setUint32(10, n);
  for (const id of unique) {
    for (const index of indexes(hash(utf8Encode(id)), m, k)) {
      const at = BLOOM_HEADER_BYTES + (index >>> 3);
      out[at] = (out[at] as number) | (1 << (index & 7));
    }
  }
  return out;
}

/** Validates header and size. Returns undefined for anything that is not a version 1 filter. */
export function parseBloom(bytes: Uint8Array): Bloom | undefined {
  if (bytes.length < BLOOM_HEADER_BYTES || MAGIC.some((byte, i) => bytes[i] !== byte)) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const m = view.getUint32(5);
  const k = view.getUint8(9);
  if (view.getUint8(4) !== BLOOM_VERSION || m < 1 || k < 1 || k > MAX_K) return undefined;
  if (bytes.length !== BLOOM_HEADER_BYTES + Math.ceil(m / 8)) return undefined;
  return { m, k, n: view.getUint32(10), bits: bytes.subarray(BLOOM_HEADER_BYTES) };
}

function testBits(bloom: Bloom, digest: Uint8Array): boolean {
  return indexes(digest, bloom.m, bloom.k).every(
    (index) => ((bloom.bits[index >>> 3] as number) & (1 << (index & 7))) !== 0,
  );
}

export function bloomHasSync(bloom: Bloom, id: string, hash: HashFn = sha256Sync): boolean {
  return testBits(bloom, hash(utf8Encode(id)));
}

export async function bloomHas(bloom: Bloom, id: string): Promise<boolean> {
  return testBits(bloom, await sha256(utf8Encode(id)));
}
