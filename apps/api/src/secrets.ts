// HMAC with the Worker secrets. Keys are imported once per isolate (a CryptoKey is plain data, so it
// is safe to reuse across requests).
import { base64Decode, utf8Encode } from '@keeprate/protocol';

/** A missing or malformed secret. Its message names the variable, never its value. */
export class ConfigError extends Error {
  override name = 'ConfigError';
}

const imported = new Map<string, CryptoKey>();

export async function importHmacKey(bytes: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

/** The HMAC key for a secret variable: base64 of at least 32 bytes. */
export async function secretKey(name: string, value: string | undefined): Promise<CryptoKey> {
  const cached = value ? imported.get(value) : undefined;
  if (cached) return cached;
  const bytes = value ? base64Decode(value.trim()) : undefined;
  if (!value || !bytes || bytes.length < 32) {
    throw new ConfigError(`${name} must be base64 of at least 32 bytes`);
  }
  const key = await importHmacKey(bytes);
  imported.set(value, key);
  return key;
}

export async function hmac(key: CryptoKey, data: Uint8Array | string): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = typeof data === 'string' ? utf8Encode(data) : data;
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, bytes));
}
