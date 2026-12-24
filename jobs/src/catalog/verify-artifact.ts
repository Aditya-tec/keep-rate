// pnpm catalog:verify-artifact (env KR_ENV): the sanity gates of spec 8.1 step 10 again, for a catalog that
// another workflow run made, before it is aggregated and signed (ADR-024). Exit 1: do not use it.
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { buildBloom, isValidSkillId } from '@keeprate/protocol';
import { loadPublicKeys } from '../keys/public';
import type { RetryOptions } from '../lib/fetch';
import { readJsonIfExists, writeJson } from '../lib/files';
import { LiveError } from '../lib/live';
import { isMain, runMain } from '../lib/main';
import { type KrEnv, krEnv, loadOrigins } from '../lib/origins';
import { JOBS_DIR } from '../lib/paths';
import { CATALOG_MAX_BYTES, sanityFailures } from './build';
import { fetchLiveCatalog, parseCatalog } from './fetch-live';
import { CATALOG_BLOOM, CATALOG_DETAILS, CATALOG_JSON, CATALOG_OUT_DIR, type CatalogDetails } from './types';

/** Outside the catalog folder, which is deleted when the artifact is rejected. */
export const ARTIFACT_CHECK_FILE_NAME = 'artifact-check.json';
export const ARTIFACT_CHECK_FILE = join(JOBS_DIR, 'out', ARTIFACT_CHECK_FILE_NAME);

export interface ArtifactCheck {
  checkedAt: string;
  /** Why the artifact must not be used; empty when it passed. */
  failures: string[];
  /** Passed, but the owner should know. */
  warnings: string[];
}

export interface VerifyArtifactDeps {
  dir?: string;
  outFile?: string;
  publicKeysFile?: string;
  originsFile?: string;
  fetchImpl?: typeof fetch;
  sleep?: RetryOptions['sleep'];
  now?: Date;
}

interface Baseline {
  /** Entries in the live catalog; absent when there is nothing to compare with. */
  count?: number;
  failure?: string;
  warning?: string;
}

/** What the drop gate compares with. A live site that does not answer must not let a small catalog through. */
async function liveBaseline(env: KrEnv, deps: VerifyArtifactDeps): Promise<Baseline> {
  let publicKeys: ReturnType<typeof loadPublicKeys>;
  try {
    publicKeys = loadPublicKeys(deps.publicKeysFile);
  } catch {
    return {}; // no public keys yet, so nothing can have been published
  }
  try {
    const live = await fetchLiveCatalog({
      site: loadOrigins(env, deps.originsFile).site,
      env,
      publicKeys,
      fetchImpl: deps.fetchImpl,
      sleep: deps.sleep,
      now: deps.now,
      allowStale: true,
    });
    return { count: live.catalog.entries.length };
  } catch (error) {
    const { message } = error as Error;
    const kind = error instanceof LiveError ? error.kind : 'unavailable';
    if (kind === 'absent') return {};
    // Data that no longer verifies (a retired key, for one) is no baseline, and publishing is what repairs it.
    if (kind === 'invalid') {
      return { warning: `the drop gate was skipped: the live catalog does not verify (${message})` };
    }
    return { failure: `cannot compare with the live catalog (${message})` };
  }
}

function fileSize(path: string): number | undefined {
  try {
    return statSync(path).size;
  } catch {
    return undefined;
  }
}

function detailsFailures(dir: string): string[] {
  const path = join(dir, CATALOG_DETAILS);
  if (fileSize(path) === undefined) return [`${CATALOG_DETAILS} is missing`];
  const details = readJsonIfExists<Partial<CatalogDetails>>(path);
  if (details?.schema !== 1 || typeof details.entries !== 'object' || details.entries === null) {
    return [`${CATALOG_DETAILS} is malformed`];
  }
  const invalid = Object.keys(details.entries).filter((id) => !isValidSkillId(id)).length;
  return invalid > 0 ? [`${invalid} IDs in ${CATALOG_DETAILS} fail the ID rules`] : [];
}

function catalogFailures(
  dir: string,
  liveEntries: number | undefined,
): { entries: number; failures: string[] } {
  const path = join(dir, CATALOG_JSON);
  const bytes = fileSize(path);
  if (bytes === undefined) return { entries: 0, failures: [`${CATALOG_JSON} is missing`] };
  // Not even read when it is too big.
  if (bytes > CATALOG_MAX_BYTES) {
    return { entries: 0, failures: [`${CATALOG_JSON} is ${bytes} bytes (limit ${CATALOG_MAX_BYTES})`] };
  }
  const catalog = parseCatalog(readFileSync(path));
  if (!catalog)
    return { entries: 0, failures: [`${CATALOG_JSON} is malformed or has an ID that fails the ID rules`] };

  const failures = sanityFailures(catalog, bytes, liveEntries);
  // The Worker accepts the IDs in the filter, so it must be the filter of exactly these entries.
  const bloom = buildBloom(catalog.entries.map((entry) => entry.id));
  const size = fileSize(join(dir, CATALOG_BLOOM));
  if (size !== bloom.length || !readFileSync(join(dir, CATALOG_BLOOM)).equals(bloom)) {
    failures.push(`${CATALOG_BLOOM} is not the filter of the catalog's IDs`);
  }
  return { entries: catalog.entries.length, failures };
}

export async function main(
  env: Record<string, string | undefined> = process.env,
  deps: VerifyArtifactDeps = {},
): Promise<number> {
  const target = krEnv(env.KR_ENV);
  const dir = deps.dir ?? CATALOG_OUT_DIR;
  const baseline = await liveBaseline(target, deps);
  const { entries, failures } = catalogFailures(dir, baseline.count);
  failures.push(...detailsFailures(dir));
  if (baseline.failure) failures.push(baseline.failure);

  const check: ArtifactCheck = {
    checkedAt: (deps.now ?? new Date()).toISOString(),
    failures,
    warnings: baseline.warning ? [baseline.warning] : [],
  };
  writeJson(deps.outFile ?? ARTIFACT_CHECK_FILE, check);
  for (const warning of check.warnings) console.log(`::warning::catalog artifact: ${warning}`);
  if (failures.length > 0) {
    console.error(`the catalog artifact failed the sanity gates: ${failures.join('; ')}`);
    return 1;
  }
  const compared = baseline.count === undefined ? 'nothing live to compare with' : `${baseline.count} live`;
  console.log(`catalog artifact passed the sanity gates: ${entries} entries (${compared})`);
  return 0;
}

if (isMain(import.meta.url)) runMain(() => main());
