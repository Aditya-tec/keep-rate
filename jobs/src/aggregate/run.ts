// pnpm aggregate [--fixture]: spec 8.3. Writes jobs/out/aggregate.json.
import { dirname, join } from 'node:path';
import type { Catalog } from '@keeprate/protocol';
import { parseCatalog } from '../catalog/fetch-live';
import { CATALOG_JSON, CATALOG_OUT_DIR } from '../catalog/types';
import { readJsonIfExists, writeJson } from '../lib/files';
import { isMain, runMain, scriptArgs } from '../lib/main';
import { JOBS_DIR } from '../lib/paths';
import { useFixtureCatalog } from '../sitedata/fixture-catalog';
import { computeAggregate } from './compute';
import { fixtureAggregate } from './fixture';
import { d1, loadAggregateRows, loadModeration, type QueryFn, writeAggregateResults } from './queries';
import type { AggregateOutput } from './types';

export const AGGREGATE_FILE = join(JOBS_DIR, 'out', 'aggregate.json');
/** Written next to it: what a moderator should look at (ADR-022). Not part of the site. */
export const REVIEW_FILE_NAME = 'review-candidates.json';

export function loadCatalog(dir: string = CATALOG_OUT_DIR): Catalog {
  const json = readJsonIfExists<unknown>(join(dir, CATALOG_JSON));
  const catalog = json === undefined ? undefined : parseCatalog(Buffer.from(JSON.stringify(json)));
  if (!catalog)
    throw new Error(`no valid ${CATALOG_JSON} in ${dir}: run "catalog" or "catalog:fetch-live" first`);
  return catalog;
}

export interface AggregateDeps {
  catalogDir?: string;
  outFile?: string;
  query?: QueryFn;
  now?: Date;
}

export async function main(
  argv: readonly string[] = scriptArgs(),
  deps: AggregateDeps = {},
): Promise<number> {
  const fixture = argv.includes('--fixture');
  const catalogDir = deps.catalogDir ?? CATALOG_OUT_DIR;
  const catalog = fixture ? useFixtureCatalog(catalogDir).catalog : loadCatalog(catalogDir);

  let output: AggregateOutput;
  if (fixture) {
    output = await fixtureAggregate(catalog);
  } else {
    const query = deps.query ?? d1;
    const now = deps.now ?? new Date();
    const moderation = await loadModeration(query);
    const rows = await loadAggregateRows(query, now.toISOString().slice(0, 10), moderation);
    output = computeAggregate(rows, catalog, moderation, now);
    await writeAggregateResults(query, output);
  }
  const outFile = deps.outFile ?? AGGREGATE_FILE;
  writeJson(outFile, output);
  writeJson(join(dirname(outFile), REVIEW_FILE_NAME), {
    generatedAt: output.generatedAt,
    ...output.reviewCandidates,
  });

  const count = (status: string) => output.skills.filter((s) => s.status === status).length;
  // Numbers only: CI logs are public.
  console.log(
    `aggregate${fixture ? ' (fixture)' : ''}: ${output.activeContributors} active installs, ` +
      `${count('published')} published, ${count('unlocking')} unlocking, ${count('under_review')} under review, ` +
      `${output.badges.length} badges; to review: ${output.reviewCandidates.skills.length} skills, ` +
      `${output.reviewCandidates.clusters.length} identical setups`,
  );
  return 0;
}

if (isMain(import.meta.url)) runMain(() => main());
