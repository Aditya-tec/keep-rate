// Deterministic synthetic contributors for `--fixture`. They are loaded into an in-memory SQLite database
// and read back with the same SQL that runs on D1. No network.
import { type Catalog, type CatalogEntry, skillsSignature, slugForIdSync } from '@keeprate/protocol';
import { FIXTURE_NOW } from '../sitedata/fixture-catalog';
import { makeRng, randInt, shuffle } from '../sitedata/prng';
import { computeAggregate, isoWeek, quarterOf } from './compute';
import { loadAggregateRows, loadModeration } from './queries';
import { insertSnapshots, openMemoryDb, type SnapshotInsert, sqliteQuery } from './sqlite';
import type { AggregateOutput, AggregateRows, ModerationRow } from './types';

const BASE_INSTALLS = 420;
const CONCENTRATED_NET = 4242;
const EXCLUDED_NET = 6666;
/** The two networks behind the identical setups. */
const CLUSTER_NETS = [3131, 3232] as const;
/** A badge recorded for a skill that has since left the catalog. */
export const FIXTURE_RETIRED_SLUG = 'fx-retired/old-skills/gone-skill-0abc12';

/** Which catalog skill plays which part, so tests can name them. */
export interface FixtureRoles {
  published: string[];
  unlocking: string[];
  collecting: string[];
  concentrated: string;
  burst: string;
  flagged: string;
  excluded: string;
  /** Has a badges_ever entry but no data. */
  oldBadge: string;
}

