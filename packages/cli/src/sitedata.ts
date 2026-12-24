// Spec 4.5 / SR-08: download the signed public data and trust nothing before the signature, the age and
// every hash have been checked. Files whose cached copy already matches the signed hash are not fetched
// again. Verification failures are exit code 4, an unreachable site is exit code 7.
import path from 'node:path';
import {
  type Catalog,
  type KeyRing,
  type Manifest,
  parseManifest,
  type RemoteConfig,
  selectKeyRing,
  utf8Decode,
  verifyFileEntry,
  verifyManifest,
} from '@keeprate/protocol';
import type { Context } from './context';
import { verifyEd25519 } from './ed25519';
import { CliError, EXIT } from './errors';
import { readSmall, writePrivate } from './files';
import { httpRequest, NetworkError } from './net';

const MAX_MANIFEST_BYTES = 1024 * 1024;
const MAX_SIGNATURE_BYTES = 1024;
const MAX_FILE_BYTES = { 'config.json': 64 * 1024, 'catalog.json': 12 * 1024 * 1024 } as const;

export interface SiteData {
  config: RemoteConfig;
  catalog: Catalog;
}

const invalid = (reason: string) =>
  new CliError(EXIT.verification, `The public data failed verification (${reason}). Nothing was sent.`);

async function download(context: Context, name: string, maxBytes: number): Promise<Uint8Array> {
  const { io, endpoints } = context;
  let reply: Awaited<ReturnType<typeof httpRequest>>;
  try {
    reply = await httpRequest(io, endpoints, `${endpoints.site}/data/v1/${name}`, { maxBytes });
  } catch (error) {
    if (!(error instanceof NetworkError)) throw error;
    if (error.reason === 'too_large') throw invalid(`${name} is too large`);
    throw new CliError(
      EXIT.unavailable,
      'Could not reach the KeepRate site. Nothing was sent; try again later.',
    );
  }
  if (reply.status !== 200) {
    throw new CliError(
      EXIT.unavailable,
      `The KeepRate site did not serve ${name} (HTTP ${reply.status}). Nothing was sent; try again later.`,
    );
  }
  return reply.bytes;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJson(bytes: Uint8Array, name: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(utf8Decode(bytes) ?? '');
  } catch {
    value = undefined;
  }
  if (!isObject(value) || value.schema !== 1) throw invalid(`${name} has an unknown format`);
  return value;
}

function toConfig(value: Record<string, unknown>): RemoteConfig {
  const { submissionsPaused, powBits, minClientVersion, message } = value;
  if (
    typeof submissionsPaused !== 'boolean' ||
    typeof powBits !== 'number' ||
    typeof minClientVersion !== 'string' ||
    !(message === null || typeof message === 'string')
  ) {
    throw invalid('config.json has an unknown format');
  }
  return { schema: 1, submissionsPaused, powBits, minClientVersion, message };
}

function toCatalog(value: Record<string, unknown>): Catalog {
  const { entries, plugins, locks, generatedAt } = value;
  if (!Array.isArray(entries) || !isObject(plugins) || !isObject(locks)) {
    throw invalid('catalog.json has an unknown format');
  }
  return {
    schema: 1,
    generatedAt: typeof generatedAt === 'string' ? generatedAt : '',
    entries: (entries as unknown[]).filter(isObject) as unknown as Catalog['entries'],
    plugins: plugins as Catalog['plugins'],
    locks: locks as Catalog['locks'],
  };
}

async function verifiedFile(
  context: Context,
  manifest: Manifest,
  cacheDir: string,
  name: keyof typeof MAX_FILE_BYTES,
): Promise<Uint8Array> {
  const entry = Object.hasOwn(manifest.files, name) ? manifest.files[name] : undefined;
  if (!entry) throw invalid(`${name} is not in the manifest`);
  if (entry.bytes > MAX_FILE_BYTES[name]) throw invalid(`${name} is too large`);
  const cached = await readSmall(path.join(cacheDir, name), entry.bytes);
  if (cached && (await verifyFileEntry(manifest, name, cached))) return cached;
  const bytes = await download(context, name, entry.bytes);
  if (!(await verifyFileEntry(manifest, name, bytes))) throw invalid(`${name} does not match the manifest`);
  return bytes;
}

/**
 * When the newest manifest this computer has accepted was generated: the one in the cache, if it is still
 * signed by a key we trust here. Its age does not matter, so it is verified as of its own date.
 */
async function acceptedAt(cacheDir: string, keys: KeyRing): Promise<number> {
  const manifestBytes = await readSmall(path.join(cacheDir, 'manifest.json'), MAX_MANIFEST_BYTES);
  const signature = await readSmall(path.join(cacheDir, 'manifest.json.sig'), MAX_SIGNATURE_BYTES);
  const cached = manifestBytes && parseManifest(manifestBytes);
  if (!manifestBytes || !signature || !cached) return Number.NEGATIVE_INFINITY;
  const checked = await verifyManifest({
    manifestBytes,
    sigBase64: utf8Decode(signature) ?? '',
    keys,
    now: Date.parse(cached.generatedAt),
    verify: verifyEd25519,
  });
  return checked.ok ? Date.parse(cached.generatedAt) : Number.NEGATIVE_INFINITY;
}

export async function loadSiteData(context: Context, cacheDir: string): Promise<SiteData> {
  const { io, endpoints } = context;
  const manifestBytes = await download(context, 'manifest.json', MAX_MANIFEST_BYTES);
  const signature = await download(context, 'manifest.json.sig', MAX_SIGNATURE_BYTES);
  const keys = selectKeyRing(io.build.publicKeys, { env: endpoints.keyEnv });
  const verified = await verifyManifest({
    manifestBytes,
    sigBase64: utf8Decode(signature) ?? '',
    keys,
    now: io.now(),
    verify: verifyEd25519,
  });
  if (!verified.ok) throw invalid(verified.reason);
  // A signed manifest stays valid for days, so whoever serves the site could replay an older one (with a
  // skill since blocklisted, say). The cache remembers the newest one accepted.
  if (Date.parse(verified.manifest.generatedAt) < (await acceptedAt(cacheDir, keys))) {
    throw invalid(
      'older than data this computer already accepted; try again later, or clear the cache folder that "keeprate privacy" shows',
    );
  }

  const configBytes = await verifiedFile(context, verified.manifest, cacheDir, 'config.json');
  const catalogBytes = await verifiedFile(context, verified.manifest, cacheDir, 'catalog.json');
  const data = {
    config: toConfig(parseJson(configBytes, 'config.json')),
    catalog: toCatalog(parseJson(catalogBytes, 'catalog.json')),
  };

  // The cache only saves downloads: a read-only home must not stop a share.
  try {
    await writePrivate(path.join(cacheDir, 'manifest.json'), manifestBytes);
    await writePrivate(path.join(cacheDir, 'manifest.json.sig'), signature);
    await writePrivate(path.join(cacheDir, 'config.json'), configBytes);
    await writePrivate(path.join(cacheDir, 'catalog.json'), catalogBytes);
  } catch {
    // Ignored.
  }
  return data;
}
