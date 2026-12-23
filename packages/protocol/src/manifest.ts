// Spec 4.5: the signed manifest. The signature covers the exact bytes of manifest.json.
import { MANIFEST_MAX_AGE_DAYS, MANIFEST_MAX_FUTURE_DAYS, SCHEMA_VERSION } from './constants';
import { base64Decode, toHex, utf8Decode } from './encoding';
import { platform } from './platform';
import { sha256 } from './sha256';

export interface ManifestFile {
  sha256: string;
  bytes: number;
}

export interface Manifest {
  schema: 1;
  /** ISO 8601 UTC, e.g. 2026-12-24T00:00:00.000Z */
  generatedAt: string;
  keyId: string;
  /** Keyed by path relative to /data/v1/, e.g. "catalog.json" or "names/0a.json". */
  files: Record<string, ManifestFile>;
}

export interface KeyRing {
  /** keyId to base64 raw 32-byte Ed25519 public key. */
  byKeyId: Readonly<Record<string, string>>;
  revoked: readonly string[];
}

export type KeyEnv = 'production' | 'staging';

export type Ed25519Verify = (
  publicKey: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array,
) => Promise<boolean>;

export type ManifestFailure =
  'bad_signature' | 'future' | 'malformed' | 'revoked_key' | 'stale' | 'unknown_key';
export type ManifestVerification = { ok: true; manifest: Manifest } | { ok: false; reason: ManifestFailure };

export interface VerifyManifestInput {
  manifestBytes: Uint8Array;
  /** Content of manifest.json.sig. */
  sigBase64: string;
  keys: KeyRing;
  now: number | Date;
  /** Override where WebCrypto lacks (or warns about) Ed25519, e.g. with node:crypto. */
  verify?: Ed25519Verify | undefined;
}

const DAY_MS = 86_400_000;
// Relative paths only: no leading "/" or ".", no empty segment, so no traversal.
const FILE_NAME = /^[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

export const webCryptoEd25519Verify: Ed25519Verify = async (publicKey, message, signature) => {
  const { subtle } = platform.crypto;
  const key = await subtle.importKey('raw', publicKey, { name: 'Ed25519' }, false, ['verify']);
  return subtle.verify({ name: 'Ed25519' }, key, signature, message);
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Shape check only. Do not trust the result before verifyManifest() has accepted the bytes. */
export function parseManifest(bytes: Uint8Array): Manifest | undefined {
  const text = utf8Decode(bytes);
  if (text === undefined) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isObject(value) || value.schema !== SCHEMA_VERSION || !isObject(value.files)) return undefined;
  const { generatedAt, keyId } = value;
  if (typeof keyId !== 'string' || keyId === '') return undefined;
  if (typeof generatedAt !== 'string' || !ISO_UTC.test(generatedAt)) return undefined;
  if (Number.isNaN(Date.parse(generatedAt))) return undefined;
  const files: [string, ManifestFile][] = [];
  for (const [name, entry] of Object.entries(value.files)) {
    if (!FILE_NAME.test(name) || !isObject(entry)) return undefined;
    const { sha256: digest, bytes: size } = entry;
    if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) return undefined;
    if (!Number.isSafeInteger(size) || (size as number) < 0) return undefined;
    files.push([name, { sha256: digest, bytes: size as number }]);
  }
  return { schema: 1, generatedAt, keyId, files: Object.fromEntries(files) };
}

/** Signature first, then freshness (at most 14 days old, at most 1 day in the future). Never throws. */
export async function verifyManifest(input: VerifyManifestInput): Promise<ManifestVerification> {
  const fail = (reason: ManifestFailure): ManifestVerification => ({ ok: false, reason });
  const manifest = parseManifest(input.manifestBytes);
  if (!manifest) return fail('malformed');
  const { keys } = input;
  if (keys.revoked.includes(manifest.keyId)) return fail('revoked_key');
  if (!Object.hasOwn(keys.byKeyId, manifest.keyId)) return fail('unknown_key');
  const publicKey = base64Decode(keys.byKeyId[manifest.keyId] as string);
  const signature = base64Decode(input.sigBase64.trim());
  if (publicKey?.length !== 32 || signature?.length !== 64) return fail('bad_signature');
  let valid = false;
  try {
    valid = await (input.verify ?? webCryptoEd25519Verify)(publicKey, input.manifestBytes, signature);
  } catch {
    valid = false;
  }
  if (!valid) return fail('bad_signature');
  const age = Number(input.now) - Date.parse(manifest.generatedAt);
  if (age < -MANIFEST_MAX_FUTURE_DAYS * DAY_MS) return fail('future');
  // Written so that an unusable `now` (NaN) fails closed.
  if (!(age <= MANIFEST_MAX_AGE_DAYS * DAY_MS)) return fail('stale');
  return { ok: true, manifest };
}

/** True when the manifest lists `name` with exactly this size and SHA-256. */
export async function verifyFileEntry(manifest: Manifest, name: string, bytes: Uint8Array): Promise<boolean> {
  if (!Object.hasOwn(manifest.files, name)) return false;
  const entry = manifest.files[name] as ManifestFile;
  return bytes.length === entry.bytes && toHex(await sha256(bytes)) === entry.sha256;
}

/**
 * Builds the key ring for one environment from jobs/keys/public-keys.json. Staging keys are only ever
 * returned for env "staging". Unusable entries are skipped, so bad input gives an empty ring.
 */
export function selectKeyRing(publicKeysJson: unknown, options: { env: KeyEnv }): KeyRing {
  const set = isObject(publicKeysJson) ? publicKeysJson[options.env] : undefined;
  if (!isObject(set)) return { byKeyId: {}, revoked: [] };
  const entries: [string, string][] = [];
  for (const slot of [set.current, set.next]) {
    if (!isObject(slot)) continue;
    const { keyId, publicKey } = slot;
    if (typeof keyId !== 'string' || typeof publicKey !== 'string') continue;
    if (base64Decode(publicKey)?.length === 32) entries.push([keyId, publicKey]);
  }
  const revoked = Array.isArray(set.revoked)
    ? (set.revoked as unknown[]).filter((id): id is string => typeof id === 'string')
    : [];
  return { byKeyId: Object.fromEntries(entries), revoked };
}
