// Spec 4.5 and 9.6: the signed public data, trusted only after the signature, the age and every hash have
// been checked, the same way the CLI does it, and never older than data this browser already accepted
// (ADR-023).
import {
  base64Decode,
  type Catalog,
  type KeyRing,
  MANIFEST_MAX_FUTURE_DAYS,
  type Manifest,
  type RemoteConfig,
  utf8Decode,
  verifyFileEntry,
  verifyManifest,
} from '@keeprate/protocol';
import { type Fetch, httpRequest, TooLarge } from './http';

const MAX_MANIFEST_BYTES = 1024 * 1024;
const MAX_SIGNATURE_BYTES = 1024;
const MAX_FILE_BYTES = { 'config.json': 64 * 1024, 'catalog.json': 12 * 1024 * 1024 } as const;
const DAY_MS = 86_400_000;

export type DataProblem = 'unsupported' | 'unavailable' | 'invalid' | 'older';

export class DataError extends Error {
  override name = 'DataError';

  constructor(readonly problem: DataProblem) {
    super(problem);
  }
}

export interface SiteData {
  config: RemoteConfig;
  catalog: Catalog;
}

/** Where the newest accepted generatedAt is remembered. */
export interface Newest {
  read(): string | null;
  write(generatedAt: string): void;
}

export interface LoadOptions {
  keys: KeyRing;
  now: number;
  newest: Newest;
  fetch: Fetch;
}

async function download(fetcher: Fetch, name: string, maxBytes: number): Promise<Uint8Array> {
  try {
    const reply = await httpRequest(fetcher, `/data/v1/${name}`, { cache: 'no-cache' }, maxBytes);
    if (reply.status !== 200) throw new DataError('unavailable');
    return reply.bytes;
  } catch (error) {
    if (error instanceof DataError) throw error;
    throw new DataError(error instanceof TooLarge ? 'invalid' : 'unavailable');
  }
}

async function canVerify(keys: KeyRing): Promise<boolean> {
  const key = base64Decode(Object.values(keys.byKeyId)[0] ?? '');
  if (!key) return true;
  try {
    await crypto.subtle.importKey('raw', key, { name: 'Ed25519' }, false, ['verify']);
    return true;
  } catch {
    return false;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJson(bytes: Uint8Array): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(utf8Decode(bytes) ?? '');
  } catch {
    value = undefined;
  }
  if (!isObject(value) || value.schema !== 1) throw new DataError('invalid');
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
    throw new DataError('invalid');
  }
  return { schema: 1, submissionsPaused, powBits, minClientVersion, message };
}

function toCatalog(value: Record<string, unknown>): Catalog {
  const { entries, plugins, locks, generatedAt } = value;
  if (!Array.isArray(entries) || !isObject(plugins) || !isObject(locks)) throw new DataError('invalid');
  return {
    schema: 1,
    generatedAt: typeof generatedAt === 'string' ? generatedAt : '',
    entries: (entries as unknown[]).filter(isObject) as unknown as Catalog['entries'],
    plugins: plugins as Catalog['plugins'],
    locks: locks as Catalog['locks'],
  };
}

async function verifiedFile(
  fetcher: Fetch,
  manifest: Manifest,
  name: keyof typeof MAX_FILE_BYTES,
): Promise<Uint8Array> {
  const entry = Object.hasOwn(manifest.files, name) ? manifest.files[name] : undefined;
  if (!entry || entry.bytes > MAX_FILE_BYTES[name]) throw new DataError('invalid');
  const bytes = await download(fetcher, name, entry.bytes);
  if (!(await verifyFileEntry(manifest, name, bytes))) throw new DataError('invalid');
  return bytes;
}

export async function loadSiteData({ keys, now, newest, fetch }: LoadOptions): Promise<SiteData> {
  if (!(await canVerify(keys))) throw new DataError('unsupported');
  const manifestBytes = await download(fetch, 'manifest.json', MAX_MANIFEST_BYTES);
  const signature = await download(fetch, 'manifest.json.sig', MAX_SIGNATURE_BYTES);
  const verified = await verifyManifest({
    manifestBytes,
    sigBase64: utf8Decode(signature) ?? '',
    keys,
    now,
  });
  if (!verified.ok) throw new DataError('invalid');

  const generatedAt = Date.parse(verified.manifest.generatedAt);
  const stored = Date.parse(newest.read() ?? '');
  // A time further ahead than any manifest may be can only be damage: ignored, not a lockout.
  const accepted = stored <= now + MANIFEST_MAX_FUTURE_DAYS * DAY_MS ? stored : Number.NEGATIVE_INFINITY;
  if (generatedAt < accepted) throw new DataError('older');

  const config = toConfig(parseJson(await verifiedFile(fetch, verified.manifest, 'config.json')));
  const catalog = toCatalog(parseJson(await verifiedFile(fetch, verified.manifest, 'catalog.json')));
  try {
    newest.write(verified.manifest.generatedAt);
  } catch {
    // Storage may be full or refused; sharing checks that separately.
  }
  return { config, catalog };
}
