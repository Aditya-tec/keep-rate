// Spec 8.3, the part done in Node. Pure: no I/O, no clock (the caller passes `now`).
import {
  BADGE_MIN_N,
  type Catalog,
  DISTRIBUTION_MIN_TOTAL,
  type HistogramBin,
  PROGRESS_MIN_N,
  PUBLISH_MIN_N,
  PUBLISH_MIN_NETS,
  type SiteDistribution,
  slugForIdSync,
  wilson,
} from '@keeprate/protocol';
import type {
  AggregateOutput,
  AggregateRows,
  AnomalyFlag,
  ClusterRow,
  Exclusions,
  InstallRow,
  ModerationRow,
  ModerationTarget,
  SkillAggregate,
  SkillRow,
} from './types';

/** Identical-setup clusters: at least this many installs ... */
export const CLUSTER_MIN_INSTALLS = 20;
/** ... sharing a set of at least this many skills. */
export const CLUSTER_MIN_SKILLS = 8;
export const BURST_MIN_NEW = 20;
/** Histogram bins below this count are merged into a neighbour. */
export const MIN_BIN_COUNT = 5;

/** badges_ever slugs become file paths, so only this shape is accepted. */
const SLUG = /^[a-z0-9][a-z0-9-]*\/[a-z0-9._-]+\/[a-z0-9._-]+-[0-9a-f]{6}$/;

export function isSafeSlug(slug: string): boolean {
  return SLUG.test(slug) && slug.split('/').every((s) => s !== '.' && s !== '..');
}

/** The latest moderation row per target decides. */
export function resolveModeration(rows: readonly ModerationRow[]): Map<string, ModerationRow> {
  const latest = new Map<string, ModerationRow>();
  for (const row of [...rows].sort((a, b) => a.id - b.id)) {
    latest.set(`${row.target_type}:${row.target}`, row);
  }
  return latest;
}

function blocked(rows: Map<string, ModerationRow>, type: ModerationTarget): string[] {
  return [...rows.values()]
    .filter((row) => row.target_type === type && row.action !== 'clear')
    .map((row) => row.target)
    .sort();
}

/**
 * Installs to leave out: moderated setups and network buckets, plus identical large clusters that no
 * moderator has seen yet. A cluster whose latest entry is "clear" counts again and is not logged twice.
 */
export function planExclusions(
  clusters: readonly ClusterRow[],
  moderation: readonly ModerationRow[],
): Exclusions {
  const latest = resolveModeration(moderation);
  const sigs = new Set(blocked(latest, 'sig'));
  const newClusters: ClusterRow[] = [];
  for (const cluster of clusters) {
    if (cluster.installs < CLUSTER_MIN_INSTALLS || cluster.size < CLUSTER_MIN_SKILLS) continue;
    if (latest.has(`sig:${cluster.skills_sig}`)) continue;
    sigs.add(cluster.skills_sig);
    newClusters.push(cluster);
  }
  const nets = blocked(latest, 'net')
    .filter((target) => /^\d{1,5}$/.test(target))
    .map(Number)
    .filter((net) => net <= 0xffff);
  return { sigs: [...sigs].sort(), nets, newClusters };
}

/** Merges the smallest bin under `min` into its smaller neighbour until none is left. */
export function mergeBins(bins: readonly HistogramBin[], min = MIN_BIN_COUNT): HistogramBin[] {
  const out = bins.map((bin) => ({ ...bin }));
  while (out.length > 1) {
    let smallest = -1;
    for (let i = 0; i < out.length; i++) {
      const count = (out[i] as HistogramBin).count;
      if (count < min && (smallest < 0 || count < (out[smallest] as HistogramBin).count)) smallest = i;
    }
    if (smallest < 0) break;
    const left = out[smallest - 1];
    const right = out[smallest + 1];
    const at = left && (!right || left.count <= right.count) ? smallest - 1 : smallest;
    const a = out[at] as HistogramBin;
    const b = out[at + 1] as HistogramBin;
    out.splice(at, 2, { lo: a.lo, hi: b.hi, count: a.count + b.count });
  }
  // A lone bin under the minimum would reveal a tiny group.
  return out.length === 1 && (out[0] as HistogramBin).count < min ? [] : out;
}

const INSTALLED_EDGES: ReadonlyArray<readonly [number, number | null]> = [
  [0, 1],
  [2, 3],
  [4, 5],
  [6, 9],
  [10, 14],
  [15, 19],
  [20, 29],
  [30, 49],
  [50, null],
];

export function distributionFrom(installs: readonly InstallRow[], generatedAt: string): SiteDistribution {
  const total = installs.reduce((sum, row) => sum + row.installs, 0);
  if (total < DISTRIBUTION_MIN_TOTAL) return { schema: 1, ready: false, generatedAt };

  const installed: HistogramBin[] = INSTALLED_EDGES.map(([lo, hi]) => ({ lo, hi, count: 0 }));
  const keepRatio: HistogramBin[] = Array.from({ length: 10 }, (_, d) => ({
    lo: d * 10,
    hi: d === 9 ? 100 : d * 10 + 9,
    count: 0,
  }));
  for (const row of installs) {
    const bin = installed.find((b) => b.hi === null || row.n_installed <= b.hi) as HistogramBin;
    bin.count += row.installs;
    if (row.n_eligible >= 3) {
      const used = Math.min(Math.max(row.n_used, 0), row.n_eligible);
      const decile = Math.min(9, Math.floor((used * 10) / row.n_eligible));
      (keepRatio[decile] as HistogramBin).count += row.installs;
    }
  }
  return {
    schema: 1,
    ready: true,
    generatedAt,
    total,
    installed: mergeBins(installed),
    keepRatio: mergeBins(keepRatio),
  };
}

