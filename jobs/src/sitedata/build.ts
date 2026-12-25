// Spec 8.2 step 5: every generated data file, as a pure function of the catalog and the aggregate.
// Keys of the result are paths under apps/web (see jobs/SITEDATA.md).
import {
  type BadgesIndex,
  type Catalog,
  type CatalogEntry,
  type LeaderboardData,
  type NamesShard,
  namesShardPath,
  PUBLISH_MIN_N,
  PUBLISH_MIN_NETS,
  type RemoteConfig,
  reachablePairs,
  type SiteStats,
  type SkillPageData,
  type SkillPublicStats,
  type SkillsShard,
  sanitizeName,
  skillsShardPathSync,
  slugForIdSync,
} from '@keeprate/protocol';
import { isSafeSlug } from '../aggregate/compute';
import type { AggregateOutput, SkillAggregate } from '../aggregate/types';
import type { CatalogDetails } from '../catalog/types';
import type { KrEnv } from '../lib/origins';
import { BADGE_RUNBOOK_FILES } from '../publish/check-dist';
import { badgeSvg, badgeValue, shieldsEndpoint } from './badges';
import { scatterData } from './scatter';
import { sanitizeDescription } from './text';

export const MAX_SKILL_PAGES = 2000;
/** `jobs og` renders an image for this many entries of skill-pages.json. */
const OG_SKILL_IMAGES = 300;
/** Room left for files of the build that nothing here counts: pages, scripts, styles, the manifest. */
export const STATIC_FILE_RESERVE = 500;
const DATA = 'public/data/v1';

export interface SiteInput {
  catalog: Catalog;
  bloom: Uint8Array;
  details: CatalogDetails | undefined;
  aggregate: AggregateOutput;
  config: RemoteConfig;
  site: { env: KrEnv; site: string; api: string };
  /** File budget of the whole build; badges are left out to stay under it. */
  maxFiles?: number;
  onWarning?: (message: string) => void;
}

export type SiteFiles = Map<string, string | Uint8Array>;

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const json = (value: unknown): string => `${JSON.stringify(value)}\n`;

function displayName(entry: CatalogEntry): string {
  return sanitizeName(entry.n).trim() || sanitizeName(entry.p.split('/').at(-1) ?? 'skill');
}

function publicStats(entry: CatalogEntry, aggregate: SkillAggregate | undefined): SkillPublicStats {
  const skill: SkillPublicStats = {
    id: entry.id,
    slug: slugForIdSync(entry.id),
    name: displayName(entry),
    repo: entry.r,
    path: entry.p,
    stars: entry.st,
    status: aggregate?.status ?? 'collecting',
  };
  if (entry.lic) skill.license = entry.lic;
  if (!aggregate) return skill;
  // Explicit allowlist: internal fields (kept, flags) never leave the job.
  if (aggregate.status === 'published' || aggregate.status === 'unlocking') skill.n = aggregate.n as number;
  // Capped at the requirement: the meter needs no more.
  if (aggregate.status === 'unlocking' && aggregate.nets !== undefined)
    skill.nets = Math.min(aggregate.nets, PUBLISH_MIN_NETS);
  if (aggregate.status === 'published') {
    skill.keep = aggregate.keep as number;
    skill.wilsonLower = aggregate.wilsonLower as number;
    skill.wilsonUpper = aggregate.wilsonUpper as number;
    skill.heavy = aggregate.heavy as number;
    skill.netsOk = true;
    // Published but below the ranking bar: a rate and an interval, no rank.
    if (aggregate.keepRank !== undefined) {
      skill.keepRank = aggregate.keepRank;
      skill.starsRank = aggregate.starsRank as number;
      skill.gap = aggregate.gap as number;
    }
  }
  return skill;
}

/** How close an unlocking skill is, 0 to 1: on the requirement it is further from, then on both together. */
function closeness(skill: SkillPublicStats): [number, number] {
  const installs = Math.min(1, (skill.n ?? 0) / PUBLISH_MIN_N);
  const networks = Math.min(1, (skill.nets ?? 0) / PUBLISH_MIN_NETS);
  return [Math.min(installs, networks), installs + networks];
}

