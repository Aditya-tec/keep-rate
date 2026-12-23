import { type Bytes, base64UrlDecode, base64UrlEncode, utf8Encode } from './encoding';
import { type HashFn, sha256, sha256Sync } from './sha256';

export const SECRET_REGEX = /^kr1_[A-Za-z0-9_-]{43}$/;
const AUTH_SCHEME = 'KeepRate ';
const ID_PREFIX = 'kr-id-v1:';

/** `kr1_` + base64url of 32 random bytes supplied by the caller. */
export function generateSecret(randomBytes32: Uint8Array): string {
  if (randomBytes32.length !== 32) throw new RangeError('a secret needs exactly 32 random bytes');
  return `kr1_${base64UrlEncode(randomBytes32)}`;
}

/** The 32 secret bytes, or undefined when the string is not a well-formed secret. */
export function parseSecret(secret: unknown): Bytes | undefined {
  if (typeof secret !== 'string' || !SECRET_REGEX.test(secret)) return undefined;
  return base64UrlDecode(secret.slice(4));
}

// SHA-256 input: the 9 ASCII bytes "kr-id-v1:" followed by the 32 raw secret bytes (not the kr1_ text).
function idInput(secretBytes: Uint8Array): Bytes {
  const prefix = utf8Encode(ID_PREFIX);
  const input = new Uint8Array(prefix.length + secretBytes.length);
  input.set(prefix);
  input.set(secretBytes, prefix.length);
  return input;
}

/** base64url(SHA-256("kr-id-v1:" || secretBytes)). Bound into the proof of work; never stored server-side. */
export async function publicInstallId(secretBytes: Uint8Array): Promise<string> {
  return base64UrlEncode(await sha256(idInput(secretBytes)));
}

export function publicInstallIdSync(secretBytes: Uint8Array, hash: HashFn = sha256Sync): string {
  return base64UrlEncode(hash(idInput(secretBytes)));
}

export function formatAuthorizationHeader(secret: string): string {
  return AUTH_SCHEME + secret;
}

/** Parses `Authorization: KeepRate kr1_...` into the secret bytes. */
export function parseAuthorizationHeader(header: string | null | undefined): Bytes | undefined {
  if (!header?.startsWith(AUTH_SCHEME)) return undefined;
  return parseSecret(header.slice(AUTH_SCHEME.length));
}