const HOSTILE = /[<>"'\p{C}]/u;

export function fixtureRoles(catalog: Catalog): FixtureRoles {
  const rng = makeRng(7);
  const odd = (e: CatalogEntry) => HOSTILE.test(e.n) || e.n.length > 64 || /[^\x20-\x7e]/.test(e.n);
  const hostile = catalog.entries.filter(odd).map((e) => e.id);
  const plain = shuffle(
    rng,
    catalog.entries.filter((e) => !odd(e)).map((e) => e.id),
  );
  let next = 0;
  const take = (n: number) => {
    next += n;
    return plain.slice(next - n, next);
  };
  const published = [...hostile.slice(0, 6), ...take(54)];
  const unlocking = [...hostile.slice(6), ...take(50)];
  const collecting = take(40);
  const [concentrated, burst, flagged, excluded, oldBadge] = take(5) as [
    string,
    string,
    string,
    string,
    string,
  ];
  return { published, unlocking, collecting, concentrated, burst, flagged, excluded, oldBadge };
}

function day(offset: number): string {
  return new Date(FIXTURE_NOW.getTime() + offset * 86_400_000).toISOString().slice(0, 10);
}

async function fixtureInstalls(catalog: Catalog): Promise<SnapshotInsert[]> {
  const rng = makeRng(20261224);
  const roles = fixtureRoles(catalog);
  const installs: SnapshotInsert[] = [];
  // Distinct networks: far from the two special buckets below.
  const nextNet = 10_000;

  const add = (extra: Partial<SnapshotInsert> = {}): SnapshotInsert => {
    const install: SnapshotInsert = {
      installHash: `fixture-${String(installs.length).padStart(5, '0')}`,
      firstDay: day(-randInt(rng, 10, 90)),
      updatedDay: day(-randInt(rng, 0, 9)),
      netBucket: nextNet + installs.length * 7,
      skillsSig: '',
      skills: [],
      ...extra,
    };
    installs.push(install);
    return install;
  };
  const give = (install: SnapshotInsert, id: string, keepChance: number, eligible = 1) => {
    const u = rng() < keepChance ? 1 : 0;
    install.skills.push({ id, u, c: u ? randInt(rng, 1, 4) : randInt(rng, 0, 1), e: eligible, m: 'fp' });
  };

  const base = Array.from({ length: BASE_INSTALLS }, () => add());
  const spread = (id: string, n: number, keepChance: number) => {
    for (const install of shuffle(rng, base).slice(0, n)) give(install, id, keepChance);
  };

  roles.published.forEach((id, i) => {
    // The first few get large samples; keep rates cover the whole range.
    spread(id, randInt(rng, i < 10 ? 90 : 30, i < 10 ? 200 : 110), 0.04 + rng() * 0.92);
  });
  for (const id of roles.unlocking) spread(id, randInt(rng, 5, 24), rng());
  for (const id of roles.collecting) spread(id, randInt(rng, 1, 4), rng());
  spread(roles.flagged, 45, 0.7);
  spread(roles.excluded, 45, 0.9);

  // Over a third of this skill's installs share one network bucket: capped, and listed for review.
  spread(roles.concentrated, 40, 0.8);
  // The setups differ, or the dedupe step would collapse them into one.
  for (let i = 0; i < 24; i++) {
    const install = add({ netBucket: CONCENTRATED_NET });
    give(install, roles.concentrated, 0.9);
    give(install, roles.published[20 + i] as string, 0.5);
  }
  // Most of this one arrived within the last week, so the new installs are held back.
  spread(roles.burst, 6, 0.8);
  for (let i = 0; i < 26; i++) {
    give(add({ firstDay: day(-randInt(rng, 2, 6)) }), roles.burst, 0.95);
  }

  // Give the base installs realistic totals: unmatched and private skills count too.
  for (const install of base) {
    const listed = install.skills.length;
    const extra = Math.floor(rng() ** 3 * 30);
    install.installed = listed + extra;
    const eligible = listed + Math.floor(extra * rng());
    install.eligible = eligible;
    const used = install.skills.filter((s) => s.u === 1).length;
    install.used = Math.min(eligible, used + (rng() < 0.3 ? randInt(rng, 0, 2) : 0));
    // Ineligible (recently installed) skills are listed but not counted.
    if (rng() < 0.1) give(install, roles.collecting[0] as string, 0.5, 0);
  }

  // 22 identical 10-skill setups on two networks: deduplicated as usual, and listed for review.
  const clusterSkills = roles.published.slice(10, 20);
  for (let i = 0; i < 22; i++) {
    const install = add({ netBucket: CLUSTER_NETS[i % 2] as number });
    for (const id of clusterSkills) give(install, id, 1);
  }
  // A moderated network bucket, and installs the SQL filters drop.
  for (let i = 0; i < 3; i++) give(add({ netBucket: EXCLUDED_NET }), roles.published[0] as string, 1);
  give(add({ updatedDay: day(-60) }), roles.published[0] as string, 1);
  give(add({ firstDay: day(0), updatedDay: day(0) }), roles.published[0] as string, 1);
  give(add({ activeDays: 1 }), roles.published[0] as string, 1);
  give(add({ observedDays: 7 }), roles.published[0] as string, 1);

  for (const install of installs) {
    install.skills.sort((a, b) => (a.id < b.id ? -1 : 1));
    install.skillsSig = await skillsSignature(install.skills.map((s) => s.id));
  }
  return installs;
}

/** Past weekly snapshots are kept for this many weeks in the fixture. */
const HISTORY_WEEKS = 8;

/**
 * Synthetic `aggregates_weekly` rows for the trend sparklines: per published skill a random walk backwards
 * from this week's rate, so that the line ends where it really is. Every seventh skill has a single past
 * week, too few for a trend. Its own seed leaves the installs as they were.
 */
function fixtureHistory(
  catalog: Catalog,
  current: readonly { skill_id: string; n: number; kept: number }[],
): { skill: string; week: string; n: number; kept: number }[] {
  const rng = makeRng(31);
  const now = new Map(current.map((row) => [row.skill_id, row]));
  return fixtureRoles(catalog).published.flatMap((skill, i) => {
    const row = now.get(skill);
    if (!row || row.n === 0) return [];
    let keep = row.kept / row.n;
    return Array.from({ length: i % 7 === 3 ? 1 : HISTORY_WEEKS }, (_, k) => {
      keep = Math.min(0.97, Math.max(0.03, keep + (rng() - 0.5) * 0.1));
      const n = randInt(rng, 30, 90);
      const week = isoWeek(new Date(`${day(-7 * (k + 1))}T00:00:00Z`));
      return { skill, week, n, kept: Math.round(n * keep) };
    });
  });
}

export async function fixtureAggregateInput(
  catalog: Catalog,
): Promise<{ rows: AggregateRows; moderation: ModerationRow[] }> {
  const roles = fixtureRoles(catalog);
  const db = openMemoryDb();
  try {
    const installs = await fixtureInstalls(catalog);
    insertSnapshots(db, installs);
    db.prepare("UPDATE counters SET value = ? WHERE name = 'contributor_no'").run(installs.length + 41);
    const moderate = db.prepare(
      'INSERT INTO moderation (created_at, target_type, target, action, reason) VALUES (?, ?, ?, ?, ?)',
    );
    const at = `${day(-3)}T00:00:00.000Z`;
    moderate.run(at, 'skill', roles.flagged, 'flag', 'fixture: under manual review');
    moderate.run(at, 'skill', roles.excluded, 'exclude', 'fixture: excluded by a moderator');
    moderate.run(at, 'net', `${quarterOf(day(0))}:${EXCLUDED_NET}`, 'exclude', 'fixture: one-network flood');
    const badge = db.prepare('INSERT INTO badges_ever (slug, skill_id, first_day) VALUES (?, ?, ?)');
    badge.run(slugForIdSync(roles.oldBadge), roles.oldBadge, day(-80));
    badge.run(FIXTURE_RETIRED_SLUG, 'gh:fx-retired/old-skills:skills/gone-skill', day(-200));

    const query = sqliteQuery(db);
    const moderation = await loadModeration(query);
    const current = await loadAggregateRows(query, day(0), moderation);
    const week = db.prepare(
      'INSERT INTO aggregates_weekly (iso_week, skill_id, n, kept) VALUES (?, ?, ?, ?)',
    );
    for (const row of fixtureHistory(catalog, current.skills)) week.run(row.week, row.skill, row.n, row.kept);
    const rows = await loadAggregateRows(query, day(0), moderation);
    return { rows, moderation };
  } finally {
    db.close();
  }
}

export async function fixtureAggregate(catalog: Catalog): Promise<AggregateOutput> {
  const { rows, moderation } = await fixtureAggregateInput(catalog);
  return computeAggregate(rows, catalog, moderation, FIXTURE_NOW);
}
