/** Spec 4.11. Keys in rule order; the first matching rule wins. */
export const ARCHETYPES = {
  fresh: 'The Fresh Start',
  ghost: 'The Ghost Town',
  minimalist: 'The Minimalist',
  power: 'The Power User',
  curator: 'The Curator',
  hoarder: 'The Skill Hoarder',
  collector: 'The Collector',
} as const;

export type ArchetypeKey = keyof typeof ARCHETYPES;
export const ARCHETYPE_KEYS = Object.keys(ARCHETYPES) as ArchetypeKey[];

export const BANDS = ['na', 'r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9'] as const;
export type Band = (typeof BANDS)[number];

export interface Archetype {
  key: ArchetypeKey;
  label: string;
  band: Band;
}

export interface ArchetypePair {
  key: ArchetypeKey;
  band: Band;
}

export function isArchetypeKey(value: unknown): value is ArchetypeKey {
  return typeof value === 'string' && Object.hasOwn(ARCHETYPES, value);
}

export function isBand(value: unknown): value is Band {
  return (BANDS as readonly unknown[]).includes(value);
}

function count(value: number): number {
  return value > 0 ? Math.floor(value) : 0;
}

/** keep = used / eligible. Comparisons use integer arithmetic so band edges are exact. */
export function archetypeFor(totals: { installed: number; eligible: number; used: number }): Archetype {
  const installed = count(totals.installed);
  const eligible = Math.min(count(totals.eligible), installed);
  const used = Math.min(count(totals.used), eligible);

  let key: ArchetypeKey;
  if (eligible < 3) key = 'fresh';
  else if (used === 0) key = 'ghost';
  else if (installed <= 5 && 5 * used >= 3 * eligible) key = 'minimalist';
  else if (installed >= 20 && 2 * used >= eligible) key = 'power';
  else if (5 * used >= 3 * eligible) key = 'curator';
  else if (installed >= 15 && 4 * used < eligible) key = 'hoarder';
  else key = 'collector';

  const band = key === 'fresh' ? 'na' : (`r${Math.min(9, Math.floor((used * 10) / eligible))}` as Band);
  return { key, label: ARCHETYPES[key], band };
}

let reachable: readonly ArchetypePair[] | undefined;

/**
 * Every (archetype, band) pair archetypeFor() can return: share pages and OG images are built for these.
 * Computed by enumeration; all rule thresholds (5, 15, 20 installed) and all bands occur below 60.
 */
export function reachablePairs(): readonly ArchetypePair[] {
  if (reachable) return reachable;
  const seen = new Set<string>();
  for (let installed = 0; installed <= 60; installed++) {
    for (let eligible = 0; eligible <= installed; eligible++) {
      for (let used = 0; used <= eligible; used++) {
        const { key, band } = archetypeFor({ installed, eligible, used });
        seen.add(`${key} ${band}`);
      }
    }
  }
  reachable = ARCHETYPE_KEYS.flatMap((key) =>
    BANDS.filter((band) => seen.has(`${key} ${band}`)).map((band) => ({ key, band })),
  );
  return reachable;
}

/** "20–29%" for r2, "90–100%" for r9, undefined for "na". */
export function bandRangeLabel(band: Band): string | undefined {
  if (band === 'na') return undefined;
  const digit = Number(band.slice(1));
  return `${digit * 10}–${digit === 9 ? 100 : digit * 10 + 9}%`;
}
