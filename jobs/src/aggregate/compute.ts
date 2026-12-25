// Spec 8.3, the part done in Node, as revised by ADR-022. Pure: no I/O, no clock (the caller passes `now`).
//
// The rule behind the anti-manipulation code: input nobody has reviewed may hold installs back, but never
// removes a published number and never changes a skill's status. Only a moderator does that.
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
  ClusterCandidate,
  ClusterRow,
  Exclusions,
  HistoryRow,
  InstallRow,
  ModerationRow,
  ModerationTarget,
  SkillAggregate,
  SkillCandidate,
  SkillRow,
} from './types';

/** Identical-setup review candidates: at least this many installs ... */
export const CLUSTER_MIN_INSTALLS = 20;
/** ... sharing a set of at least this many skills, and also concentrated on two networks or one day. */
export const CLUSTER_MIN_SKILLS = 8;
/** New installs are held back when there are at least this many and they are over 60% of a skill's. */
export const BURST_MIN_NEW = 20;
/**
 * One network bucket counts for at most max(NET_CAP_MIN, ceil(m / NET_CAP_DIVISOR)) installs of a skill, where
 * m adds up every bucket's installs, each only up to NET_CAP_MIN: a flood from one network cannot raise it.
 */
export const NET_CAP_MIN = 2;
export const NET_CAP_DIVISOR = 20;
/** A published skill is ranked only from this many counted installs on this many networks. */
export const RANK_MIN_N = 50;
export const RANK_MIN_NETS = 20;
/** A new badge file needs BADGE_MIN_N installs on at least this many networks ... */
export const BADGE_MIN_NETS = 3;
/** ... and at most this many are added per run. */
export const MAX_NEW_BADGES = 200;
/** A weekly snapshot older than this is no longer a "last good value" (same age as a stale install). */
export const PREVIOUS_MAX_AGE_DAYS = 45;
/** Histogram bins below this count are merged into a neighbour. */
export const MIN_BIN_COUNT = 5;
/** A trend goes back this many ISO weeks, the current one included ... */
export const TREND_WEEKS = 12;
/** ... and is only shown with this many published weeks. */
export const TREND_MIN_WEEKS = 3;

/** badges_ever slugs become file paths, so only this shape is accepted. */
const SLUG = /^[a-z0-9][a-z0-9-]*\/[a-z0-9._-]+\/[a-z0-9._-]+-[0-9a-f]{6}$/;
/** "YYYY-Qn:bucket". A bare bucket number (the old form) is read as the current quarter only. */
const NET_TARGET = /^(?:(\d{4}-Q[1-4]):)?(\d{1,5})$/;

export function isSafeSlug(slug: string): boolean {
  return SLUG.test(slug) && slug.split('/').every((s) => s !== '.' && s !== '..');
}

