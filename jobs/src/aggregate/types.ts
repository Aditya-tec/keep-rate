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

/** One skill over the deduplicated installs, plus the largest share of one network bucket. */
export interface SkillRow {
  skill_id: string;
  n: number;
  kept: number;
  nets: number;
  /** Eligible installs first seen in the last 7 days. */
  n_new7: number;
  /** Keepers with use-count bucket >= 3. */
  heavy: number;
  /** Largest number of those n installs that share one network bucket. */
  max_net: number;
}

/** A group of installs with an identical large skill set. */
export interface ClusterRow {
  skills_sig: string;
  installs: number;
  /** Skills in the set. */
  size: number;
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
}

export interface AggregateRows {
  skills: SkillRow[];
  clusters: ClusterRow[];
  installs: InstallRow[];
  /** counters.contributor_no */
  contributors: number;
  badgesEver: BadgeRow[];
}

/** What the queries must leave out, and which clusters still need a moderation entry. */
export interface Exclusions {
  sigs: string[];
  nets: number[];
  newClusters: ClusterRow[];
}

export type AnomalyFlag = 'concentration' | 'burst' | 'moderation';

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
  keepRank?: number;
  starsRank?: number;
  gap?: number;
  /** Why a skill is under review. Internal: never copied into site data. */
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
  /** Every slug that has a badge file: badges_ever plus the new ones. */
  badges: { slug: string; skillId: string }[];
  /** Slugs to insert into badges_ever. */
  newBadges: { slug: string; skillId: string }[];
  /** Clusters to log to moderation as "flag". */
  newClusterFlags: ClusterRow[];
}