/** ISO 8601 week of a UTC date, e.g. "2026-W52". */
export function isoWeek(date: Date): string {
  const thursday = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  thursday.setUTCDate(thursday.getUTCDate() + 4 - (thursday.getUTCDay() || 7));
  const year = thursday.getUTCFullYear();
  const week = Math.ceil(((thursday.getTime() - Date.UTC(year, 0, 1)) / 86_400_000 + 1) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

const round = (x: number): number => Math.round(x * 10_000) / 10_000;

function anomalies(row: SkillRow | undefined): AnomalyFlag[] {
  if (!row || row.n <= 0) return [];
  const flags: AnomalyFlag[] = [];
  // Concentration only means something once there are enough installs to publish a number.
  if (row.n >= PUBLISH_MIN_N && row.max_net * 10 > row.n * 3) flags.push('concentration');
  if (row.n_new7 >= BURST_MIN_NEW && row.n_new7 * 5 > row.n * 3) flags.push('burst');
  return flags;
}

interface Published {
  skill: SkillAggregate;
  stars: number;
  lower: number;
}

function rank(published: Published[]): void {
  const byKeep = [...published].sort(
    (a, b) =>
      b.lower - a.lower || (b.skill.n as number) - (a.skill.n as number) || compare(a.skill.id, b.skill.id),
  );
  byKeep.forEach((entry, i) => {
    entry.skill.keepRank = i + 1;
  });
  // Equal stars share a rank (all skills of one repository have the same count).
  const byStars = [...published].sort((a, b) => b.stars - a.stars);
  let current = 0;
  byStars.forEach((entry, i) => {
    if (i === 0 || entry.stars !== (byStars[i - 1] as Published).stars) current = i + 1;
    entry.skill.starsRank = current;
    entry.skill.gap = current - (entry.skill.keepRank as number);
  });
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function computeAggregate(
  rows: AggregateRows,
  catalog: Catalog,
  moderation: readonly ModerationRow[],
  now: Date,
): AggregateOutput {
  const generatedAt = now.toISOString();
  const latest = resolveModeration(moderation);
  const stars = new Map(catalog.entries.map((entry) => [entry.id, entry.st]));
  // Only exact catalog ids count (the API's bloom filter has false positives).
  const data = new Map(rows.skills.filter((r) => stars.has(r.skill_id)).map((r) => [r.skill_id, r]));
  const ids = new Set(data.keys());
  for (const row of latest.values()) {
    if (row.target_type === 'skill' && row.action !== 'clear' && stars.has(row.target)) ids.add(row.target);
  }

  const skills: SkillAggregate[] = [];
  const published: Published[] = [];
  const badges = new Map<string, string>();
  for (const badge of rows.badgesEver) {
    if (isSafeSlug(badge.slug)) badges.set(badge.slug, badge.skill_id);
  }
  const newBadges: { slug: string; skillId: string }[] = [];

  for (const id of [...ids].sort()) {
    const action = latest.get(`skill:${id}`)?.action;
    if (action === 'exclude') continue;
    const row = data.get(id);
    const n = row?.n ?? 0;

    if (n >= BADGE_MIN_N) {
      const slug = slugForIdSync(id);
      if (!badges.has(slug)) {
        badges.set(slug, id);
        newBadges.push({ slug, skillId: id });
      }
    }

    const flags = anomalies(row);
    if (action === 'flag') flags.unshift('moderation');

    if (flags.length > 0) {
      skills.push({ id, status: 'under_review', flags });
    } else if (row && n >= PUBLISH_MIN_N && row.nets >= PUBLISH_MIN_NETS) {
      const kept = Math.min(Math.max(row.kept, 0), n);
      const interval = wilson(kept, n);
      const skill: SkillAggregate = {
        id,
        status: 'published',
        n,
        kept,
        keep: round(interval.p),
        wilsonLower: round(interval.lower),
        wilsonUpper: round(interval.upper),
        heavy: kept > 0 ? round(Math.min(row.heavy, kept) / kept) : 0,
        netsOk: true,
      };
      skills.push(skill);
      published.push({ skill, stars: stars.get(id) as number, lower: interval.lower });
    } else if (n >= PROGRESS_MIN_N && n < PUBLISH_MIN_N) {
      skills.push({ id, status: 'unlocking', n });
    } else {
      skills.push({ id, status: 'collecting' });
    }
  }
  rank(published);

  return {
    schema: 1,
    generatedAt,
    isoWeek: isoWeek(now),
    contributors: rows.contributors,
    activeContributors: rows.installs.reduce((sum, row) => sum + row.installs, 0),
    distribution: distributionFrom(rows.installs, generatedAt),
    skills,
    badges: [...badges].sort(([a], [b]) => compare(a, b)).map(([slug, skillId]) => ({ slug, skillId })),
    newBadges,
    newClusterFlags: planExclusions(rows.clusters, moderation).newClusters,
  };
}
