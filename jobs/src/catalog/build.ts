// Canonicalisation and the output documents (spec 4.5, 8.1 steps 6, 7, 9 and 10).
import { type Catalog, type CatalogEntry, isValidSkillId, lockKey, pluginKey } from '@keeprate/protocol';
import type { CrawlResult } from './crawl';
import type { CatalogDetails, CrawledRepo, FoundSkill } from './types';

/** "The build fails above 10 MB" (spec 4.5), and the target that only warns. */
export const CATALOG_MAX_BYTES = 10_000_000;
export const CATALOG_TARGET_BYTES = 6_000_000;
export const MAX_DROP = 0.2;
/** Skills taken from one repository: named by a human, and found by search. */
export const LISTED_REPO_MAX_SKILLS = 2000;
export const DISCOVERED_REPO_MAX_SKILLS = 300;

export interface BuildStats {
  entries: number;
  /** Found skills that resolve to another ID: aggregator copies and second folders inside a repository. */
  aliases: number;
  /** Entries that share their fingerprint with a canonical entry of another repository. */
  copies: number;
  /** Fingerprints found only in aggregator repositories: not listed, since those are never canonical. */
  aggregatorOnly: number;
  ambiguousKeys: number;
  locks: number;
  plugins: number;
}

export interface BuildOptions {
  /** Fingerprint to the IDs that were canonical for it, the preferred one first. */
  sticky?: ReadonlyMap<string, readonly string[]>;
  maxBytes?: number;
}

export interface Built {
  catalog: Catalog;
  details: CatalogDetails;
  stats: BuildStats;
  /** Fingerprint to canonical ID. */
  canonical: Map<string, string>;
  /** Discovered repositories left out to stay under the size limit. */
  droppedRepos: string[];
  /** Skills left out by the per-repository limit. */
  overCap: { repo: string; skipped: number }[];
}

interface Copy {
  skill: FoundSkill;
  repo: CrawledRepo;
}

const compare = (a: string | number, b: string | number) => (a < b ? -1 : a > b ? 1 : 0);
const byPath = (a: FoundSkill, b: FoundSkill) =>
  compare(a.path.length, b.path.length) || compare(a.path, b.path);

/** Found by search: neither named in sources.yaml nor by a listed marketplace. */
export function isDiscovered(repo: CrawledRepo): boolean {
  return repo.role === 'other' && repo.listed !== true && repo.marketplace !== true;
}

/**
 * Which copy of a skill is canonical when nothing is remembered; aggregator copies never reach this. A
 * repository's age says nothing about who wrote a file, so it is not used (ADR-022).
 */
export function compareCopies(a: Copy, b: Copy): number {
  return (
    compare(a.repo.role === 'author' ? 0 : 1, b.repo.role === 'author' ? 0 : 1) ||
    compare(a.repo.listed ? 0 : 1, b.repo.listed ? 0 : 1) ||
    compare(a.repo.marketplace ? 0 : 1, b.repo.marketplace ? 0 : 1) ||
    compare(a.skill.firstSeen ?? '9999', b.skill.firstSeen ?? '9999') ||
    compare(b.repo.meta.stars, a.repo.meta.stars) ||
    compare(a.skill.repo, b.skill.repo) ||
    byPath(a.skill, b.skill)
  );
}

/**
 * Key to ID. A key that means two different skills is left out; a lower tier wins (the skill's own name over
 * its folder name, and a marketplace's plugin name over the one a plugin gives itself).
 */
function keyMap(pairs: { key: string; id: string; tier: number }[]): {
  map: Record<string, string>;
  ambiguous: number;
} {
  const seen = new Map<string, { tier: number; ids: Set<string> }>();
  for (const { key, id, tier } of pairs) {
    const current = seen.get(key);
    if (!current || tier < current.tier) seen.set(key, { tier, ids: new Set([id]) });
    else if (tier === current.tier) current.ids.add(id);
  }
  const unique: [string, string][] = [];
  for (const [key, { ids }] of seen)
    if (ids.size === 1) unique.push([key, ids.values().next().value as string]);
  unique.sort(([a], [b]) => compare(a, b));
  return { map: Object.fromEntries(unique), ambiguous: seen.size - unique.length };
}

/**
 * One entry per skill of every repository that is not an aggregator, so that a lock or plugin key resolves to
 * the repository it names. Copies share a fingerprint; the canonical one is listed first, which is what the
 * fingerprint match of the CLI picks.
 */
