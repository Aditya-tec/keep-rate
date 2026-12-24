// pnpm catalog (spec 8.1). `--limit-repos N` crawls only the first N listed repositories (local smoke runs);
// `--skip-drop-gate` accepts a catalog much smaller than the live one (deliberate manual runs only).
import { join } from 'node:path';
import { buildBloom } from '@keeprate/protocol';
import { loadPublicKeys } from '../keys/public';
import type { RetryOptions } from '../lib/fetch';
import { writeJson, writeText } from '../lib/files';
import { createGitHub } from '../lib/github';
import { LiveError } from '../lib/live';
import { isMain, runMain, scriptArgs } from '../lib/main';
import { krEnv, loadOrigins } from '../lib/origins';
import { buildCatalog, CATALOG_TARGET_BYTES, sanityFailures } from './build';
import { crawl } from './crawl';
import { fetchLiveCatalog } from './fetch-live';
import { loadBlocklist, loadSources } from './sources';
import { loadState, saveState } from './state';
import {
  CATALOG_BLOOM,
  CATALOG_DETAILS,
  CATALOG_JSON,
  CATALOG_OUT_DIR,
  CRAWL_REPORT,
  CRAWL_STATE_FILE,
} from './types';

export interface CatalogArgs {
  limitRepos?: number;
  skipDropGate: boolean;
}

export function parseArgs(argv: readonly string[]): CatalogArgs {
  const args: CatalogArgs = { skipDropGate: false };
  const rest = argv.filter((a) => a !== '--');
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i] as string;
    if (arg === '--skip-drop-gate') args.skipDropGate = true;
    else if (arg === '--limit-repos' || arg.startsWith('--limit-repos=')) {
      const value = arg === '--limit-repos' ? rest[++i] : arg.slice('--limit-repos='.length);
      if (!value || !/^[1-9]\d*$/.test(value)) throw new Error('--limit-repos needs a positive integer');
      args.limitRepos = Number(value);
    } else throw new Error('usage: catalog [--limit-repos N] [--skip-drop-gate]');
  }
  return args;
}

export interface CatalogDeps {
  fetchImpl?: typeof fetch;
  sleep?: RetryOptions['sleep'];
  outDir?: string;
  stateFile?: string;
  sourcesFile?: string;
  blocklistFile?: string;
  originsFile?: string;
  publicKeysFile?: string;
  now?: Date;
  log?: (message: string) => void;
}

/** Entry count of the live catalog; undefined when there is none yet (nothing to compare with). */
async function liveEntryCount(
  env: Record<string, string | undefined>,
  deps: CatalogDeps,
): Promise<{ count?: number; note: string }> {
  const target = krEnv(env.KR_ENV);
  let publicKeys: ReturnType<typeof loadPublicKeys>;
  try {
    publicKeys = loadPublicKeys(deps.publicKeysFile);
  } catch {
    return { note: 'skipped: no public keys yet, so nothing can have been published' };
  }
  try {
    const live = await fetchLiveCatalog({
      site: loadOrigins(target, deps.originsFile).site,
      env: target,
      publicKeys,
      fetchImpl: deps.fetchImpl,
      sleep: deps.sleep,
      now: deps.now,
      allowStale: true,
    });
    return { count: live.catalog.entries.length, note: 'compared with the live catalog' };
  } catch (error) {
    if (error instanceof LiveError && error.kind === 'absent')
      return { note: 'skipped: no live catalog yet' };
    throw new Error(
      `cannot compare with the live catalog (${(error as Error).message}); rerun, or use --skip-drop-gate`,
    );
  }
}

export async function main(
  argv: readonly string[],
  env: Record<string, string | undefined> = process.env,
  deps: CatalogDeps = {},
): Promise<number> {
  const args = parseArgs(argv);
  const log = deps.log ?? console.log;
  const sources = loadSources(deps.sourcesFile);
  const blocklist = loadBlocklist(deps.blocklistFile);
  const token = env.CATALOG_GITHUB_TOKEN || undefined;
  if (!token) log('no CATALOG_GITHUB_TOKEN: using the small unauthenticated rate limit');
  const github = createGitHub({
    token,
    fetchImpl: deps.fetchImpl,
    sleep: deps.sleep,
    // With a token, waiting for the hourly reset is worth it; without one, fail quickly.
    maxRateLimitWaitMs: token ? 65 * 60_000 : 90_000,
  });
  const stateFile = deps.stateFile ?? CRAWL_STATE_FILE;
  const state = loadState(stateFile);

  let result: Awaited<ReturnType<typeof crawl>>;
  try {
    result = await crawl({
      github,
      sources,
      blocklist,
      state,
      limitRepos: args.limitRepos,
      fetchImpl: deps.fetchImpl,
      sleep: deps.sleep,
      log,
    });
  } finally {
    // What was learned is kept even when a run is cut short, so the next one needs fewer requests.
    saveState(stateFile, state);
  }

  const generatedAt = (deps.now ?? new Date()).toISOString();
  const { catalog, details, stats } = buildCatalog(result, generatedAt);
  const catalogText = `${JSON.stringify(catalog)}\n`;
  const bytes = Buffer.byteLength(catalogText);

  let dropGate: { count?: number; note: string } = { note: 'skipped: limited run' };
  if (args.skipDropGate) dropGate = { note: 'skipped: --skip-drop-gate' };
  else if (args.limitRepos === undefined) dropGate = await liveEntryCount(env, deps);
  const failures = sanityFailures(catalog, bytes, dropGate.count);
  if (bytes > CATALOG_TARGET_BYTES) result.warnings.push(`catalog.json is ${bytes} bytes (target 6 MB)`);

  const outDir = deps.outDir ?? CATALOG_OUT_DIR;
  writeJson(join(outDir, CRAWL_REPORT), {
    generatedAt,
    limitRepos: args.limitRepos ?? null,
    catalogBytes: bytes,
    crawl: result.stats,
    catalog: stats,
    dropGate,
    failures,
    repos: result.repos.map((r) => ({ repo: r.meta.repo, role: r.role, skills: r.skills.length })),
    warnings: result.warnings,
  });
  const { entries, aliases, aggregatorOnly, plugins, locks } = stats;
  log(
    `${entries} entries (${aliases} aliases, ${aggregatorOnly} aggregator-only left out), ${locks} lock keys, ` +
      `${plugins} plugin keys, ${bytes} bytes from ${result.stats.reposCrawled} repositories; ${dropGate.note}`,
  );
  if (failures.length > 0) throw new Error(`sanity gates failed: ${failures.join('; ')}`);

  writeText(join(outDir, CATALOG_JSON), catalogText);
  writeText(join(outDir, CATALOG_BLOOM), buildBloom(catalog.entries.map((e) => e.id)));
  writeJson(join(outDir, CATALOG_DETAILS), details);
  return 0;
}

if (isMain(import.meta.url)) runMain(() => main(scriptArgs()));