function byCloseness(a: SkillPublicStats, b: SkillPublicStats): number {
  const [worstA, bothA] = closeness(a);
  const [worstB, bothB] = closeness(b);
  return worstB - worstA || bothB - bothA || b.stars - a.stars || compare(a.id, b.id);
}

function leaderboard(skills: readonly SkillPublicStats[], generatedAt: string): LeaderboardData {
  const published = skills.filter((s) => s.status === 'published');
  const ranked = published.filter((s) => s.keepRank !== undefined);
  const byKeep = (a: SkillPublicStats, b: SkillPublicStats) =>
    (a.keepRank as number) - (b.keepRank as number);
  // "Published, not yet ranked": at the end of mostKept, without keepRank (jobs/SITEDATA.md).
  const unranked = published
    .filter((s) => s.keepRank === undefined)
    .sort(
      (a, b) =>
        (b.wilsonLower as number) - (a.wilsonLower as number) ||
        (b.n as number) - (a.n as number) ||
        compare(a.id, b.id),
    );
  return {
    schema: 1,
    generatedAt,
    mostKept: [...ranked.sort(byKeep), ...unranked],
    mostStarred: [...ranked].sort((a, b) => b.stars - a.stars || byKeep(a, b)),
    gap: [...ranked].sort((a, b) => (b.gap as number) - (a.gap as number) || byKeep(a, b)),
    unlocking: skills.filter((s) => s.status === 'unlocking').sort(byCloseness),
  };
}

function skillPages(
  skills: readonly SkillPublicStats[],
  board: LeaderboardData,
  details: CatalogDetails | undefined,
  aggregates: ReadonlyMap<string, SkillAggregate>,
): SkillPageData[] {
  const others = skills
    .filter((s) => s.status !== 'published')
    .sort((a, b) => b.stars - a.stars || (b.n ?? 0) - (a.n ?? 0) || compare(a.id, b.id));
  return [...board.mostKept, ...others].slice(0, MAX_SKILL_PAGES).map((skill) => {
    const detail = details?.entries[skill.id];
    const page: SkillPageData = { ...skill };
    const description = sanitizeDescription(detail?.description ?? '');
    if (description) page.description = description;
    if (!page.license && detail?.license) page.license = detail.license;
    // Only on skill pages (not in the shards), and only next to a published number.
    const trend = skill.status === 'published' ? aggregates.get(skill.id)?.trend : undefined;
    if (trend) page.trend = trend;
    return page;
  });
}

/**
 * fp8 to display name, sharded. Copies of one skill share a fingerprint and the first entry (the canonical
 * one) names it; a prefix shared by two different fingerprints is left out entirely.
 */
function namesShards(entries: readonly CatalogEntry[]): Map<string, NamesShard> {
  const names = new Map<string, { fp: string; name: string | undefined }>();
  for (const entry of entries) {
    const fp8 = entry.fp.slice(0, 16);
    const seen = names.get(fp8);
    if (!seen) names.set(fp8, { fp: entry.fp, name: displayName(entry) });
    else if (seen.fp !== entry.fp) seen.name = undefined;
  }
  const shards = new Map<string, NamesShard>();
  for (const [fp8, { name }] of [...names].sort(([a], [b]) => compare(a, b))) {
    if (name === undefined || !/^[0-9a-f]{16}$/.test(fp8)) continue;
    const path = namesShardPath(fp8);
    const shard = shards.get(path) ?? {};
    shard[fp8] = name;
    shards.set(path, shard);
  }
  return shards;
}

