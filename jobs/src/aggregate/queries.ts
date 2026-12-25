// Spec 8.3 reference SQL, run through any SQLite-compatible query function (D1 HTTP API or node:sqlite).
//
// VERIFY (8.3): window functions, json_each, json_extract and json_array_length were run against local D1
// (workerd's SQLite, `wrangler d1 execute --local`). Confirm once against the remote database. ADR-022 also
// relies on json_group_array and on SQLite's "bare column next to MAX()" rule.
//
// snapshots.skills is a JSON array of [id, u, c, e, m] arrays.
//
// Differences from the reference SQL:
// - "today" is a parameter instead of 'now', so a run is reproducible;
// - the dedupe order has tie-breakers;
// - "heavy" counts keepers only (step 5), not every eligible install with c >= 3;
// - ADR-022: nothing is excluded automatically. New installs are held back during a burst, and one network
//   bucket counts for at most max(2, ceil(m / 20)) installs of a skill, with its keepers in proportion, where
//   m counts every network's installs only up to 2, so that a flood cannot raise its own cap.
import { MIN_ACTIVE_DAYS, MIN_OBSERVED_DAYS, PROBATION_DAYS } from '@keeprate/protocol';
import { type D1Param, d1Query } from '../lib/d1';
import {
  BURST_MIN_NEW,
  CLUSTER_MIN_INSTALLS,
  CLUSTER_MIN_SKILLS,
  isoWeek,
  NET_CAP_DIVISOR,
  NET_CAP_MIN,
  PREVIOUS_MAX_AGE_DAYS,
  planExclusions,
  TREND_WEEKS,
} from './compute';
import type {
  AggregateOutput,
  AggregateRows,
  BadgeRow,
  ClusterRow,
  HistoryRow,
  InstallRow,
  ModerationRow,
  PreviousRow,
  SkillRow,
} from './types';

export type QueryFn = <T>(sql: string, params?: readonly D1Param[]) => Promise<T[]>;

/** The production QueryFn. */
export const d1: QueryFn = <T>(sql: string, params: readonly D1Param[] = []) => d1Query<T>(sql, params);

const WINDOW = `s AS (
  SELECT install_hash, net_bucket, first_day, updated_day, updated_minute, skills_sig, skills,
         n_installed, n_eligible, n_used
  FROM snapshots
  WHERE updated_day >= date(?1, '-45 days')
    AND active_days >= ${MIN_ACTIVE_DAYS} AND observed_days >= ${MIN_OBSERVED_DAYS}
    AND first_day <= date(?1, '-${PROBATION_DAYS} days')
)`;

/** "YYYY-Qn:bucket" of a row: the quarter its bucket was computed in. */
const NET_KEY = `substr(updated_day, 1, 4) || '-Q' || ((CAST(substr(updated_day, 6, 2) AS INTEGER) + 2) / 3)
        || ':' || net_bucket`;

// ?2 = JSON array of excluded skills_sig values, ?3 = JSON array of excluded "YYYY-Qn:bucket" keys.
const DEDUPED = `${WINDOW},
d AS (
  SELECT * FROM (
    SELECT s.*, ROW_NUMBER() OVER (
      PARTITION BY skills_sig, net_bucket ORDER BY updated_day DESC, updated_minute DESC, install_hash
    ) AS rn
    FROM s
    WHERE skills_sig NOT IN (SELECT value FROM json_each(?2))
      AND (${NET_KEY}) NOT IN (SELECT value FROM json_each(?3))
  ) WHERE rn = 1
)`;

