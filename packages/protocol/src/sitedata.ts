/**
 * Shapes of the generated public site data (spec §4.5, §8.3, §9.1).
 * Written by `jobs` (sitedata), read by `apps/web` and, for the shards, by the CLI/receipt page.
 * Types only: no runtime code, so this module adds nothing to coverage.
 */

/** `stats.json` — global counters. */
export interface SiteStats {
  schema: 1;
  /** ISO-8601 UTC. */
  generatedAt: string;
  /** Highest contributor number issued (from the counters table). */
  contributors: number;
  /** Contributors passing the aggregation filters (§8.3). */
  activeContributors: number;
  /** Catalog entries. */
  skillsTracked: number;
  /** Skills with published keep stats (n ≥ 25, nets ≥ 10, not flagged). */
  skillsPublished: number;
  /** Skills with 5 ≤ n < 25 ("unlocking"). */
  skillsUnlocking: number;
}

/** One histogram bin; `lo`/`hi` inclusive, `hi: null` = open-ended (e.g. "50+"). */
export interface HistogramBin {
  lo: number;
  hi: number | null;
  count: number;
}

/** `distribution.json` (§8.3 step 7). Bins with count < 5 are merged into a neighbour. */
export type SiteDistribution =
  | { schema: 1; ready: false; generatedAt: string }
  | {
      schema: 1;
      ready: true;
      generatedAt: string;
      /** Number of installs in the distribution. */
      total: number;
      /** Bins of n_installed: 0–1, 2–3, 4–5, 6–9, 10–14, 15–19, 20–29, 30–49, 50+ (after merging). */
      installed: HistogramBin[];
      /** Keep ratio deciles for installs with n_eligible ≥ 3; lo/hi are percentages 0..100. */
      keepRatio: HistogramBin[];
    };

export type SkillStatus = 'published' | 'unlocking' | 'collecting' | 'under_review';

/** Public per-skill stats. Keep fields are present ONLY when status === 'published'. */
export interface SkillPublicStats {
  id: string;
  slug: string;
  /** Sanitised display name (≤ 64 chars). */
  name: string;
  /** owner/repo */
  repo: string;
  /** Path of the skill dir inside the repo. */
  path: string;
  stars: number;
  license?: string;
  status: SkillStatus;
  /** Eligible installs counted (n). Present for published and unlocking; omitted below PROGRESS_MIN_N. */
  n?: number;
  /** Published only. */
  keep?: number;
  wilsonLower?: number;
  wilsonUpper?: number;
  /** Share of keepers with use-count bucket c ≥ 3 ("heavy use %"), published only. */
  heavy?: number;
  /** Published only: nets ≥ 10 satisfied (always true when published; kept for the badge). */
  netsOk?: boolean;
  keepRank?: number;
  starsRank?: number;
  /** starsRank − keepRank ("Stars vs kept"). */
  gap?: number;
}

/** `skills/<2-hex>.json` — shard keyed by catalog id. */
export type SkillsShard = Record<string, SkillPublicStats>;

/** `badges-index.json` */
export type BadgesIndex = Array<{ slug: string; name: string; repo: string }>;

/** shields.io endpoint schema (`/shields/<slug>.json`). */
export interface ShieldsEndpoint {
  schemaVersion: 1;
  label: 'keep rate';
  message: string;
  color: string;
}

/** `apps/web/src/generated/leaderboard.json` — build input for the static leaderboard pages. */
export interface LeaderboardData {
  schema: 1;
  generatedAt: string;
  /** Published, sorted by Wilson lower bound desc, ties by n desc. */
  mostKept: SkillPublicStats[];
  /** Published, sorted by stars desc. */
  mostStarred: SkillPublicStats[];
  /** Published, sorted by gap desc (biggest "kept more than starred" first). */
  gap: SkillPublicStats[];
  /** 5 ≤ n < 25, sorted by n desc. Counts only. */
  unlocking: SkillPublicStats[];
}

/** `apps/web/src/generated/skill-pages.json` — build input for `/s/<slug>/` (≤ 2,000 pages). */
export interface SkillPageData extends SkillPublicStats {
  /** ≤ 300 chars, sanitised; rendered as TEXT only (never set:html). */
  description?: string;
  /** Weekly keep history for the sparkline (P1); published weeks only. */
  trend?: Array<{ week: string; keep: number; n: number }>;
}
