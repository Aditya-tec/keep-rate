// Spec 7.2 step 9: the catalog-ID bloom filter, fetched from the site and trusted only through the
// signed manifest (4.5). Cached per isolate. Only plain data is cached, never a pending request:
// Workers must not await I/O started by another request.
import {
  type Bloom,
  bloomHasSync,
  type KeyRing,
  parseBloom,
  selectKeyRing,
  utf8Decode,
  verifyFileEntry,
  verifyManifest,
} from '@keeprate/protocol';
import buildInfo from '../dist/build-info.json';
import { readCapped } from './body';
import { type Env, isStaging } from './env';
import { logError } from './log';

export const BLOOM_FILE = 'catalog-ids.bloom';
/** How long a verified filter is used. */
export const BLOOM_TTL_MS = 3_600_000;
/** How long a failed load is remembered, so an unpublished site is not fetched on every request. */
export const BLOOM_RETRY_MS = 60_000;
/** An unknown ID may mean the catalog is newer than the cached filter: reload, but not more often. */
export const BLOOM_RECHECK_MS = 300_000;

const FETCH_TIMEOUT_MS = 3_000;
const MAX_MANIFEST_BYTES = 1024 * 1024;
const MAX_SIGNATURE_BYTES = 1024;
const MAX_BLOOM_BYTES = 4 * 1024 * 1024;

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface BloomDeps {
  now: () => number;
  fetch: FetchLike;
}

/** KR_PUBLIC_KEYS_JSON when set, otherwise jobs/keys/public-keys.json as it was at build time. */
export function keyRing(env: Env, embedded: unknown = buildInfo.publicKeys): KeyRing {
  let keys = embedded;
  if (env.KR_PUBLIC_KEYS_JSON) {
    try {
      keys = JSON.parse(env.KR_PUBLIC_KEYS_JSON);
    } catch {
      keys = null;
    }
  }
  return selectKeyRing(keys, { env: isStaging(env) ? 'staging' : 'production' });
}

/** A rejected signature or hash means tampering or a key mix-up: worth one log line. */
class BloomRejected extends Error {
  override name = 'BloomRejected';
}

async function download(deps: BloomDeps, url: string, cap: number): Promise<Uint8Array | undefined> {
  const response = await deps.fetch(url, {
    redirect: 'manual',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (response.status !== 200) return undefined;
  return readCapped(response.body, cap);
}

/** The verified filter, or undefined when it cannot be had for any reason. Never throws. */
async function load(env: Env, deps: BloomDeps): Promise<Bloom | undefined> {
  const keys = keyRing(env);
  if (Object.keys(keys.byKeyId).length === 0) return undefined;
  try {
    const base = new URL('/data/v1/', env.SITE_ORIGIN).href;
    const [manifestBytes, signature] = await Promise.all([
      download(deps, `${base}manifest.json`, MAX_MANIFEST_BYTES),
      download(deps, `${base}manifest.json.sig`, MAX_SIGNATURE_BYTES),
    ]);
    if (!manifestBytes || !signature) return undefined;
    const verified = await verifyManifest({
      manifestBytes,
      sigBase64: utf8Decode(signature) ?? '',
      keys,
      now: deps.now(),
    });
    if (!verified.ok) throw new BloomRejected(`manifest rejected: ${verified.reason}`);
    const bytes = await download(deps, `${base}${BLOOM_FILE}`, MAX_BLOOM_BYTES);
    if (!bytes) return undefined;
    if (!(await verifyFileEntry(verified.manifest, BLOOM_FILE, bytes))) {
      throw new BloomRejected('filter does not match the manifest');
    }
    const bloom = parseBloom(bytes);
    if (!bloom) throw new BloomRejected('filter is malformed');
    return bloom;
  } catch (error) {
    if (error instanceof BloomRejected) logError(crypto.randomUUID(), 'bloom', error);
    return undefined;
  }
}

export interface BloomSource {
  /** The cached filter, loading it when there is none or it is older than the TTL. */
  get(env: Env): Promise<Bloom | undefined>;
  /** A freshly loaded filter if the cached one is old enough to be worth replacing. */
  recheck(env: Env): Promise<Bloom | undefined>;
}

export function createBloomSource(deps: BloomDeps): BloomSource {
  let cache: { bloom: Bloom; loadedAt: number } | undefined;
  let attemptedAt = Number.NEGATIVE_INFINITY;
  let failedAt = Number.NEGATIVE_INFINITY;

  async function reload(env: Env): Promise<Bloom | undefined> {
    attemptedAt = deps.now();
    const bloom = await load(env, deps);
    if (bloom) cache = { bloom, loadedAt: deps.now() };
    else failedAt = deps.now();
    return bloom;
  }

  return {
    async get(env) {
      if (cache && deps.now() - cache.loadedAt < BLOOM_TTL_MS) return cache.bloom;
      // Requests that arrive while the first load is still running start their own.
      if (deps.now() - failedAt < BLOOM_RETRY_MS) return undefined;
      return reload(env);
    },
    async recheck(env) {
      if (deps.now() - attemptedAt < BLOOM_RECHECK_MS) return undefined;
      return reload(env);
    },
  };
}

/**
 * Index of the first ID the filter has never seen, or -1. The pure-JS SHA-256 is deliberate: for many
 * short inputs it costs less CPU in workerd than one WebCrypto or node:crypto call each (see README).
 */
function firstUnknown(bloom: Bloom, ids: readonly string[]): number {
  return ids.findIndex((id) => !bloomHasSync(bloom, id));
}

export type Membership = { verified: boolean } | { unknownIndex: number };

/** `verified: false` when no filter is available; aggregation then filters exactly (spec 8.3). */
export async function checkMembership(
  source: BloomSource,
  env: Env,
  ids: readonly string[],
): Promise<Membership> {
  if (ids.length === 0) return { verified: true };
  const bloom = await source.get(env);
  if (!bloom) return { verified: false };
  let unknown = firstUnknown(bloom, ids);
  if (unknown >= 0) {
    const newer = await source.recheck(env);
    if (newer) unknown = firstUnknown(newer, ids);
  }
  return unknown >= 0 ? { unknownIndex: unknown } : { verified: true };
}
