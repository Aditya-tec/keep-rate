// pnpm keys:generate (spec 8.6, 11.4, H-06). Private keys go to ~/keeprate-secrets/ and are never printed.
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
} from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { writeText } from '../lib/files';
import { isMain, runMain, scriptArgs } from '../lib/main';
import { PUBLIC_KEYS_FILE, type PublicKeys } from './public';

export type KeySlot = 'production' | 'productionNext' | 'staging';

export const KEY_IDS: Record<KeySlot, string> = {
  production: 'kr-prod-2026a',
  productionNext: 'kr-prod-2027a',
  staging: 'kr-stg-2026a',
};

export interface GeneratedKeys {
  publicKeys: PublicKeys;
  /** PKCS#8 PEM. */
  privatePem: Record<KeySlot, string>;
}

/** base64 of the raw 32-byte public key of an Ed25519 key. */
export function rawPublicKey(key: KeyObject): string {
  const jwk = (key.type === 'private' ? createPublicKey(key) : key).export({ format: 'jwk' });
  return Buffer.from(jwk.x as string, 'base64url').toString('base64');
}

function assemble(keys: Record<KeySlot, KeyObject>, ids: Record<KeySlot, string>): GeneratedKeys {
  const entry = (slot: KeySlot) => ({ keyId: ids[slot], publicKey: rawPublicKey(keys[slot]) });
  const pem = (slot: KeySlot) => keys[slot].export({ type: 'pkcs8', format: 'pem' }).toString();
  return {
    publicKeys: {
      production: { current: entry('production'), next: entry('productionNext'), revoked: [] },
      staging: { current: entry('staging') },
    },
    privatePem: {
      production: pem('production'),
      productionNext: pem('productionNext'),
      staging: pem('staging'),
    },
  };
}

export function generateKeys(): GeneratedKeys {
  const fresh = () => generateKeyPairSync('ed25519').privateKey;
  return assemble({ production: fresh(), productionNext: fresh(), staging: fresh() }, KEY_IDS);
}

/** Deterministic keys for tests only, derived from fixed public seeds. Never use them for real data. */
export function testKeys(): GeneratedKeys {
  const fromSeed = (name: string) =>
    createPrivateKey({
      // DER prefix of an Ed25519 PKCS#8 key, followed by the 32-byte seed.
      key: Buffer.concat([
        Buffer.from('302e020100300506032b657004220420', 'hex'),
        createHash('sha256').update(`keeprate-test-key:${name}`).digest(),
      ]),
      format: 'der',
      type: 'pkcs8',
    });
  return assemble(
    { production: fromSeed('production'), productionNext: fromSeed('next'), staging: fromSeed('staging') },
    { production: 'kr-test-prod-a', productionNext: 'kr-test-prod-b', staging: 'kr-test-stg-a' },
  );
}

/** Writes the three private keys (0700 directory, 0600 files). Refuses to overwrite any file. */
export function writePrivateKeys(
  directory: string,
  keys: GeneratedKeys,
  ids: Record<KeySlot, string> = KEY_IDS,
) {
  const files = (Object.keys(ids) as KeySlot[]).map((slot) => ({
    path: join(directory, `${ids[slot]}.pem`),
    pem: keys.privatePem[slot],
  }));
  const existing = files.filter((f) => existsSync(f.path)).map((f) => f.path);
  if (existing.length > 0)
    throw new Error(`refusing to overwrite existing key files: ${existing.join(', ')}`);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
  for (const file of files) writeFileSync(file.path, file.pem, { flag: 'wx', mode: 0o600 });
}

export interface GenerateDeps {
  secretsDir?: string;
  publicFile?: string;
  print?: (text: string) => void;
  note?: (text: string) => void;
}

export function main(argv: readonly string[], deps: GenerateDeps = {}): number {
  const unknown = argv.filter((a) => a !== '--write-public');
  if (unknown.length > 0) throw new Error('usage: keys:generate [--write-public]');
  const directory = deps.secretsDir ?? join(homedir(), 'keeprate-secrets');
  const print = deps.print ?? ((text) => process.stdout.write(text));
  const note = deps.note ?? ((text) => process.stderr.write(text));

  const keys = generateKeys();
  writePrivateKeys(directory, keys);
  const publicJson = `${JSON.stringify(keys.publicKeys, null, 2)}\n`;
  print(publicJson);
  if (argv.includes('--write-public')) writeText(deps.publicFile ?? PUBLIC_KEYS_FILE, publicJson);
  note(`Private keys written to ${directory}. Follow H-06, then delete that directory.\n`);
  return 0;
}

if (isMain(import.meta.url)) runMain(async () => main(scriptArgs()));
