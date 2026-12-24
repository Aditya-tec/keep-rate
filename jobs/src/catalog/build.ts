// Canonicalisation and the output documents (spec 4.5, 8.1 steps 6, 7, 9 and 10).
import { type Catalog, type CatalogEntry, isValidSkillId, lockKey, pluginKey } from '@keeprate/protocol';
import type { CrawlResult } from './crawl';
import type { CatalogDetails, CrawledRepo, FoundSkill } from './types';

/** "The build fails above 10 MB" (spec 4.5), and the target that only warns. */
export const CATALOG_MAX_BYTES = 10_000_000;
export const CATALOG_TARGET_BYTES = 6_000_000;
export const MAX_DROP = 0.2;

export interface BuildStats {
  entries: number;
  /** Skills that are copies of a canonical entry (matched through locks, plugins or the fingerprint). */
  aliases: number;
  /** Fingerprints found only in aggregator repositories: not listed, since those are never canonical. */
  aggregatorOnly: number;
  ambiguousKeys: number;
  locks: number;
  plugins: number;
}

interface Copy {
  skill: FoundSkill;
  repo: CrawledRepo;
}

const compare = (a: string | number, b: string | number) => (a < b ? -1 : a > b ? 1 : 0);

/** Preference order of step 6; aggregator copies never reach this. */
export function compareCopies(a: Copy, b: Copy): number {
  return (
    compare(a.repo.role === 'author' ? 0 : 1, b.repo.role === 'author' ? 0 : 1) ||
    compare(a.repo.meta.createdAt, b.repo.meta.createdAt) ||
    compare(b.repo.meta.stars, a.repo.meta.stars) ||
    compare(a.skill.repo, b.skill.repo) ||
    compare(a.skill.path.length, b.skill.path.length) ||
    compare(a.skill.path, b.skill.path)
  );
}

/**
 * Key to canonical ID. A key that means two different skills is left out; keys made from a skill's own name
 * (tier 0) win over keys made from its folder name (tier 1).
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

export function buildCatalog(
  crawl: Pick<CrawlResult, 'repos' | 'pluginRefs'>,
  generatedAt: string,
): { catalog: Catalog; details: CatalogDetails; stats: BuildStats } {
  const byFp = new Map<string, Copy[]>();
  for (const repo of crawl.repos) {
    for (const skill of repo.skills) {
      const copies = byFp.get(skill.fp);
      if (copies) copies.push({ skill, repo });
      else byFp.set(skill.fp, [{ skill, repo }]);
    }
  }

  const canonicalId = new Map<string, string>(); // any copy's ID to the canonical ID
  const chosen: Copy[] = [];
  let aliases = 0;
  let aggregatorOnly = 0;
  for (const copies of byFp.values()) {
    const [best] = copies.filter((c) => c.repo.role !== 'aggregator').sort(compareCopies);
    if (!best) {
      aggregatorOnly++;
      continue;
    }
    chosen.push(best);
    aliases += copies.length - 1;
    for (const { skill } of copies) canonicalId.set(skill.id, best.skill.id);
  }

  const lockPairs: { key: string; id: string; tier: number }[] = [];
  for (const repo of crawl.repos) {
    const names = [repo.meta.repo, ...(repo.formerName ? [repo.formerName] : [])];
    for (const skill of repo.skills) {
      const id = canonicalId.get(skill.id);
      if (!id) continue;
      for (const name of names) {
        for (const [tier, skillName] of [skill.name, skill.folder].entries()) {
          if (!skillName.includes('|')) lockPairs.push({ key: lockKey(name, skillName), id, tier });
        }
      }
    }
  }
  const pluginPairs = crawl.pluginRefs.flatMap((ref) => {
    const id = canonicalId.get(ref.skillId);
    if (!id || ref.plugin.includes('|') || ref.skill.includes('|')) return [];
    return [{ key: pluginKey(ref.marketplace, ref.plugin, ref.skill), id, tier: ref.byFolder ? 1 : 0 }];
  });
  const locks = keyMap(lockPairs);
  const plugins = keyMap(pluginPairs);

  const pluginOf = new Map<string, string[]>();
  for (const [key, id] of Object.entries(plugins.map)) pluginOf.set(id, [...(pluginOf.get(id) ?? []), key]);

  chosen.sort((a, b) => compare(a.skill.id, b.skill.id));
  const entries: CatalogEntry[] = [];
  const details: CatalogDetails = { schema: 1, generatedAt, entries: {} };
  for (const { skill, repo } of chosen) {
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
    stats: {
      entries: entries.length,
      aliases,
      aggregatorOnly,
      ambiguousKeys: locks.ambiguous + plugins.ambiguous,
      locks: Object.keys(locks.map).length,
      plugins: Object.keys(plugins.map).length,
    },
  };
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
