import { type Bytes, toHex, utf8Encode } from './encoding';
import { type HashFn, sha256, sha256Sync } from './sha256';

/**
 * At most 30 combining marks in a row, the run length of Unicode's Stream-Safe Text Format (UAX #15). NFC
 * sorts a run of marks in quadratic time (64K of them take minutes), so this goes before every
 * normalisation of untrusted text. No natural text has runs that long (ADR-023).
 */
export function capCombiningMarks(text: string): string {
  return text.replace(/(\p{M}{30})\p{M}+/gu, '$1');
}

/**
 * Spec 4.3: NFC, CR/CRLF to LF, strip BOM, trim, collapse whitespace runs, lowercase. Mark runs are
 * capped first, so the CLI and the crawler agree on hostile text too.
 */
export function norm(text: string): string {
  return capCombiningMarks(text)
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/^\uFEFF/, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function fingerprintInput(name: string, description: string): Bytes {
  return utf8Encode(`kr-fp-v1\n${norm(name)}\n${norm(description)}`);
}

/** 32 lowercase hex characters. */
export async function fingerprint(name: string, description: string): Promise<string> {
  return toHex((await sha256(fingerprintInput(name, description))).subarray(0, 16));
}

export function fingerprintSync(name: string, description: string, hash: HashFn = sha256Sync): string {
  return toHex(hash(fingerprintInput(name, description)).subarray(0, 16));
}

/** First 16 hex characters of a fingerprint (used in receipt fragments and name shards). */
export function fp8(fp: string): string {
  return fp.slice(0, 16);
}
