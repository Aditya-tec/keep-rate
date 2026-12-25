// Shapes of the aggregation step (spec 8.3): query results in, jobs/out/aggregate.json out.
import type { SiteDistribution, SkillStatus } from '@keeprate/protocol';

export type ModerationTarget = 'skill' | 'sig' | 'net';
export type ModerationAction = 'flag' | 'exclude' | 'clear';

export interface ModerationRow {
  id: number;
  created_at: string;
  target_type: ModerationTarget;
  target: string;
  action: ModerationAction;
  reason: string;
}

/**
 * One skill over the deduplicated installs. The first four counts are the ones that may be published: installs
 * held back during a burst are left out and one network bucket counts for at most `netCap` installs (ADR-022).
 */
export interface SkillRow {
  skill_id: string;
  n: number;
  kept: number;
  nets: number;
  /** Keepers with use-count bucket >= 3. */
  heavy: number;
  /** All eligible installs, before the burst hold-back and the per-network cap. */
  n_raw: number;
  /** Network buckets among those. */
  nets_raw: number;
  /** Of those, the ones first seen in the last 7 days. */
  n_new7: number;
  /** Largest number of the n_raw installs that share one network bucket, and that bucket. */
  max_net: number;
  top_net: number;
  /** The latest "YYYY-MM-DD" among the installs of that bucket (it names the bucket's quarter). */
  top_day: string;
  /** 1 while the new installs are held back. */
  burst: number;
}

/** A group of installs with an identical large skill set. Read for review only, never excluded by itself. */
export interface ClusterRow {
  skills_sig: string;
  installs: number;
  /** Skills in the set. */
  size: number;
  /** Network buckets the installs come from. */
  nets: number;
  /** Installs in the two largest of those buckets. */
  top2_net: number;
  /** Installs first seen on the busiest single UTC day. */
  max_day: number;
  /** JSON array of the set's skill IDs. */
  ids: string;
}

/** Deduplicated installs grouped by their totals. */
export interface InstallRow {
  n_installed: number;
  n_eligible: number;
  n_used: number;
  installs: number;
}

export interface BadgeRow {
  slug: string;
  skill_id: string;
  first_day: string;
}

/** The latest weekly snapshot of a skill: the last good value of a published one. */
export interface PreviousRow {
  skill_id: string;
  n: number;
  kept: number;
  iso_week: string;
}

/** One published week of a skill (aggregates_weekly), for the trend sparkline. */
export interface HistoryRow {
  skill_id: string;
  iso_week: string;
  n: number;
  kept: number;
}

export interface AggregateRows {
  /** Weekly snapshots of the last TREND_WEEKS weeks. */
  history?: HistoryRow[];
  skills: SkillRow[];
  clusters: ClusterRow[];
  installs: InstallRow[];
  /** counters.contributor_no */
  contributors: number;
  badgesEver: BadgeRow[];
  previous: PreviousRow[];
}

/** What the queries must leave out: moderator decisions only. */
export interface Exclusions {
  sigs: string[];
  /** "YYYY-Qn:bucket": a bucket value only means something in the quarter it was computed in. */
  nets: string[];
}

/** `concentration` and `burst` are notes for moderators; only `moderation` changes a skill's status. */
export type AnomalyFlag = 'concentration' | 'burst' | 'moderation';

export interface SkillCandidate {
  id: string;
  reasons: ('concentration' | 'burst')[];
  /** Eligible installs before the hold-back and the cap, and the number that counts. */
  installs: number;
  counted: number;
  nets: number;
  newInstalls: number;
  /** Installs of the largest network bucket, and that bucket as an `admin:moderate net` target. */
  topNetInstalls: number;
  topNet: string;
}

export interface ClusterCandidate {
  /** First 8 hex digits of skills_sig. */
  sig: string;
  installs: number;
  size: number;
  nets: number;
  topTwoNetInstalls: number;
  sameDayInstalls: number;
  reasons: ('net' | 'day')[];
}

/** jobs/out/review-candidates.json: for the owner. Holds no install hashes. */
export interface ReviewCandidates {
  skills: SkillCandidate[];
  clusters: ClusterCandidate[];
}

/** Keep fields are present only when status is "published"; n only when published or unlocking. */
export interface SkillAggregate {
  id: string;
  status: SkillStatus;
  n?: number;
  kept?: number;
  keep?: number;
  wilsonLower?: number;
  wilsonUpper?: number;
  heavy?: number;
  netsOk?: boolean;
  /** Unlocking only: network buckets among the counted installs. */
  nets?: number;
  /** Published only, oldest first, this week last; only with TREND_MIN_WEEKS or more weeks. */
  trend?: Array<{ week: string; keep: number; n: number }>;
  /** Ranks and gap: only for published skills with n >= 50 on 20+ networks. */
  keepRank?: number;
  starsRank?: number;
  gap?: number;
  /** Internal: never copied into site data. */
  flags?: AnomalyFlag[];
}

export interface AggregateOutput {
  schema: 1;
  generatedAt: string;
  /** e.g. "2026-W52" */
  isoWeek: string;
  contributors: number;
  /** Installs that pass the aggregation filters, after deduplication and exclusions. */
  activeContributors: number;
  distribution: SiteDistribution;
  /** Catalog skills that have data or a manual moderation entry, sorted by id. */
  skills: SkillAggregate[];
  /** Every badge to generate: badges_ever plus the new ones, without excluded skills. */
  badges: { slug: string; skillId: string; firstDay: string }[];
  /** Slugs to insert into badges_ever. */
  newBadges: { slug: string; skillId: string }[];
  reviewCandidates: ReviewCandidates;
  /** For jobs/out/ops-warnings.json. Counts only: no names, no hashes. */
  warnings: string[];
}
