import { toHex, utf8Encode } from './encoding';
import { type HashFn, sha256, sha256WithPrefix } from './sha256';

export const POW_HEADER_REGEX = /^v1\.(0|[1-9]\d{0,9})\.(\d{1,20})$/;

export function powHour(unixSeconds: number): number {
  return Math.floor(unixSeconds / 3600);
}

export function powChallenge(hour: number, publicInstallId: string, bodyHashHex: string): string {
  return `kr-pow-v1|${hour}|${publicInstallId}|${bodyHashHex}`;
}

/** hex(SHA-256(raw request body bytes)). */
export async function bodyHash(body: Uint8Array): Promise<string> {
  return toHex(await sha256(body));
}

export function leadingZeroBits(bytes: Uint8Array): number {
  let bits = 0;
  for (const byte of bytes) {
    if (byte !== 0) return bits + Math.clz32(byte) - 24;
    bits += 8;
  }
  return bits;
}

export function formatPowHeader(hour: number, nonce: string): string {
  return `v1.${hour}.${nonce}`;
}

export function parsePowHeader(header: unknown): { hour: number; nonce: string } | undefined {
  if (typeof header !== 'string') return undefined;
  const match = POW_HEADER_REGEX.exec(header);
  if (!match) return undefined;
  return { hour: Number(match[1]), nonce: match[2] as string };
}

export interface PowParams {
  hour: number;
  publicInstallId: string;
  bodyHashHex: string;
  bits: number;
  hashSync?: HashFn | undefined;
}

/**
 * Tries `count` nonces starting at `start` and returns the first solution, or undefined.
 * Lets a caller solve in slices and keep a spinner moving between them.
 */
export function solvePowChunk(params: PowParams & { start: number; count: number }): string | undefined {
  const { hour, publicInstallId, bodyHashHex, bits, start, count } = params;
  if (!Number.isInteger(bits) || bits < 0 || bits > 40) throw new RangeError('bits must be 0..40');
  const prefix = utf8Encode(`${powChallenge(hour, publicInstallId, bodyHashHex)}|`);
  const hash = params.hashSync ?? sha256WithPrefix(prefix);
  const buffer = new Uint8Array(prefix.length + 20);
  buffer.set(prefix);
  for (let n = start; n < start + count; n++) {
    const nonce = String(n);
    for (let i = 0; i < nonce.length; i++) buffer[prefix.length + i] = nonce.charCodeAt(i);
    if (leadingZeroBits(hash(buffer.subarray(0, prefix.length + nonce.length))) >= bits) return nonce;
  }
  return undefined;
}

/** Synchronous solver. 22 bits is about 4 million hashes: inject a native hashSync where possible. */
export function solvePow(params: PowParams): string {
  const count = 65536;
  for (let start = 0; ; start += count) {
    const nonce = solvePowChunk({ ...params, start, count });
    if (nonce !== undefined) return nonce;
  }
}

export interface VerifyPowParams {
  header: string | null | undefined;
  nowSeconds: number;
  publicInstallId: string;
  bodyHashHex: string;
  minBits: number;
  hash?: ((data: Uint8Array) => Uint8Array | Promise<Uint8Array>) | undefined;
}

export type PowResult =
  { ok: true; hour: number } | { ok: false; reason: 'malformed' | 'stale' | 'insufficient' };

/** Accepts the current hour and the previous one. Costs a single hash. */
export async function verifyPow(params: VerifyPowParams): Promise<PowResult> {
  const parsed = parsePowHeader(params.header);
  if (!parsed) return { ok: false, reason: 'malformed' };
  const now = powHour(params.nowSeconds);
  if (parsed.hour !== now && parsed.hour !== now - 1) return { ok: false, reason: 'stale' };
  const challenge = powChallenge(parsed.hour, params.publicInstallId, params.bodyHashHex);
  const digest = await (params.hash ?? sha256)(utf8Encode(`${challenge}|${parsed.nonce}`));
  if (leadingZeroBits(digest) < params.minBits) return { ok: false, reason: 'insufficient' };
  return { ok: true, hour: parsed.hour };
}