export function buildSiteFiles(input: SiteInput): SiteFiles {
  const { catalog, aggregate } = input;
  const { generatedAt } = aggregate;
  const files: SiteFiles = new Map();
  const entries = [...catalog.entries].sort((a, b) => compare(a.id, b.id));
  const byId = new Map(aggregate.skills.map((s) => [s.id, s]));
  const skills = entries.map((entry) => publicStats(entry, byId.get(entry.id)));

  const slugs = new Set(skills.map((s) => s.slug));
  if (slugs.size !== skills.length) throw new Error('slug collision in the catalog (spec 4.2)');

  const served: Catalog = {
    schema: 1,
    generatedAt: catalog.generatedAt,
    entries: catalog.entries.map((entry) => ({ ...entry, n: displayName(entry) })),
    plugins: catalog.plugins,
    locks: catalog.locks,
  };
  files.set(`${DATA}/catalog.json`, json(served));
  files.set(`${DATA}/catalog-ids.bloom`, input.bloom);
  files.set(`${DATA}/config.json`, json(input.config));
  files.set(`${DATA}/distribution.json`, json(aggregate.distribution));

  const count = (status: string) => skills.filter((s) => s.status === status).length;
  const stats: SiteStats = {
    schema: 1,
    generatedAt,
    contributors: aggregate.contributors,
    activeContributors: aggregate.activeContributors,
    skillsTracked: skills.length,
    skillsPublished: count('published'),
    skillsUnlocking: count('unlocking'),
  };
  files.set(`${DATA}/stats.json`, json(stats));

  const shards = new Map<string, SkillsShard>();
  for (const skill of skills) {
    const path = skillsShardPathSync(skill.id);
    const shard = shards.get(path) ?? {};
    shard[skill.id] = skill;
    shards.set(path, shard);
  }
  // Only non-empty shards exist; readers treat 404 as empty.
  for (const [path, shard] of shards) files.set(`${DATA}/${path}`, json(shard));
  for (const [path, shard] of namesShards(catalog.entries)) files.set(`${DATA}/${path}`, json(shard));

  const board = leaderboard(skills, generatedAt);
  const pages = skillPages(skills, board, input.details, byId);

  // Badge files are the only part of the build that grows without bound, so they are what gives way: the
  // newest first. Everything else is counted (or reserved for) before them.
  const skillById = new Map(skills.map((s) => [s.id, s]));
  const maxFiles = input.maxFiles ?? BADGE_RUNBOOK_FILES;
  const dataFiles = [...files.keys()].filter((path) => path.startsWith('public/')).length + 1;
  const images = Math.min(pages.length, OG_SKILL_IMAGES) + reachablePairs().length + 2;
  const budget = maxFiles - dataFiles - pages.length - images - STATIC_FILE_RESERVE;
  const oldestFirst = aggregate.badges
    .filter((badge) => isSafeSlug(badge.slug))
    .sort((a, b) => compare(a.firstDay ?? '', b.firstDay ?? '') || compare(a.slug, b.slug));
  let used = 0;
  let kept = 0;
  for (const { skillId } of oldestFirst) {
    const cost = skillById.get(skillId)?.status === 'published' ? 2 : 1;
    if (used + cost > budget) break;
    used += cost;
    kept += 1;
  }
  if (kept < oldestFirst.length) {
    input.onWarning?.(
      `badges: ${oldestFirst.length - kept} newest badges left out to keep the site under ${maxFiles} files ` +
        '(docs/RUNBOOK.md, "Badge file budget")',
    );
  }

  const index: BadgesIndex = [];
  for (const { slug, skillId } of oldestFirst.slice(0, kept)) {
    const skill = skillById.get(skillId);
    // A skill that left the catalog keeps its badge (README links never break).
    const [owner, repo, last] = slug.split('/') as [string, string, string];
    const name = skill?.name ?? last.replace(/-[0-9a-f]{6}$/, '');
    const value = badgeValue(skill ?? { status: 'collecting' });
    files.set(`public/badge/${slug}.svg`, badgeSvg(name, value));
    if (skill?.status === 'published') {
      files.set(`public/shields/${slug}.json`, json(shieldsEndpoint(value)));
    }
    index.push({ slug, name, repo: skill?.repo ?? `${owner}/${repo}` });
  }
  index.sort((a, b) => compare(a.name, b.name) || compare(a.slug, b.slug));
  files.set(`${DATA}/badges-index.json`, json(index));

  files.set('src/generated/leaderboard.json', json(board));
  files.set('src/generated/skill-pages.json', json(pages));
  files.set('src/generated/scatter.json', json(scatterData(board.mostKept, generatedAt)));
  files.set('src/generated/site.json', json({ ...input.site, generatedAt }));
  return files;
}
