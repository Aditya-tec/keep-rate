// The committed public keys (jobs/keys/public-keys.json, format in docs/CONTRACTS.md).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type KeyRing, selectKeyRing } from '@keeprate/protocol';
import type { KrEnv } from '../lib/origins';
import { JOBS_DIR } from '../lib/paths';

export interface PublicKeyEntry {
  keyId: string;
  /** base64 of the raw 32-byte Ed25519 public key. */
  publicKey: string;
}

export interface PublicKeys {
  production: { current: PublicKeyEntry; next?: PublicKeyEntry; revoked?: string[] };
  staging: { current: PublicKeyEntry; next?: PublicKeyEntry; revoked?: string[] };
}

export const PUBLIC_KEYS_FILE = join(JOBS_DIR, 'keys', 'public-keys.json');

export function loadPublicKeys(file: string = PUBLIC_KEYS_FILE): PublicKeys {
  if (!existsSync(file)) {
    throw new Error(`${file} is missing; run "pnpm keys:generate -- --write-public" (HUMAN task H-06)`);
  }
  return JSON.parse(readFileSync(file, 'utf8')) as PublicKeys;
}

/** The trusted keys of one environment; throws when there are none. */
export function keyRingFor(env: KrEnv, publicKeys: PublicKeys): KeyRing {
  const ring = selectKeyRing(publicKeys, { env });
  if (Object.keys(ring.byKeyId).length === 0) throw new Error(`no usable ${env} public key`);
  return ring;
}
