// Spec 5.5: match local skills to catalog entries. Everything that does not match stays private.
import { type Catalog, isValidSkillId, lockKey, type MatchMethod, pluginKey } from '@keeprate/protocol';
import type { Analysis, Skill } from './types';

export interface MatchedSkill {
  skillRef: Skill;
  id: string;
  method: MatchMethod;
}

export interface MatchResult {
  matched: MatchedSkill[];
  /** Enabled skills without a catalog entry. Their names and fingerprints are never sent. */
  unmatchedCount: number;
}

/** A valid ID stored under `key` itself (never an inherited property such as "constructor"). */
function lookup(map: Record<string, unknown> | undefined, key: string): string | undefined {
  if (!map || !Object.hasOwn(map, key)) return undefined;
  const id = map[key];
  return isValidSkillId(id) ? id : undefined;
}

/**
 * Strategies in order, first hit wins: plugin, lock, fingerprint. When several catalog entries share a
 * fingerprint the first one is used: the crawler lists the canonical entry first (spec 8.1).
 */
export function matchCatalog(analysis: Analysis, catalog: Catalog): MatchResult {
  const byFingerprint = new Map<string, string>();
  for (const entry of catalog.entries ?? []) {
    if (!byFingerprint.has(entry.fp) && isValidSkillId(entry.id)) byFingerprint.set(entry.fp, entry.id);
  }

  const byPlugin = (skill: Skill): string | undefined => {
    const plugin = skill.plugin;
    if (!plugin?.repo) return undefined;
    for (const name of [skill.name, skill.internal.folder]) {
      const id = lookup(catalog.plugins, pluginKey(plugin.repo, plugin.name, name));
      if (id) return id;
    }
    return undefined;
  };
  const byLock = (skill: Skill): string | undefined => {
    const lock = skill.lock;
    if (!lock) return undefined;
    for (const name of [lock.name, skill.name, skill.internal.folder]) {
      const id = lookup(catalog.locks, lockKey(lock.repo, name));
      if (id) return id;
    }
    return undefined;
  };

  const matched: MatchedSkill[] = [];
  let unmatchedCount = 0;
  for (const skill of analysis.skills) {
    if (skill.disabled) continue;
    const strategies: [MatchMethod, () => string | undefined][] = [
      ['plugin', () => byPlugin(skill)],
      ['lock', () => byLock(skill)],
      ['fp', () => byFingerprint.get(skill.fingerprint)],
    ];
    let hit: MatchedSkill | undefined;
    for (const [method, find] of strategies) {
      const id = find();
      if (id) {
        hit = { skillRef: skill, id, method };
        break;
      }
    }
    if (hit) matched.push(hit);
    else unmatchedCount++;
  }
  return { matched, unmatchedCount };
}