function assemble(
  repos: readonly CrawledRepo[],
  pluginRefs: CrawlResult['pluginRefs'],
  generatedAt: string,
  sticky: BuildOptions['sticky'],
): Omit<Built, 'droppedRepos' | 'overCap'> {
  // Any found skill's ID to the entry it resolves to.
  const resolved = new Map<string, string>();
  const byFp = new Map<string, Copy[]>();
  for (const repo of repos) {
    if (repo.role === 'aggregator') continue;
    // A second folder with the same skill in one repository is not a second entry.
    const own = new Map<string, FoundSkill>();
    for (const skill of [...repo.skills].sort(byPath)) {
      const first = own.get(skill.fp);
      if (first) resolved.set(skill.id, first.id);
      else {
        own.set(skill.fp, skill);
        resolved.set(skill.id, skill.id);
      }
    }
    for (const skill of own.values()) {
      const copies = byFp.get(skill.fp);
      if (copies) copies.push({ skill, repo });
      else byFp.set(skill.fp, [{ skill, repo }]);
    }
  }

  const canonical = new Map<string, string>();
  const first: Copy[] = [];
  const others: Copy[] = [];
  for (const [fp, copies] of byFp) {
    copies.sort(compareCopies);
    const remembered = (sticky?.get(fp) ?? [])
      .map((id) => copies.find((c) => c.skill.id === id))
      .find((c) => c !== undefined);
    const best = remembered ?? (copies[0] as Copy);
    canonical.set(fp, best.skill.id);
    first.push(best);
    others.push(...copies.filter((c) => c !== best));
  }

  // An aggregator copy stands for the canonical skill only when it is the same file, byte for byte.
  const shaById = new Map(first.map(({ skill }) => [skill.id, skill.sha]));
  const aggregatorOnly = new Set<string>();
  for (const repo of repos) {
    if (repo.role !== 'aggregator') continue;
    for (const skill of repo.skills) {
      const id = canonical.get(skill.fp);
      if (id === undefined) aggregatorOnly.add(skill.fp);
      else if (skill.sha !== undefined && shaById.get(id) === skill.sha) resolved.set(skill.id, id);
    }
  }

  const lockPairs: { key: string; id: string; tier: number }[] = [];
  for (const repo of repos) {
    const names = [repo.meta.repo, ...(repo.formerName ? [repo.formerName] : [])];
    for (const skill of repo.skills) {
      const id = resolved.get(skill.id);
      if (!id) continue;
      for (const name of names) {
        for (const [tier, skillName] of [skill.name, skill.folder].entries()) {
          if (!skillName.includes('|')) lockPairs.push({ key: lockKey(name, skillName), id, tier });
        }
      }
    }
  }
  const pluginPairs = pluginRefs.flatMap((ref) => {
    const id = resolved.get(ref.skillId);
    if (!id || ref.plugin.includes('|') || ref.skill.includes('|')) return [];
    const tier = (ref.byManifest ? 2 : 0) + (ref.byFolder ? 1 : 0);
    return [{ key: pluginKey(ref.marketplace, ref.plugin, ref.skill), id, tier }];
  });
  const locks = keyMap(lockPairs);
  const plugins = keyMap(pluginPairs);

  const pluginOf = new Map<string, string[]>();
  for (const [key, id] of Object.entries(plugins.map)) pluginOf.set(id, [...(pluginOf.get(id) ?? []), key]);

  const byId = (a: Copy, b: Copy) => compare(a.skill.id, b.skill.id);
  const entries: CatalogEntry[] = [];
  const details: CatalogDetails = { schema: 1, generatedAt, entries: {} };
  for (const { skill, repo } of [...first.sort(byId), ...others.sort(byId)]) {
    const keys = pluginOf.get(skill.id);
    // Prefer the plugin key of the skill's own repository.
    const pl = keys?.find((k) => k.startsWith(`${skill.repo}|`)) ?? keys?.[0];
    const { license, stars } = repo.meta;
    entries.push({
      id: skill.id,
      n: skill.name,
      fp: skill.fp,
      r: skill.repo,
      p: skill.path,
      ...(pl ? { pl } : {}),
      st: stars,
      ...(license ? { lic: license } : {}),
    });
    details.entries[skill.id] = {
      ...(skill.description ? { description: skill.description } : {}),
      ...(license ? { license } : {}),
    };
  }

  return {
    catalog: { schema: 1, generatedAt, entries, plugins: plugins.map, locks: locks.map },
    details,
    canonical,
    stats: {
      entries: entries.length,
      aliases: [...resolved].filter(([from, to]) => from !== to).length,
      copies: others.length,
      aggregatorOnly: aggregatorOnly.size,
      ambiguousKeys: locks.ambiguous + plugins.ambiguous,
      locks: Object.keys(locks.map).length,
      plugins: Object.keys(plugins.map).length,
    },
  };
}

