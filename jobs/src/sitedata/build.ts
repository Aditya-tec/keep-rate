// Spec 8.2 step 5: every generated data file, as a pure function of the catalog and the aggregate.
// Keys of the result are paths under apps/web (see jobs/SITEDATA.md).
import {
  type BadgesIndex,
  type Catalog,
  type CatalogEntry,
  type LeaderboardData,
  type NamesShard,
  namesShardPath,
  type RemoteConfig,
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
import { badgeSvg, badgeValue, shieldsEndpoint } from './badges';
import { sanitizeDescription } from './text';

export const MAX_SKILL_PAGES = 2000;
const DATA = 'public/data/v1';

export interface SiteInput {
  catalog: Catalog;
  bloom: Uint8Array;
  details: CatalogDetails | undefined;
  aggregate: AggregateOutput;
  config: RemoteConfig;
  site: { env: KrEnv; site: string; api: string };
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
  if (aggregate.status === 'published') {
    skill.keep = aggregate.keep as number;
    skill.wilsonLower = aggregate.wilsonLower as number;
    skill.wilsonUpper = aggregate.wilsonUpper as number;
    skill.heavy = aggregate.heavy as number;
    skill.netsOk = true;
    skill.keepRank = aggregate.keepRank as number;
    skill.starsRank = aggregate.starsRank as number;
    skill.gap = aggregate.gap as number;
  }
  return skill;
}

function leaderboard(skills: readonly SkillPublicStats[], generatedAt: string): LeaderboardData {
  const published = skills.filter((s) => s.status === 'published');
  const byKeep = (a: SkillPublicStats, b: SkillPublicStats) =>
    (a.keepRank as number) - (b.keepRank as number);
  return {
    schema: 1,
    generatedAt,
    mostKept: [...published].sort(byKeep),
    mostStarred: [...published].sort((a, b) => b.stars - a.stars || byKeep(a, b)),
    gap: [...published].sort((a, b) => (b.gap as number) - (a.gap as number) || byKeep(a, b)),
    unlocking: skills
      .filter((s) => s.status === 'unlocking')
      .sort((a, b) => (b.n as number) - (a.n as number) || b.stars - a.stars || compare(a.id, b.id)),
  };
}

function skillPages(
  skills: readonly SkillPublicStats[],
  board: LeaderboardData,
  details: CatalogDetails | undefined,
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
    return page;
  });
}

/** fp8 to display name, sharded. A fingerprint prefix used twice is left out entirely. */
function namesShards(entries: readonly CatalogEntry[]): Map<string, NamesShard> {
  const names = new Map<string, string | undefined>();
  for (const entry of entries) {
    const fp8 = entry.fp.slice(0, 16);
    names.set(fp8, names.has(fp8) ? undefined : displayName(entry));
  }
  const shards = new Map<string, NamesShard>();
  for (const [fp8, name] of [...names].sort(([a], [b]) => compare(a, b))) {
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
  for (const [path, shard] of namesShards(entries)) files.set(`${DATA}/${path}`, json(shard));

  const skillById = new Map(skills.map((s) => [s.id, s]));
  const index: BadgesIndex = [];
  for (const { slug, skillId } of aggregate.badges) {
    if (!isSafeSlug(slug)) continue;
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

  const board = leaderboard(skills, generatedAt);
  files.set('src/generated/leaderboard.json', json(board));
  files.set('src/generated/skill-pages.json', json(skillPages(skills, board, input.details)));
  files.set('src/generated/site.json', json({ ...input.site, generatedAt }));
  return files;
}