export const SKILLS_SQL = `WITH ${DEDUPED},
u AS (
  SELECT json_extract(j.value, '$[0]') AS skill_id, d.net_bucket AS net_bucket, d.updated_day AS updated_day,
         json_extract(j.value, '$[1]') = 1 AS used,
         json_extract(j.value, '$[1]') = 1 AND json_extract(j.value, '$[2]') >= 3 AS heavy,
         d.first_day >= date(?1, '-7 days') AS fresh
  FROM d, json_each(d.skills) AS j
  WHERE json_extract(j.value, '$[3]') = 1
),
b AS (
  SELECT skill_id, net_bucket, MAX(updated_day) AS last_day,
         COUNT(*) AS cnt, SUM(used) AS kept, SUM(heavy) AS heavy,
         SUM(fresh) AS new_cnt, SUM(fresh AND used) AS new_kept, SUM(fresh AND heavy) AS new_heavy
  FROM u
  GROUP BY skill_id, net_bucket
),
t AS (
  SELECT skill_id, SUM(cnt) AS n_raw, COUNT(*) AS nets_raw, SUM(new_cnt) AS n_new7,
         MAX(cnt) AS max_net, net_bucket AS top_net, last_day AS top_day,
         SUM(new_cnt) >= ${BURST_MIN_NEW} AND SUM(new_cnt) * 5 > SUM(cnt) * 3 AS burst
  FROM b
  GROUP BY skill_id
),
e AS (
  SELECT b.skill_id AS skill_id,
         b.cnt - t.burst * b.new_cnt AS cnt,
         b.kept - t.burst * b.new_kept AS kept,
         b.heavy - t.burst * b.new_heavy AS heavy
  FROM b JOIN t ON t.skill_id = b.skill_id
),
q AS (
  SELECT skill_id,
         MAX(${NET_CAP_MIN}, (SUM(MIN(cnt, ${NET_CAP_MIN})) + ${NET_CAP_DIVISOR - 1}) / ${NET_CAP_DIVISOR}) AS cap
  FROM e
  GROUP BY skill_id
),
a AS (
  SELECT e.skill_id AS skill_id, SUM(MIN(e.cnt, q.cap)) AS n,
         SUM((2 * e.kept * MIN(e.cnt, q.cap) + e.cnt) / (2 * e.cnt)) AS kept,
         SUM((2 * e.heavy * MIN(e.cnt, q.cap) + e.cnt) / (2 * e.cnt)) AS heavy,
         COUNT(*) AS nets
  FROM e JOIN q ON q.skill_id = e.skill_id
  WHERE e.cnt > 0
  GROUP BY e.skill_id
)
SELECT t.skill_id AS skill_id,
       COALESCE(a.n, 0) AS n, COALESCE(a.kept, 0) AS kept, COALESCE(a.nets, 0) AS nets,
       COALESCE(a.heavy, 0) AS heavy, t.n_raw AS n_raw, t.nets_raw AS nets_raw, t.n_new7 AS n_new7,
       t.max_net AS max_net, t.top_net AS top_net, t.top_day AS top_day, t.burst AS burst
FROM t LEFT JOIN a ON a.skill_id = t.skill_id
ORDER BY t.skill_id`;

export const INSTALLS_SQL = `WITH ${DEDUPED}
SELECT n_installed, n_eligible, n_used, COUNT(*) AS installs
FROM d
GROUP BY n_installed, n_eligible, n_used
ORDER BY n_installed, n_eligible, n_used`;

export const CLUSTERS_SQL = `WITH ${WINDOW},
g AS (
  SELECT skills_sig, COUNT(*) AS installs, MAX(json_array_length(skills)) AS size, MIN(skills) AS skills
  FROM s
  GROUP BY skills_sig
  HAVING COUNT(*) >= ${CLUSTER_MIN_INSTALLS} AND MAX(json_array_length(skills)) >= ${CLUSTER_MIN_SKILLS}
),
net AS (
  SELECT skills_sig, COUNT(*) AS c,
         ROW_NUMBER() OVER (PARTITION BY skills_sig ORDER BY COUNT(*) DESC, net_bucket) AS rn
  FROM s
  WHERE skills_sig IN (SELECT skills_sig FROM g)
  GROUP BY skills_sig, net_bucket
),
day AS (
  SELECT skills_sig, COUNT(*) AS c
  FROM s
  WHERE skills_sig IN (SELECT skills_sig FROM g)
  GROUP BY skills_sig, first_day
)
SELECT g.skills_sig AS skills_sig, g.installs AS installs, g.size AS size,
       (SELECT COUNT(*) FROM net WHERE net.skills_sig = g.skills_sig) AS nets,
       (SELECT SUM(c) FROM net WHERE net.skills_sig = g.skills_sig AND net.rn <= 2) AS top2_net,
       (SELECT MAX(c) FROM day WHERE day.skills_sig = g.skills_sig) AS max_day,
       (SELECT json_group_array(json_extract(j.value, '$[0]')) FROM json_each(g.skills) AS j) AS ids
FROM g
ORDER BY g.skills_sig`;