const catalogBytes = (catalog: Catalog) => Buffer.byteLength(`${JSON.stringify(catalog)}\n`);

/** Roughly how much of catalog.json each repository accounts for: its entries and the keys that lead there. */
function bytesByRepo(catalog: Catalog): Map<string, number> {
  const sizes = new Map<string, number>();
  const repoOf = new Map(catalog.entries.map((e) => [e.id, e.r]));
  const add = (repo: string, bytes: number) => sizes.set(repo, (sizes.get(repo) ?? 0) + bytes);
  for (const entry of catalog.entries) add(entry.r, Buffer.byteLength(JSON.stringify(entry)) + 1);
  for (const [key, id] of [...Object.entries(catalog.plugins), ...Object.entries(catalog.locks)]) {
    add(repoOf.get(id) as string, Buffer.byteLength(JSON.stringify(key) + JSON.stringify(id)) + 2);
  }
  return sizes;
}

/**
 * Steps 6, 7 and 9. A repository over its skill limit is cut short, and a catalog over the size limit loses
 * the largest discovered repositories; if the listed ones alone are too big, `sanityFailures` stops the run.
 */
export function buildCatalog(
  crawl: Pick<CrawlResult, 'repos' | 'pluginRefs'>,
  generatedAt: string,
  options: BuildOptions = {},
): Built {
  const maxBytes = options.maxBytes ?? CATALOG_MAX_BYTES;
  const overCap: Built['overCap'] = [];
  let repos = crawl.repos.map((repo) => {
    const cap = isDiscovered(repo) ? DISCOVERED_REPO_MAX_SKILLS : LISTED_REPO_MAX_SKILLS;
    if (repo.skills.length <= cap) return repo;
    overCap.push({ repo: repo.meta.repo, skipped: repo.skills.length - cap });
    return { ...repo, skills: [...repo.skills].sort((a, b) => compare(a.path, b.path)).slice(0, cap) };
  });

  const droppedRepos: string[] = [];
  let built = assemble(repos, crawl.pluginRefs, generatedAt, options.sticky);
  for (let bytes = catalogBytes(built.catalog); bytes > maxBytes; bytes = catalogBytes(built.catalog)) {
    const sizes = bytesByRepo(built.catalog);
    const size = (repo: CrawledRepo) => sizes.get(repo.meta.repo) ?? 0;
    const candidates = repos
      .filter((repo) => isDiscovered(repo) && size(repo) > 0)
      .sort((a, b) => size(b) - size(a) || compare(a.meta.repo, b.meta.repo));
    if (candidates.length === 0) break;
    const drop = new Set<string>();
    for (let excess = bytes - maxBytes, i = 0; excess > 0 && i < candidates.length; i++) {
      const repo = candidates[i] as CrawledRepo;
      drop.add(repo.meta.repo);
      excess -= size(repo);
    }
    repos = repos.filter((repo) => !drop.has(repo.meta.repo));
    droppedRepos.push(...drop);
    built = assemble(repos, crawl.pluginRefs, generatedAt, options.sticky);
  }
  return { ...built, droppedRepos, overCap };
}

/** Step 10. Returns the reasons to fail; an empty list means the catalog may replace the live one. */
export function sanityFailures(catalog: Catalog, bytes: number, liveEntries: number | undefined): string[] {
  const failures: string[] = [];
  const count = catalog.entries.length;
  if (count === 0) failures.push('the catalog is empty');
  if (liveEntries !== undefined && count < liveEntries * (1 - MAX_DROP)) {
    failures.push(`entry count dropped more than ${MAX_DROP * 100}%: ${liveEntries} live, ${count} now`);
  }
  if (bytes > CATALOG_MAX_BYTES) failures.push(`catalog.json is ${bytes} bytes (limit ${CATALOG_MAX_BYTES})`);
  const ids = [
    ...catalog.entries.map((e) => e.id),
    ...Object.values(catalog.plugins),
    ...Object.values(catalog.locks),
  ];
  const invalid = ids.filter((id) => !isValidSkillId(id)).length;
  if (invalid > 0) failures.push(`${invalid} IDs fail the ID rules`);
  return failures;
}
