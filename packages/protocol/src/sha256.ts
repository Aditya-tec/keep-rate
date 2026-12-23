import type { Bytes } from './encoding';
import { platform } from './platform';

/** A synchronous SHA-256. Callers may inject a faster one (for example Node's createHash). */
export type HashFn = (data: Uint8Array) => Uint8Array;

const K = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
  0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
  0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
  0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
  0xc67178f2,
]);

// Scratch space reused between calls: allocating typed arrays per hash costs more than hashing.
// Safe because sha256Sync is synchronous and calls no user code.
const state = new Int32Array(8);
const w = new Int32Array(64);
const tail = new Uint8Array(128);

function compress(block: Uint8Array, offset: number): void {
  for (let i = 0; i < 16; i++) {
    const at = offset + i * 4;
    w[i] =
      ((block[at] as number) << 24) |
      ((block[at + 1] as number) << 16) |
      ((block[at + 2] as number) << 8) |
      (block[at + 3] as number);
  }
  for (let i = 16; i < 64; i++) {
    const x = w[i - 15] as number;
    const y = w[i - 2] as number;
    const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
    const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
    w[i] = ((w[i - 16] as number) + s0 + (w[i - 7] as number) + s1) | 0;
  }
  let a = state[0] as number;
  let b = state[1] as number;
  let c = state[2] as number;
  let d = state[3] as number;
  let e = state[4] as number;
  let f = state[5] as number;
  let g = state[6] as number;
  let h = state[7] as number;
  for (let i = 0; i < 64; i++) {
    const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    const t1 = (h + s1 + ((e & f) ^ (~e & g)) + (K[i] as number) + (w[i] as number)) | 0;
    const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    const t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
    h = g;
    g = f;
    f = e;
    e = (d + t1) | 0;
    d = c;
    c = b;
    b = a;
    a = (t1 + t2) | 0;
  }
  state[0] = ((state[0] as number) + a) | 0;
  state[1] = ((state[1] as number) + b) | 0;
  state[2] = ((state[2] as number) + c) | 0;
  state[3] = ((state[3] as number) + d) | 0;
  state[4] = ((state[4] as number) + e) | 0;
  state[5] = ((state[5] as number) + f) | 0;
  state[6] = ((state[6] as number) + g) | 0;
  state[7] = ((state[7] as number) + h) | 0;
}

const INITIAL = new Int32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

/** Finishes a hash whose first `from` bytes (whole blocks) already produced the state `start`. */
function digestFrom(data: Uint8Array, from: number, start: Int32Array): Bytes {
  const length = data.length;
  state.set(start);
  let offset = from;
  for (; offset + 64 <= length; offset += 64) compress(data, offset);

  // Padding: 0x80, zeros, then the length in bits as a 64-bit big-endian integer.
  const rest = length - offset;
  const tailLength = rest + 9 <= 64 ? 64 : 128;
  for (let i = 0; i < rest; i++) tail[i] = data[offset + i] as number;
  tail[rest] = 0x80;
  tail.fill(0, rest + 1, tailLength);
  let high = Math.floor(length / 0x20000000);
  let low = (length << 3) >>> 0;
  for (let i = 1; i <= 4; i++) {
    tail[tailLength - 4 - i] = high & 0xff;
    tail[tailLength - i] = low & 0xff;
    high >>>= 8;
    low >>>= 8;
  }
  compress(tail, 0);
  if (tailLength === 128) compress(tail, 64);

  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = ((state[i >>> 2] as number) >>> (24 - 8 * (i & 3))) & 0xff;
  return out;
}

/** Pure-JS synchronous SHA-256. */
export function sha256Sync(data: Uint8Array): Bytes {
  return digestFrom(data, 0, INITIAL);
}

/**
 * sha256Sync for many messages that all begin with `prefix` (the proof-of-work solver): the whole
 * blocks of the prefix are hashed only once. Messages that do not start with `prefix` give wrong results.
 */
export function sha256WithPrefix(prefix: Uint8Array): HashFn {
  const skip = prefix.length - (prefix.length % 64);
  state.set(INITIAL);
  for (let offset = 0; offset < skip; offset += 64) compress(prefix, offset);
  const midstate = state.slice();
  return (data) => digestFrom(data, skip, midstate);
}

/** SHA-256 through WebCrypto. */
export async function sha256(data: Uint8Array): Promise<Bytes> {
  return new Uint8Array(await platform.crypto.subtle.digest('SHA-256', data));
}
