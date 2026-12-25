// pnpm sitedata [--fixture] (env KR_ENV, KR_CONFIG_JSON): spec 8.2 step 5.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { buildBloom, parseBloom, type RemoteConfig, sanitizeMessage } from '@keeprate/protocol';
import { fixtureAggregate } from '../aggregate/fixture';
import { AGGREGATE_FILE, loadCatalog } from '../aggregate/run';
import type { AggregateOutput } from '../aggregate/types';
import { CATALOG_BLOOM, CATALOG_DETAILS, CATALOG_OUT_DIR, type CatalogDetails } from '../catalog/types';
import { readJsonIfExists, writeJson, writeText } from '../lib/files';
import { isMain, runMain, scriptArgs } from '../lib/main';
import { krEnv, loadOrigins } from '../lib/origins';
import { REPO_ROOT } from '../lib/paths';
import { buildSiteFiles, type SiteFiles } from './build';
import { useFixtureCatalog } from './fixture-catalog';

export const WEB_DIR = join(REPO_ROOT, 'apps', 'web');
/** Written next to aggregate.json: things the owner should know (the publish workflow can open an issue). */
export const OPS_WARNINGS_FILE_NAME = 'ops-warnings.json';
/** Directories and files this job owns; they are cleared so nothing stale gets published. */
const OWNED = [
  'public/data/v1',
  'public/badge',
  'public/shields',
  'src/generated/leaderboard.json',
  'src/generated/skill-pages.json',
  'src/generated/scatter.json',
  'src/generated/site.json',
];

export const DEFAULT_CONFIG: RemoteConfig = {
  schema: 1,
  submissionsPaused: false,
  powBits: 20,
  minClientVersion: '1.0.0',
  message: null,
};

/** config.json, with single fields replaced by the KR_CONFIG_JSON object. */
export function loadConfig(override: string | undefined): RemoteConfig {
  if (!override) return DEFAULT_CONFIG;
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(override) as Record<string, unknown>;
  } catch {
    throw new Error('KR_CONFIG_JSON is not valid JSON');
  }
  const checks: Record<string, (v: unknown) => boolean> = {
    submissionsPaused: (v) => typeof v === 'boolean',
    powBits: (v) => Number.isInteger(v) && (v as number) >= 16 && (v as number) <= 28,
    minClientVersion: (v) => typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v),
    message: (v) => v === null || typeof v === 'string',
  };
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('KR_CONFIG_JSON must be an object');
  }
  for (const [key, field] of Object.entries(value)) {
    if (!Object.hasOwn(checks, key) || !checks[key]?.(field)) {
      throw new Error(`KR_CONFIG_JSON: invalid field "${key}"`);
    }
  }
  const config = { ...DEFAULT_CONFIG, ...(value as Partial<RemoteConfig>) };
  if (config.message !== null) config.message = sanitizeMessage(config.message);
  return config;
}

export function writeSiteFiles(webDir: string, files: SiteFiles): void {
  for (const owned of OWNED) rmSync(join(webDir, owned), { recursive: true, force: true });
  for (const [path, content] of files) writeText(join(webDir, path), content);
}

/** The crawler's output; the bloom filter is rebuilt if it is missing or unreadable. */
function readCatalogDir(dir: string) {
  const catalog = loadCatalog(dir);
  const bloomFile = join(dir, CATALOG_BLOOM);
  let bloom: Uint8Array | undefined = existsSync(bloomFile) ? readFileSync(bloomFile) : undefined;
  if (!bloom || !parseBloom(bloom)) bloom = buildBloom(catalog.entries.map((entry) => entry.id));
  return { catalog, bloom, details: readJsonIfExists<CatalogDetails>(join(dir, CATALOG_DETAILS)) };
}

export interface SitedataDeps {
  catalogDir?: string;
  aggregateFile?: string;
  webDir?: string;
}

export async function main(
  argv: readonly string[] = scriptArgs(),
  env: Record<string, string | undefined> = process.env,
  deps: SitedataDeps = {},
): Promise<number> {
  const fixture = argv.includes('--fixture');
  const catalogDir = deps.catalogDir ?? CATALOG_OUT_DIR;
  const aggregateFile = deps.aggregateFile ?? AGGREGATE_FILE;
  const target = krEnv(env.KR_ENV);
  const config = loadConfig(env.KR_CONFIG_JSON);

  const source = fixture ? useFixtureCatalog(catalogDir) : readCatalogDir(catalogDir);
  const { catalog } = source;
  let aggregate: AggregateOutput | undefined;
  if (fixture) {
    aggregate = await fixtureAggregate(catalog);
    writeJson(aggregateFile, aggregate);
  } else {
    aggregate = readJsonIfExists<AggregateOutput>(aggregateFile);
  }
  if (aggregate?.schema !== 1) throw new Error(`no valid ${aggregateFile}: run "aggregate" first`);

  const warnings = [...(aggregate.warnings ?? [])];
  const files = buildSiteFiles({
    ...source,
    aggregate,
    config,
    site: { env: target, ...loadOrigins(target) },
    onWarning: (message) => warnings.push(message),
  });
  writeSiteFiles(deps.webDir ?? WEB_DIR, files);
  // Rewritten on every run, so an old warning does not linger.
  writeJson(join(dirname(aggregateFile), OPS_WARNINGS_FILE_NAME), {
    generatedAt: aggregate.generatedAt,
    warnings,
  });
  for (const warning of warnings) console.warn(`warning: ${warning}`);

  const under = (prefix: string) => [...files.keys()].filter((path) => path.startsWith(prefix)).length;
  console.log(
    `sitedata${fixture ? ' (fixture)' : ''}: ${files.size} files ` +
      `(${under('public/data/v1/skills/')} skill shards, ${under('public/data/v1/names/')} name shards, ` +
      `${under('public/badge/')} badges, ${under('public/shields/')} shields)`,
  );
  return 0;
}

if (isMain(import.meta.url)) runMain(() => main());
