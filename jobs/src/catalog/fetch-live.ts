// pnpm catalog:fetch-live: the self-healing path of spec 8.1 step 9. Takes the catalog from the live
// site, verified against the committed public keys.
import { join } from 'node:path';
import { type Catalog, isValidSkillId, parseBloom } from '@keeprate/protocol';
import { loadPublicKeys } from '../keys/public';
import { writeJson, writeText } from '../lib/files';
import { LiveError, type LiveOptions, openLiveData } from '../lib/live';
import { isMain, runMain } from '../lib/main';
import { krEnv, loadOrigins } from '../lib/origins';
import { CATALOG_BLOOM, CATALOG_DETAILS, CATALOG_JSON, CATALOG_OUT_DIR, type CatalogDetails } from './types';

export interface LiveCatalog {
  catalog: Catalog;
  catalogBytes: Uint8Array;
  bloomBytes: Uint8Array;
}

/** Shape and ID checks of a catalog.json document. */
export function parseCatalog(bytes: Uint8Array): Catalog | undefined {
  let value: Partial<Catalog>;
  try {
    value = JSON.parse(Buffer.from(bytes).toString('utf8')) as Partial<Catalog>;
  } catch {
    return undefined;
  }
  if (value?.schema !== 1 || !Array.isArray(value.entries) || !value.plugins || !value.locks)
    return undefined;
  if (!value.entries.every((entry) => isValidSkillId(entry?.id))) return undefined;
  return value as Catalog;
}

export async function fetchLiveCatalog(options: LiveOptions): Promise<LiveCatalog> {
  const live = await openLiveData(options);
  const catalogBytes = await live.file(CATALOG_JSON);
  const bloomBytes = await live.file(CATALOG_BLOOM);
  const catalog = parseCatalog(catalogBytes);
  if (!catalog || !parseBloom(bloomBytes)) throw new LiveError('invalid', 'the live catalog is malformed');
  return { catalog, catalogBytes, bloomBytes };
}

export interface FetchLiveDeps {
  outDir?: string;
  publicKeysFile?: string;
  originsFile?: string;
  fetchImpl?: typeof fetch;
  sleep?: LiveOptions['sleep'];
  now?: Date;
  warn?: (message: string) => void;
}

export async function main(
  env: Record<string, string | undefined> = process.env,
  deps: FetchLiveDeps = {},
): Promise<number> {
  const target = krEnv(env.KR_ENV);
  const { site } = loadOrigins(target, deps.originsFile);
  const live = await fetchLiveCatalog({
    site,
    env: target,
    publicKeys: loadPublicKeys(deps.publicKeysFile),
    fetchImpl: deps.fetchImpl,
    sleep: deps.sleep,
    now: deps.now,
  });
  const outDir = deps.outDir ?? CATALOG_OUT_DIR;
  const details: CatalogDetails = { schema: 1, generatedAt: live.catalog.generatedAt, entries: {} };
  writeText(join(outDir, CATALOG_JSON), live.catalogBytes);
  writeText(join(outDir, CATALOG_BLOOM), live.bloomBytes);
  writeJson(join(outDir, CATALOG_DETAILS), details);
  (deps.warn ?? console.warn)(
    `${CATALOG_DETAILS} is not served by the site: wrote an empty one, so skill pages have no descriptions`,
  );
  console.log(`fetched ${live.catalog.entries.length} catalog entries from ${site}`);
  return 0;
}

if (isMain(import.meta.url)) runMain(() => main());