/** "YYYY-Qn" of a "YYYY-MM-DD" day, as the API labels the key behind a network bucket. */
export function quarterOf(day: string): string {
  return `${day.slice(0, 4)}-Q${Math.ceil(Number(day.slice(5, 7)) / 3)}`;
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

/** Installs to leave out: the setups and network buckets a moderator has flagged or excluded. */
export function planExclusions(moderation: readonly ModerationRow[], today: string): Exclusions {
  const latest = resolveModeration(moderation);
  const nets = blocked(latest, 'net').flatMap((target) => {
    const match = NET_TARGET.exec(target);
    const bucket = Number(match?.[2]);
    return match && bucket <= 0xffff ? [`${match[1] ?? quarterOf(today)}:${bucket}`] : [];
  });
  return { sigs: blocked(latest, 'sig'), nets: [...new Set(nets)].sort() };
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
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The sparkline of a published skill: its stored published weeks before this one, then this week's numbers.
 * Undefined with fewer than TREND_MIN_WEEKS of them.
 */
export function trendFor(
  history: readonly HistoryRow[],
  current: { week: string; n: number; kept: number },
): SkillAggregate['trend'] {
  const weeks = history
    .filter((w) => w.iso_week < current.week && w.n >= PUBLISH_MIN_N && w.kept >= 0 && w.kept <= w.n)
    .map((w) => ({ week: w.iso_week, n: w.n, kept: w.kept }))
    .sort((a, b) => compare(a.week, b.week));
  const trend = [...weeks, current]
    .slice(-TREND_WEEKS)
    .map(({ week, n, kept }) => ({ week, keep: round(kept / n), n }));
  return trend.length >= TREND_MIN_WEEKS ? trend : undefined;
}

/** Why a moderator should look at a skill. Neither reason changes what is shown. */
function reviewReasons(row: SkillRow): SkillCandidate['reasons'] {
  const reasons: SkillCandidate['reasons'] = [];
  // Concentration only means something once there are enough installs to publish a number.
  if (row.n_raw >= PUBLISH_MIN_N && row.max_net * 10 > row.n_raw * 3) reasons.push('concentration');
  if (row.burst) reasons.push('burst');
  return reasons;
}

/** The ID sets one plugin or one repository accounts for: many honest users have exactly these. */
function bundleSets(catalog: Catalog): Set<string> {
  const groups = new Map<string, Set<string>>();
  const add = (group: string, id: string) => {
    const ids = groups.get(group);
    if (ids) ids.add(id);
    else groups.set(group, new Set([id]));
  };
  for (const entry of catalog.entries) add(`repo ${entry.r}`, entry.id);
  // Plugin keys are "marketplace|plugin|skill".
  for (const [key, id] of Object.entries(catalog.plugins))
    add(`plugin ${key.slice(0, key.lastIndexOf('|'))}`, id);
  return new Set([...groups.values()].map((ids) => [...ids].sort().join('\n')));
}

/**
 * Identical large setups worth a look: many installs of one set that is not simply a plugin or a repository,
 * and that sit on at most two networks or all appeared on one day.
 */
function clusterCandidates(
  clusters: readonly ClusterRow[],
  catalog: Catalog,
  latest: Map<string, ModerationRow>,
): ClusterCandidate[] {
  if (clusters.length === 0) return [];
  const bundles = bundleSets(catalog);
  return clusters.flatMap((cluster) => {
    if (cluster.installs < CLUSTER_MIN_INSTALLS || cluster.size < CLUSTER_MIN_SKILLS) return [];
    // A moderator has already decided about this one.
    if (latest.has(`sig:${cluster.skills_sig}`)) return [];
    const reasons: ClusterCandidate['reasons'] = [];
    if (cluster.top2_net * 2 >= cluster.installs) reasons.push('net');
    if (cluster.max_day * 5 >= cluster.installs * 3) reasons.push('day');
    if (reasons.length === 0) return [];
    const ids = JSON.parse(cluster.ids) as string[];
    if (bundles.has([...new Set(ids)].sort().join('\n'))) return [];
    return [
      {
        sig: cluster.skills_sig.slice(0, 8),
        installs: cluster.installs,
        size: cluster.size,
        nets: cluster.nets,
        topTwoNetInstalls: cluster.top2_net,
        sameDayInstalls: cluster.max_day,
        reasons,
      },
    ];
  });
}

interface Ranked {
  skill: SkillAggregate;
  stars: number;
  lower: number;
}

function rank(ranked: Ranked[]): void {
  const byKeep = [...ranked].sort(
    (a, b) =>
      b.lower - a.lower || (b.skill.n as number) - (a.skill.n as number) || compare(a.skill.id, b.skill.id),
  );
  byKeep.forEach((entry, i) => {
    entry.skill.keepRank = i + 1;
  });
  // Equal stars share a rank (all skills of one repository have the same count).
  const byStars = [...ranked].sort((a, b) => b.stars - a.stars);
  let current = 0;
  byStars.forEach((entry, i) => {
    if (i === 0 || entry.stars !== (byStars[i - 1] as Ranked).stars) current = i + 1;
    entry.skill.starsRank = current;
    entry.skill.gap = current - (entry.skill.keepRank as number);
  });
}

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
  const previous = new Map(rows.previous.map((r) => [r.skill_id, r]));
  const history = new Map<string, HistoryRow[]>();
  for (const week of rows.history ?? []) {
    const weeks = history.get(week.skill_id);
    if (weeks) weeks.push(week);
    else history.set(week.skill_id, [week]);
  }
  const ids = new Set(data.keys());
  const excluded = new Set<string>();
  for (const row of latest.values()) {
    if (row.target_type !== 'skill' || row.action === 'clear') continue;
    if (row.action === 'exclude') excluded.add(row.target);
    if (stars.has(row.target)) ids.add(row.target);
  }

  const skills: SkillAggregate[] = [];
  const ranked: Ranked[] = [];
  const candidates: SkillCandidate[] = [];
  const badges = new Map<string, { skillId: string; firstDay: string }>();
  for (const badge of rows.badgesEver) {
    if (isSafeSlug(badge.slug))
      badges.set(badge.slug, { skillId: badge.skill_id, firstDay: badge.first_day });
  }
  const wanted: { slug: string; skillId: string; n: number; nets: number }[] = [];

  for (const id of [...ids].sort()) {
    const action = latest.get(`skill:${id}`)?.action;
    if (action === 'exclude') continue;
    const row = data.get(id);

    // Holding new installs back must not take away, or shrink, a number that is already public: while the
    // burst lasts, the last published one stays.
    const prior = previous.get(id);
    const carried =
      row !== undefined &&
      row.burst === 1 &&
      prior !== undefined &&
      prior.n >= PUBLISH_MIN_N &&
      row.n < prior.n &&
      row.n_raw >= PUBLISH_MIN_N &&
      row.nets_raw >= PUBLISH_MIN_NETS;
    const n = carried ? prior.n : (row?.n ?? 0);
    const nets = row?.nets ?? 0;

    const reasons = row ? reviewReasons(row) : [];
    if (row && reasons.length > 0 && action !== 'flag') {
      candidates.push({
        id,
        reasons,
        installs: row.n_raw,
        counted: row.n,
        nets: row.nets_raw,
        newInstalls: row.n_new7,
        topNetInstalls: row.max_net,
        topNet: `${quarterOf(row.top_day)}:${row.top_net}`,
      });
    }

    if (n >= BADGE_MIN_N && nets >= BADGE_MIN_NETS && action !== 'flag') {
      const slug = slugForIdSync(id);
      if (!badges.has(slug)) wanted.push({ slug, skillId: id, n, nets });
    }

    let skill: SkillAggregate;
    if (action === 'flag') {
      skill = { id, status: 'under_review', flags: ['moderation', ...reasons] };
    } else {
      if (carried || (n >= PUBLISH_MIN_N && nets >= PUBLISH_MIN_NETS)) {
        const kept = Math.min(Math.max(carried ? prior.kept : (row?.kept ?? 0), 0), n);
        const interval = wilson(kept, n);
        const keepers = row?.kept ?? 0;
        skill = {
          id,
          status: 'published',
          n,
          kept,
          keep: round(interval.p),
          wilsonLower: round(interval.lower),
          wilsonUpper: round(interval.upper),
          heavy: keepers > 0 ? round(Math.min(row?.heavy ?? 0, keepers) / keepers) : 0,
          netsOk: true,
        };
        const trend = trendFor(history.get(id) ?? [], { week: isoWeek(now), n, kept });
        if (trend) skill.trend = trend;
        if (n >= RANK_MIN_N && nets >= RANK_MIN_NETS)
          ranked.push({ skill, stars: stars.get(id) as number, lower: interval.lower });
      } else if (n >= PROGRESS_MIN_N && n < PUBLISH_MIN_N) {
        skill = { id, status: 'unlocking', n, nets };
      } else {
        skill = { id, status: 'collecting' };
      }
      if (reasons.length > 0) skill.flags = reasons;
    }
    skills.push(skill);
  }
  rank(ranked);

  // The widest-used skills get their badges first; the rest wait for a later run.
  wanted.sort((a, b) => b.nets - a.nets || b.n - a.n || compare(a.skillId, b.skillId));
  const newBadges = wanted.slice(0, MAX_NEW_BADGES).map(({ slug, skillId }) => ({ slug, skillId }));
  for (const { slug, skillId } of newBadges)
    badges.set(slug, { skillId, firstDay: generatedAt.slice(0, 10) });
  const warnings: string[] = [];
  if (wanted.length > newBadges.length) {
    warnings.push(
      `badges: ${wanted.length - newBadges.length} new badges deferred (at most ${MAX_NEW_BADGES} a run)`,
    );
  }

  return {
    schema: 1,
    generatedAt,
    isoWeek: isoWeek(now),
    contributors: rows.contributors,
    activeContributors: rows.installs.reduce((sum, row) => sum + row.installs, 0),
    distribution: distributionFrom(rows.installs, generatedAt),
    skills,
    // Badges of excluded skills are not generated; badges_ever keeps them, so "clear" brings them back.
    badges: [...badges]
      .filter(([, badge]) => !excluded.has(badge.skillId))
      .sort(([a], [b]) => compare(a, b))
      .map(([slug, badge]) => ({ slug, ...badge })),
    newBadges,
    reviewCandidates: {
      skills: candidates,
      clusters: clusterCandidates(rows.clusters, catalog, latest),
    },
    warnings,
  };
}