export const MODERATION_SQL =
  'SELECT id, created_at, target_type, target, action, reason FROM moderation ORDER BY id';
export const CONTRIBUTORS_SQL = "SELECT value FROM counters WHERE name = 'contributor_no'";
export const BADGES_SQL = 'SELECT slug, skill_id, first_day FROM badges_ever ORDER BY slug';
// With one MAX(), SQLite takes the other columns from the row that holds it.
export const PREVIOUS_SQL = `SELECT skill_id, n, kept, MAX(iso_week) AS iso_week
FROM aggregates_weekly
WHERE iso_week >= ?1
GROUP BY skill_id
ORDER BY skill_id`;

// Published weeks only: aggregates_weekly never holds anything else.
export const HISTORY_SQL = `SELECT skill_id, iso_week, n, kept
FROM aggregates_weekly
WHERE iso_week >= ?1
ORDER BY skill_id, iso_week`;

export function loadModeration(query: QueryFn): Promise<ModerationRow[]> {
  return query<ModerationRow>(MODERATION_SQL);
}

/** `today` is a UTC date, "YYYY-MM-DD". */
export async function loadAggregateRows(
  query: QueryFn,
  today: string,
  moderation: readonly ModerationRow[],
): Promise<AggregateRows> {
  const clusters = await query<ClusterRow>(CLUSTERS_SQL, [today]);
  const { sigs, nets } = planExclusions(moderation, today);
  const params = [today, JSON.stringify(sigs), JSON.stringify(nets)];
  const skills = await query<SkillRow>(SKILLS_SQL, params);
  const installs = await query<InstallRow>(INSTALLS_SQL, params);
  const counter = await query<{ value: number }>(CONTRIBUTORS_SQL);
  const badgesEver = await query<BadgeRow>(BADGES_SQL);
  const oldest = new Date(Date.parse(`${today}T00:00:00Z`) - PREVIOUS_MAX_AGE_DAYS * 86_400_000);
  const previous = await query<PreviousRow>(PREVIOUS_SQL, [isoWeek(oldest)]);
  const firstTrendDay = new Date(Date.parse(`${today}T00:00:00Z`) - (TREND_WEEKS - 1) * 7 * 86_400_000);
  const history = await query<HistoryRow>(HISTORY_SQL, [isoWeek(firstTrendDay)]);
  return { skills, clusters, installs, contributors: counter[0]?.value ?? 0, badgesEver, previous, history };
}

/** Rows per write statement: D1 limits a bound value to about 1 MB. */
const CHUNK = 500;

function chunks<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
}

/**
 * Records new badge slugs and stores this week's published numbers. It never writes to `moderation`: only a
 * moderator does that.
 */
export async function writeAggregateResults(query: QueryFn, output: AggregateOutput): Promise<void> {
  const today = output.generatedAt.slice(0, 10);
  for (const batch of chunks(output.newBadges)) {
    await query(
      `INSERT OR IGNORE INTO badges_ever (slug, skill_id, first_day)
       SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), ?2 FROM json_each(?1)`,
      [JSON.stringify(batch.map((b) => [b.slug, b.skillId])), today],
    );
  }
  const published = output.skills.filter((s) => s.status === 'published');
  // A skill that lost "published" later in the week must not stay in this week's snapshot.
  await query(
    'DELETE FROM aggregates_weekly WHERE iso_week = ?1 AND skill_id NOT IN (SELECT value FROM json_each(?2))',
    [output.isoWeek, JSON.stringify(published.map((s) => s.id))],
  );
  for (const batch of chunks(published)) {
    await query(
      `INSERT INTO aggregates_weekly (iso_week, skill_id, n, kept)
       SELECT ?1, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]')
       FROM json_each(?2) WHERE true
       ON CONFLICT (iso_week, skill_id) DO UPDATE SET n = excluded.n, kept = excluded.kept`,
      [output.isoWeek, JSON.stringify(batch.map((s) => [s.id, s.n, s.kept]))],
    );
  }
}
