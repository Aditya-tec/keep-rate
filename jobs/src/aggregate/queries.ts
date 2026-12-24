// Spec 8.3 reference SQL, run through any SQLite-compatible query function (D1 HTTP API or node:sqlite).
//
// VERIFY (8.3): window functions, json_each, json_extract and json_array_length were run against local D1
// (workerd's SQLite, `wrangler d1 execute --local`). Confirm once against the remote database.
//
// Differences from the reference SQL, all with the same meaning or stricter:
// - "today" is a parameter instead of 'now', so a run is reproducible;
// - the dedupe order has tie-breakers;
// - "heavy" counts keepers only (step 5), not every eligible install with c >= 3;
// - the per-(skill, net bucket) grouping (step 3) is the inner query, so one statement returns both.
import { MIN_ACTIVE_DAYS, MIN_OBSERVED_DAYS, PROBATION_DAYS } from '@keeprate/protocol';
import { type D1Param, d1Query } from '../lib/d1';
import { CLUSTER_MIN_INSTALLS, CLUSTER_MIN_SKILLS, planExclusions } from './compute';
import type {
  AggregateOutput,
  AggregateRows,
  BadgeRow,
  ClusterRow,
  InstallRow,
  ModerationRow,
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

// ?2 = JSON array of excluded skills_sig values, ?3 = JSON array of excluded net buckets.
const DEDUPED = `${WINDOW},
d AS (
  SELECT * FROM (
    SELECT s.*, ROW_NUMBER() OVER (
      PARTITION BY skills_sig, net_bucket ORDER BY updated_day DESC, updated_minute DESC, install_hash
    ) AS rn
    FROM s
    WHERE skills_sig NOT IN (SELECT value FROM json_each(?2))
      AND net_bucket NOT IN (SELECT value FROM json_each(?3))
  ) WHERE rn = 1
)`;

export const SKILLS_SQL = `WITH ${DEDUPED}
SELECT skill_id, SUM(cnt) AS n, SUM(kept) AS kept, COUNT(*) AS nets, SUM(new7) AS n_new7,
       SUM(heavy) AS heavy, MAX(cnt) AS max_net
FROM (
  SELECT json_extract(j.value, '$.id') AS skill_id, d.net_bucket AS net_bucket,
         COUNT(*) AS cnt,
         SUM(json_extract(j.value, '$.u')) AS kept,
         SUM(d.first_day >= date(?1, '-7 days')) AS new7,
         SUM(json_extract(j.value, '$.u') = 1 AND json_extract(j.value, '$.c') >= 3) AS heavy
  FROM d, json_each(d.skills) AS j
  WHERE json_extract(j.value, '$.e') = 1
  GROUP BY skill_id, d.net_bucket
)
GROUP BY skill_id
ORDER BY skill_id`;

export const INSTALLS_SQL = `WITH ${DEDUPED}
SELECT n_installed, n_eligible, n_used, COUNT(*) AS installs
FROM d
GROUP BY n_installed, n_eligible, n_used
ORDER BY n_installed, n_eligible, n_used`;

export const CLUSTERS_SQL = `WITH ${WINDOW}
SELECT skills_sig, COUNT(*) AS installs, MAX(json_array_length(skills)) AS size
FROM s
GROUP BY skills_sig
HAVING COUNT(*) >= ${CLUSTER_MIN_INSTALLS} AND MAX(json_array_length(skills)) >= ${CLUSTER_MIN_SKILLS}
ORDER BY skills_sig`;

export const MODERATION_SQL =
  'SELECT id, created_at, target_type, target, action, reason FROM moderation ORDER BY id';
export const CONTRIBUTORS_SQL = "SELECT value FROM counters WHERE name = 'contributor_no'";
export const BADGES_SQL = 'SELECT slug, skill_id FROM badges_ever ORDER BY slug';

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
  const { sigs, nets } = planExclusions(clusters, moderation);
  const params = [today, JSON.stringify(sigs), JSON.stringify(nets)];
  const skills = await query<SkillRow>(SKILLS_SQL, params);
  const installs = await query<InstallRow>(INSTALLS_SQL, params);
  const counter = await query<{ value: number }>(CONTRIBUTORS_SQL);
  const badgesEver = await query<BadgeRow>(BADGES_SQL);
  return { skills, clusters, installs, contributors: counter[0]?.value ?? 0, badgesEver };
}

/** Rows per write statement: D1 limits a bound value to about 1 MB. */
const CHUNK = 500;

function chunks<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
}

/** Logs new clusters once, records new badge slugs and stores this week's published numbers. */
export async function writeAggregateResults(query: QueryFn, output: AggregateOutput): Promise<void> {
  const today = output.generatedAt.slice(0, 10);
  for (const cluster of output.newClusterFlags) {
    await query(
      `INSERT INTO moderation (created_at, target_type, target, action, reason)
       SELECT ?1, 'sig', ?2, 'flag', ?3
       WHERE NOT EXISTS (SELECT 1 FROM moderation WHERE target_type = 'sig' AND target = ?2)`,
      [
        output.generatedAt,
        cluster.skills_sig,
        `automatic: ${cluster.installs} installs with an identical set of ${cluster.size} skills`,
      ],
    );
  }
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
