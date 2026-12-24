// pnpm sign (spec 4.5, 8.2 step 8): manifest.json over dist/data/v1, its Ed25519 signature, self-check.
import { createHash, createPrivateKey, sign as edSign, type KeyObject } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  type Manifest,
  type ManifestFile,
  parseManifest,
  verifyFileEntry,
  verifyManifest,
} from '@keeprate/protocol';
import { keyRingFor, loadPublicKeys, type PublicKeys } from '../keys/public';
import { setOutput, writeText } from '../lib/files';
import { isMain, runMain } from '../lib/main';
import { type KrEnv, krEnv } from '../lib/origins';
import { REPO_ROOT } from '../lib/paths';

export const MANIFEST_NAME = 'manifest.json';
export const SIGNATURE_NAME = 'manifest.json.sig';
export const DIST_DATA_DIR = join(REPO_ROOT, 'apps', 'web', 'dist', 'data', 'v1');

/** Every file below `dir` as sorted posix relative paths. */
export function listFiles(dir: string, prefix = ''): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(dir, prefix), { withFileTypes: true })) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...listFiles(dir, name));
    else if (entry.isFile()) out.push(name);
    else throw new Error(`cannot sign "${name}": not a regular file`);
  }
  return prefix ? out : out.sort();
}

export interface SignOptions {
  dataDir: string;
  env: KrEnv;
  privateKeyPem: string;
  publicKeys: PublicKeys;
  /** ISO 8601 UTC; defaults to now. */
  generatedAt?: string | undefined;
  now?: Date | undefined;
}

function signingKey(pem: string): KeyObject {
  let key: KeyObject;
  try {
    // Some secret stores flatten a PEM to one line with literal "\n".
    key = createPrivateKey(pem.includes('\n') ? pem : pem.replaceAll('\\n', '\n'));
  } catch {
    // Never echo the input.
    throw new Error('KR_SIGNING_KEY is not a readable PKCS#8 PEM private key');
  }
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('KR_SIGNING_KEY is not an Ed25519 key');
  return key;
}

export async function signData(options: SignOptions): Promise<Manifest> {
  const { dataDir, env, publicKeys } = options;
  const key = signingKey(options.privateKeyPem);
  const ring = keyRingFor(env, publicKeys);
  const keyId = publicKeys[env].current.keyId;
  const now = options.now ?? new Date();
  const generatedAt = options.generatedAt || now.toISOString();

  if (!existsSync(join(dataDir, 'catalog.json')))
    throw new Error(`nothing to sign: no catalog.json in ${dataDir}`);
  const files: Record<string, ManifestFile> = {};
  for (const name of listFiles(dataDir)) {
    if (name === MANIFEST_NAME || name === SIGNATURE_NAME) continue;
    const bytes = readFileSync(join(dataDir, name));
    files[name] = { sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length };
  }
  const manifest: Manifest = { schema: 1, generatedAt, keyId, files };
  const manifestBytes = Buffer.from(JSON.stringify(manifest), 'utf8');
  if (!parseManifest(manifestBytes)) {
    throw new Error('the manifest would be rejected by clients (check GENERATED_AT and the file names)');
  }
  const manifestPath = join(dataDir, MANIFEST_NAME);
  const signaturePath = join(dataDir, SIGNATURE_NAME);
  writeText(manifestPath, manifestBytes);
  writeText(signaturePath, edSign(null, manifestBytes, key).toString('base64'));

  // Self-check with exactly what a client does: read back, verify with the committed key, check each file.
  const verification = await verifyManifest({
    manifestBytes: readFileSync(manifestPath),
    sigBase64: readFileSync(signaturePath, 'utf8'),
    keys: ring,
    now,
  });
  let failure = verification.ok ? undefined : verification.reason;
  if (verification.ok) {
    for (const name of Object.keys(files)) {
      if (!(await verifyFileEntry(verification.manifest, name, readFileSync(join(dataDir, name))))) {
        failure = 'bad_signature';
      }
    }
  }
  if (failure) {
    rmSync(manifestPath, { force: true });
    rmSync(signaturePath, { force: true });
    throw new Error(
      `signature self-check failed (${failure}): KR_SIGNING_KEY does not match the committed ${env} key ${keyId}`,
    );
  }
  return manifest;
}

export async function main(
  env: Record<string, string | undefined> = process.env,
  paths: { dataDir?: string; publicKeysFile?: string } = {},
): Promise<number> {
  const target = krEnv(env.KR_ENV);
  if (!env.KR_SIGNING_KEY) throw new Error('missing environment variable: KR_SIGNING_KEY');
  const manifest = await signData({
    dataDir: paths.dataDir ?? DIST_DATA_DIR,
    env: target,
    privateKeyPem: env.KR_SIGNING_KEY,
    publicKeys: loadPublicKeys(paths.publicKeysFile),
    generatedAt: env.GENERATED_AT,
  });
  setOutput('generatedAt', manifest.generatedAt, env);
  console.log(
    `signed ${Object.keys(manifest.files).length} files with ${manifest.keyId} at ${manifest.generatedAt}`,
  );
  return 0;
}

if (isMain(import.meta.url)) runMain(() => main());
