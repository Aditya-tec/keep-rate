import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Catalog, slugForIdSync, wilson } from '@keeprate/protocol';
import * as fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  computeAggregate,
  distributionFrom,
  isoWeek,
  isSafeSlug,
  mergeBins,
  planExclusions,
  quarterOf,
} from '../src/aggregate/compute';
import { loadAggregateRows, loadModeration, writeAggregateResults } from '../src/aggregate/queries';
import { loadCatalog, main } from '../src/aggregate/run';
import { insertSnapshots, openMemoryDb, type SnapshotInsert, sqliteQuery } from '../src/aggregate/sqlite';
import type { AggregateRows, ModerationRow, SkillRow } from '../src/aggregate/types';
import { REPO_ROOT } from '../src/lib/paths';

const NOW = new Date('2026-12-24T12:00:00.000Z');
const TODAY = '2026-12-24';
const skillId = (i: number) => `gh:fx-test/repo:skills/s${i}`;

function catalogOf(count: number, stars: (i: number) => number = () => 1): Catalog {
  return {
    schema: 1,
    generatedAt: NOW.toISOString(),
    entries: Array.from({ length: count }, (_, i) => ({
      id: skillId(i),
      n: `s${i}`,
      fp: String(i).padStart(32, '0'),
      r: 'fx-test/repo',
      p: `skills/s${i}`,
      st: stars(i),
    })),
    plugins: {},
    locks: {},
  };
}

/** One query row; the raw counts follow n and nets unless given. */
function row(i: number, over: Partial<SkillRow> = {}): SkillRow {
  const base = { skill_id: skillId(i), n: 40, kept: 20, nets: 40, n_new7: 0, heavy: 5, max_net: 1, ...over };
  return { n_raw: base.n, nets_raw: base.nets, top_net: 7, top_day: TODAY, burst: 0, ...base };
}

function rows(skills: SkillRow[], over: Partial<AggregateRows> = {}): AggregateRows {
  return { skills, clusters: [], installs: [], contributors: 0, badgesEver: [], previous: [], ...over };
}

let moderationId = 0;
function moderation(
  target_type: ModerationRow['target_type'],
  target: string,
  action: ModerationRow['action'],
): ModerationRow {
  return { id: ++moderationId, created_at: NOW.toISOString(), target_type, target, action, reason: 'test' };
}

const only = (skills: SkillRow[], mod: ModerationRow[] = [], count = 10) =>
  computeAggregate(rows(skills), catalogOf(count), mod, NOW).skills;

describe('computeAggregate thresholds', () => {
  it.each([
    [{ n: 25, nets: 10 }, 'published'],
    [{ n: 24, nets: 24 }, 'unlocking'],
    [{ n: 5, nets: 5 }, 'unlocking'],
    [{ n: 4, nets: 4 }, 'collecting'],
    [{ n: 25, nets: 9, max_net: 3 }, 'collecting'],
  ])('%o is %s', (over, status) => {
    expect(only([row(0, over)])[0]?.status).toBe(status);
  });

  it('gives unlocking skills a count and nothing else', () => {
    expect(only([row(0, { n: 14, nets: 9 })])[0]).toEqual({
      id: skillId(0),
      status: 'unlocking',
      n: 14,
      nets: 9,
    });
  });

  it('computes keep, the Wilson interval and heavy use among keepers', () => {
    const [skill] = only([row(0, { n: 50, kept: 31, heavy: 10, nets: 30 })]);
    const expected = wilson(31, 50);
    expect(skill).toMatchObject({ status: 'published', n: 50, kept: 31, keep: 0.62, netsOk: true });
    expect(skill?.wilsonLower).toBeCloseTo(expected.lower, 3);
    expect(skill?.wilsonUpper).toBeCloseTo(expected.upper, 3);
    expect(skill?.heavy).toBeCloseTo(10 / 31, 3);
    expect(only([row(0, { kept: 0, heavy: 0 })])[0]?.heavy).toBe(0);
  });

  it('drops ids that are not in the exact catalog', () => {
    expect(only([row(99)], [], 10)).toEqual([]);
  });
});

describe('review flags and moderation', () => {
  it('notes network concentration without changing what is shown', () => {
    const output = computeAggregate(rows([row(0, { n: 40, max_net: 13 })]), catalogOf(10), [], NOW);
    expect(output.skills[0]).toMatchObject({ status: 'published', n: 40, flags: ['concentration'] });
    expect(output.reviewCandidates.skills).toEqual([
      expect.objectContaining({
        id: skillId(0),
        reasons: ['concentration'],
        topNet: '2026-Q4:7',
        topNetInstalls: 13,
      }),
    ]);
    // Only above 30%, and only at publishable sizes.
    expect(only([row(0, { n: 40, max_net: 12 })])[0]?.flags).toBeUndefined();
    expect(only([row(0, { n: 6, nets: 3, max_net: 4 })])[0]?.flags).toBeUndefined();
  });

  it('notes a burst, and keeps the last published value when the hold-back would shrink it', () => {
    const held = row(0, { n: 10, kept: 1, nets: 10, heavy: 1, n_raw: 60, nets_raw: 60, burst: 1 });
    const catalog = catalogOf(10);
    const at = (previous: AggregateRows['previous']) =>
      computeAggregate(rows([held], { previous }), catalog, [], NOW).skills[0];
    // Never published before: the new installs simply wait.
    expect(at([])).toEqual({ id: skillId(0), status: 'unlocking', n: 10, nets: 10, flags: ['burst'] });
    // Published before: that number stays.
    expect(at([{ skill_id: skillId(0), n: 40, kept: 30, iso_week: '2026-W52' }])).toMatchObject({
      status: 'published',
      n: 40,
      kept: 30,
      keep: 0.75,
    });
  });

  it('applies the latest moderation entry per skill; only a moderator puts a skill under review', () => {
    const id = skillId(0);
    expect(only([row(0)], [moderation('skill', id, 'flag')])[0]?.status).toBe('under_review');
    expect(only([row(0)], [moderation('skill', id, 'exclude')])).toEqual([]);
    expect(
      only([row(0)], [moderation('skill', id, 'flag'), moderation('skill', id, 'clear')])[0]?.status,
    ).toBe('published');
    // A flagged skill without data is still shown as under review; an unknown target is ignored.
    expect(only([], [moderation('skill', id, 'flag'), moderation('skill', 'gh:x/y:z', 'flag')])).toEqual([
      { id, status: 'under_review', flags: ['moderation'] },
    ]);
  });

  it('excludes only what a moderator named, a network bucket only in its quarter', () => {
    const plan = planExclusions(
      [
        moderation('sig', 'bbbb', 'flag'),
        moderation('sig', 'cccc', 'clear'),
        moderation('net', '2026-Q3:7', 'exclude'),
        moderation('net', '2026-Q4:007', 'flag'),
        // The old form, without a quarter, only reaches the current one.
        moderation('net', '9', 'exclude'),
        moderation('net', '2026-Q4:99999', 'exclude'),
        moderation('net', '2026-Q5:1', 'exclude'),
        moderation('net', 'x', 'exclude'),
      ],
      TODAY,
    );
    expect(plan).toEqual({ sigs: ['bbbb'], nets: ['2026-Q3:7', '2026-Q4:7', '2026-Q4:9'] });
    expect(quarterOf('2026-03-31')).toBe('2026-Q1');
    expect(quarterOf('2027-04-01')).toBe('2027-Q2');
  });
});

describe('ranks', () => {
  it('orders by Wilson lower bound then n, shares ranks between equal stars and computes the gap', () => {
    const catalog = catalogOf(4, (i) => [100, 100, 5000, 1][i] as number);
    const output = computeAggregate(
      rows([
        row(0, { n: 50, kept: 45 }),
        row(1, { n: 50, kept: 12 }),
        row(2, { n: 50, kept: 2 }),
        // Same proportion on a larger sample ranks higher.
        row(3, { n: 400, kept: 360, nets: 100 }),
      ]),
      catalog,
      [],
      NOW,
    );
    const by = (i: number) => output.skills.find((s) => s.id === skillId(i));
    expect([3, 0, 1, 2].map((i) => by(i)?.keepRank)).toEqual([1, 2, 3, 4]);
    expect([2, 0, 1, 3].map((i) => by(i)?.starsRank)).toEqual([1, 2, 2, 4]);
    expect(by(3)?.gap).toBe(3);
    expect(by(2)?.gap).toBe(-3);
  });

  it('ranks only from n = 50 on 20 networks', () => {
    const output = computeAggregate(
      rows([
        row(0, { n: 49, kept: 49 }),
        row(1, { n: 80, kept: 80, nets: 19 }),
        row(2, { n: 50, kept: 10, nets: 20 }),
      ]),
      catalogOf(3),
      [],
      NOW,
    );
    expect(output.skills.map((s) => s.status)).toEqual(['published', 'published', 'published']);
    expect(output.skills.map((s) => s.keepRank)).toEqual([undefined, undefined, 1]);
    expect(output.skills[0]).not.toHaveProperty('starsRank');
    expect(output.skills[0]).not.toHaveProperty('gap');
  });

  it('breaks an exact tie by n then id', () => {
    const output = computeAggregate(rows([row(1, { n: 60 }), row(0, { n: 60 })]), catalogOf(2), [], NOW);
    expect(output.skills.map((s) => s.keepRank)).toEqual([1, 2]);
  });
});

describe('badges', () => {
  it('adds new slugs from n = 5 on 3 networks and keeps every recorded one', () => {
    const old = { slug: slugForIdSync(skillId(3)), skill_id: skillId(3), first_day: '2026-11-01' };
    const gone = { slug: 'fx-gone/repo/x-abcdef', skill_id: 'gh:fx-gone/repo:x', first_day: '2026-10-01' };
    const output = computeAggregate(
      rows(
        [
          row(0),
          row(1, { n: 5, nets: 3 }),
          row(2, { n: 4 }),
          row(3, { n: 9 }),
          row(4, { n: 9, nets: 2 }),
          row(5),
        ],
        { badgesEver: [old, gone, { slug: '../../etc/passwd', skill_id: 'x', first_day: '2026-10-01' }] },
      ),
      catalogOf(6),
      [moderation('skill', skillId(5), 'flag')],
      NOW,
    );
    expect(output.newBadges.map((b) => b.skillId).sort()).toEqual([skillId(0), skillId(1)]);
    expect(output.badges.map((b) => b.slug).sort()).toEqual(
      [gone.slug, old.slug, slugForIdSync(skillId(0)), slugForIdSync(skillId(1))].sort(),
    );
    expect(output.badges.find((b) => b.slug === gone.slug)?.firstDay).toBe('2026-10-01');
    expect(output.badges.find((b) => b.skillId === skillId(0))?.firstDay).toBe(TODAY);
  });

  it('accepts only real slug shapes', () => {
    expect(isSafeSlug('owner/repo.js/name-0a1b2c')).toBe(true);
    for (const bad of [
      'a/../b-0a1b2c',
      '/a/b/c-0a1b2c',
      'a/b/c',
      'a\\b/c/d-0a1b2c',
      'a/./c-0a1b2c',
      'A/b/c-0a1b2c',
    ]) {
      expect(isSafeSlug(bad), bad).toBe(false);
    }
  });
});

describe('properties', () => {
  const arbitraryRow = fc
    .record({
      i: fc.integer({ min: 0, max: 7 }),
      n: fc.integer({ min: 1, max: 200 }),
      keptShare: fc.double({ min: 0, max: 1, noNaN: true }),
      netShare: fc.double({ min: 0, max: 1, noNaN: true }),
      newShare: fc.double({ min: 0, max: 1, noNaN: true }),
      maxShare: fc.double({ min: 0, max: 1, noNaN: true }),
      burst: fc.integer({ min: 0, max: 1 }),
    })
    .map(({ i, n, keptShare, netShare, newShare, maxShare, burst }) =>
      row(i, {
        n,
        kept: Math.floor(n * keptShare),
        nets: Math.max(1, Math.floor(n * netShare)),
        n_new7: Math.floor(n * newShare),
        heavy: Math.floor(n * keptShare * newShare),
        max_net: Math.max(1, Math.floor(n * maxShare)),
        burst,
      }),
    );

  it('publishes only large, diverse skills, ranks only the larger ones and never leaks numbers', async () => {
    await fc.assert(
      fc.property(fc.uniqueArray(arbitraryRow, { selector: (r) => r.skill_id, maxLength: 8 }), (input) => {
        const output = computeAggregate(
          rows(input),
          catalogOf(8, (i) => i % 3),
          [],
          NOW,
        );
        const ranked = output.skills.filter((s) => s.keepRank !== undefined);
        for (const skill of output.skills) {
          const source = input.find((r) => r.skill_id === skill.id) as SkillRow;
          // No anomaly ever changes a status.
          expect(skill.status).not.toBe('under_review');
          if (skill.status === 'published') {
            expect(source.n).toBeGreaterThanOrEqual(25);
            expect(source.nets).toBeGreaterThanOrEqual(10);
          } else {
            for (const key of ['keep', 'wilsonLower', 'wilsonUpper', 'heavy', 'kept', 'keepRank', 'gap']) {
              expect(skill).not.toHaveProperty(key);
            }
          }
          if (skill.keepRank !== undefined) {
            expect(source.n).toBeGreaterThanOrEqual(50);
            expect(source.nets).toBeGreaterThanOrEqual(20);
          }
          if (skill.status === 'unlocking') {
            expect(skill.n).toBeGreaterThanOrEqual(5);
            expect(skill.n).toBeLessThan(25);
          }
        }
        expect(ranked.map((s) => s.keepRank).sort((a, b) => (a as number) - (b as number))).toEqual(
          ranked.map((_, i) => i + 1),
        );
      }),
    );
  });

  it('merges histogram bins without losing installs or leaving small bins', async () => {
    await fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 30 }), { minLength: 1, maxLength: 10 }), (counts) => {
        const merged = mergeBins(counts.map((count, i) => ({ lo: i, hi: i, count })));
        const total = counts.reduce((a, b) => a + b, 0);
        if (total < 5 && counts.length > 1) return void expect(merged).toEqual([]);
        if (merged.length === 0) return void expect(total).toBeLessThan(5);
        expect(merged.reduce((sum, bin) => sum + bin.count, 0)).toBe(total);
        expect(merged[0]?.lo).toBe(0);
        expect(merged.at(-1)?.hi).toBe(counts.length - 1);
        merged.forEach((bin, i) => {
          expect(bin.count).toBeGreaterThanOrEqual(5);
          if (i > 0) expect(bin.lo).toBe((merged[i - 1]?.hi as number) + 1);
        });
      }),
    );
  });
});

describe('distribution and weeks', () => {
  const install = (n_installed: number, n_eligible: number, n_used: number, installs: number) => ({
    n_installed,
    n_eligible,
    n_used,
    installs,
  });

  it('is withheld under 200 installs', () => {
    expect(distributionFrom([install(10, 8, 2, 199)], 'now')).toEqual({
      schema: 1,
      ready: false,
      generatedAt: 'now',
    });
  });

  it('bins installed counts and keep-ratio deciles, ignoring installs with under 3 eligible', () => {
    const out = distributionFrom(
      [install(1, 1, 1, 50), install(60, 10, 10, 100), install(12, 10, 0, 80), install(12, 10, 99, 6)],
      'now',
    );
    expect(out).toMatchObject({ ready: true, total: 236 });
    if (!out.ready) throw new Error('expected data');
    expect(out.installed.reduce((s, b) => s + b.count, 0)).toBe(236);
    expect(out.installed.at(-1)?.hi).toBeNull();
    expect(out.keepRatio.reduce((s, b) => s + b.count, 0)).toBe(186);
    expect(out.keepRatio.at(-1)).toMatchObject({ hi: 100 });
  });

  it('names ISO weeks', () => {
    expect(isoWeek(NOW)).toBe('2026-W52');
    expect(isoWeek(new Date('2027-01-01T00:00:00Z'))).toBe('2026-W53');
    expect(isoWeek(new Date('2027-01-04T00:00:00Z'))).toBe('2027-W01');
    expect(isoWeek(new Date('2024-12-30T00:00:00Z'))).toBe('2025-W01');
  });
});

/** `count` installs of the given skills, each on its own network unless overridden. */
function installs(
  prefix: string,
  count: number,
  ids: number[],
  over: Partial<SnapshotInsert> = {},
): SnapshotInsert[] {
  return Array.from({ length: count }, (_, k) => ({
    installHash: `${prefix}-${k}`,
    firstDay: '2026-11-01',
    updatedDay: '2026-12-20',
    netBucket: prefix.charCodeAt(0) * 500 + k,
    skillsSig: `${prefix}-sig-${k}`,
    skills: ids.map((i) => ({ id: skillId(i), u: 1, c: 3, e: 1, m: 'fp' })),
    ...over,
  }));
}

async function run(snapshots: SnapshotInsert[], mod: [string, string, string][] = [], schema?: string) {
  const db = openMemoryDb(schema);
  insertSnapshots(db, snapshots);
  for (const [type, target, action] of mod) {
    db.prepare(
      "INSERT INTO moderation (created_at, target_type, target, action, reason) VALUES ('t', ?, ?, ?, 'r')",
    ).run(type, target, action);
  }
  const query = sqliteQuery(db);
  const moderationRows = await loadModeration(query);
  const result = await loadAggregateRows(query, TODAY, moderationRows);
  return {
    db,
    query,
    moderationRows,
    result,
    skill: (i: number) => result.skills.find((s) => s.skill_id === skillId(i)),
  };
}

describe('aggregation SQL (same statements as D1)', () => {
  it('applies the activity, age and probation filters', async () => {
    const { skill, result } = await run([
      ...installs('a', 3, [0]),
      ...installs('b', 1, [0], { updatedDay: '2026-11-08' }),
      ...installs('c', 1, [0], { updatedDay: '2026-11-09' }),
      ...installs('d', 1, [0], { firstDay: '2026-12-23' }),
      ...installs('e', 1, [0], { firstDay: '2026-12-22' }),
      ...installs('f', 1, [0], { activeDays: 1 }),
      ...installs('g', 1, [0], { observedDays: 7 }),
    ]);
    // a x3, c (exactly 45 days) and e (first seen 2 days ago).
    expect(skill(0)).toMatchObject({ n: 5, kept: 5, nets: 5, max_net: 1, heavy: 5, n_raw: 5, burst: 0 });
    expect(result.installs.reduce((s, r) => s + r.installs, 0)).toBe(5);
  });

  it('keeps one install per identical setup and network, the latest', async () => {
    const same = { netBucket: 9, skillsSig: 'same' };
    const stale = installs('a', 1, [0], { ...same, updatedDay: '2026-12-01' });
    const latest = installs('b', 1, [0], same);
    (latest[0] as SnapshotInsert).skills = [{ id: skillId(0), u: 0, c: 3, e: 1, m: 'fp' }];
    const { skill } = await run([...stale, ...latest, ...installs('c', 1, [0], { netBucket: 9 })]);
    // The newer duplicate counts (not kept, so not heavy either) plus the different setup.
    expect(skill(0)).toMatchObject({ n: 2, kept: 1, heavy: 1, nets: 1, max_net: 2 });
  });

  it('counts eligible entries only and new installs from the last 7 days', async () => {
    const mixed = installs('a', 2, [0]);
    (mixed[0] as SnapshotInsert).skills.push({ id: skillId(1), u: 1, c: 1, e: 0, m: 'fp' });
    const { skill } = await run([...mixed, ...installs('b', 3, [0], { firstDay: '2026-12-17' })]);
    expect(skill(0)).toMatchObject({ n: 5, n_new7: 3 });
    expect(skill(1)).toBeUndefined();
  });

  it('excludes moderated setups and network buckets, and nothing else', async () => {
    const eight = [0, 1, 2, 3, 4, 5, 6, 7];
    const snapshots = [
      ...installs('a', 20, eight, { skillsSig: 'cluster' }),
      ...installs('b', 20, [0], { skillsSig: 'small-set' }),
      ...installs('c', 2, [0], { netBucket: 4 }),
      ...installs('d', 2, [0], { skillsSig: 'bad' }),
      ...installs('e', 1, [0]),
    ];
    const excluded = await run(snapshots, [
      ['net', '2026-Q4:4', 'exclude'],
      ['sig', 'bad', 'exclude'],
    ]);
    // 20 identical large setups on 20 networks count; so does everything else not named.
    expect(excluded.skill(0)?.n).toBe(41);
    expect(excluded.skill(1)?.n).toBe(20);
    expect(excluded.result.clusters).toEqual([
      expect.objectContaining({ skills_sig: 'cluster', installs: 20, size: 8, nets: 20, top2_net: 2 }),
    ]);
    expect(JSON.parse(excluded.result.clusters[0]?.ids as string)).toEqual(eight.map(skillId));
  });

  it('applies a network exclusion only to buckets computed in its quarter', async () => {
    const db = openMemoryDb();
    // One bucket value, re-keyed at the new year: two different networks.
    insertSnapshots(db, [
      ...installs('a', 1, [0], { netBucket: 7, updatedDay: '2026-12-20' }),
      ...installs('b', 1, [0], { netBucket: 7, updatedDay: '2027-01-05' }),
    ]);
    const count = async (target: string) => {
      const rows = await loadAggregateRows(sqliteQuery(db), '2027-01-10', [
        moderation('net', target, 'exclude'),
      ]);
      return rows.installs.reduce((sum, r) => sum + r.installs, 0);
    };
    expect(await count('2026-Q4:7')).toBe(1);
    expect(await count('2027-Q1:7')).toBe(1);
    expect(await count('2026-Q3:7')).toBe(2);
    // The old bare form is read as the current quarter only.
    const rows = await loadAggregateRows(sqliteQuery(db), '2027-01-10', [moderation('net', '7', 'exclude')]);
    expect(rows.installs.reduce((sum, r) => sum + r.installs, 0)).toBe(1);
  });

  it('never writes to moderation, records badges once and replaces the week snapshot', async () => {
    const { db, query, result, moderationRows } = await run([
      ...installs('a', 30, [0]),
      ...installs('b', 22, [1, 2, 3, 4, 5, 6, 7, 8], { skillsSig: 'cluster', netBucket: 9 }),
    ]);
    db.prepare("INSERT INTO aggregates_weekly VALUES ('2026-W52', ?, 99, 9)").run(skillId(9));
    const output = computeAggregate(result, catalogOf(10), moderationRows, NOW);
    await writeAggregateResults(query, output);
    await writeAggregateResults(query, output);
    const all = (sql: string) =>
      db
        .prepare(sql)
        .all()
        .map((r) => ({ ...r }));
    expect(all('SELECT * FROM moderation')).toEqual([]);
    expect(all('SELECT * FROM badges_ever')).toEqual([
      { slug: slugForIdSync(skillId(0)), skill_id: skillId(0), first_day: TODAY },
    ]);
    expect(all('SELECT * FROM aggregates_weekly')).toEqual([
      { iso_week: '2026-W52', skill_id: skillId(0), n: 30, kept: 30 },
    ]);
  });

  it('reads the latest weekly snapshot of each skill as the last good value, but not an old one', async () => {
    const db = openMemoryDb();
    db.exec(`INSERT INTO aggregates_weekly VALUES ('2026-W50', 'a', 40, 4), ('2026-W51', 'a', 60, 6),
             ('2026-W30', 'b', 50, 5)`);
    const result = await loadAggregateRows(sqliteQuery(db), TODAY, []);
    expect(result.previous.map((r) => ({ ...r }))).toEqual([
      { skill_id: 'a', n: 60, kept: 6, iso_week: '2026-W51' },
    ]);
  });

  const migrations = join(REPO_ROOT, 'apps', 'api', 'migrations');
  it.skipIf(!existsSync(migrations))('runs against the real D1 migrations', async () => {
    const schema = readdirSync(migrations)
      .filter((f) => f.endsWith('.sql'))
      .sort()
      .map((f) => readFileSync(join(migrations, f), 'utf8'))
      .join('\n');
    const { skill } = await run(installs('a', 6, [0]), [], schema);
    expect(skill(0)?.n).toBe(6);
  });
});

describe('aggregate command', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'kr-agg-'));
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('writes synthetic data with --fixture and is deterministic', async () => {
    const outFile = join(dir, 'a.json');
    await main(['--fixture'], { catalogDir: join(dir, 'catalog'), outFile });
    const first = readFileSync(outFile, 'utf8');
    await main(['--fixture'], { catalogDir: join(dir, 'catalog'), outFile });
    expect(readFileSync(outFile, 'utf8')).toBe(first);
    const output = JSON.parse(first);
    for (const status of ['published', 'unlocking', 'under_review']) {
      expect(
        output.skills.some((s: { status: string }) => s.status === status),
        status,
      ).toBe(true);
    }
    expect(output.distribution.ready).toBe(true);
    const review = JSON.parse(readFileSync(join(dir, 'review-candidates.json'), 'utf8'));
    expect(review.clusters).toEqual([
      expect.objectContaining({ installs: 22, size: 10, nets: 2, reasons: ['net'] }),
    ]);
    expect(review.clusters[0].sig).toMatch(/^[0-9a-f]{8}$/);
    expect(review.skills.flatMap((s: { reasons: string[] }) => s.reasons)).toEqual(
      expect.arrayContaining(['concentration', 'burst']),
    );
    // No install hash leaves the database.
    expect(JSON.stringify(review)).not.toContain('fixture-');
  });

  it('queries the database and writes results back', async () => {
    const catalogDir = join(dir, 'real');
    await main(['--fixture'], { catalogDir, outFile: join(dir, 'x.json') });
    writeFileSync(join(catalogDir, 'catalog.json'), JSON.stringify(catalogOf(3)));
    const db = openMemoryDb();
    insertSnapshots(db, installs('a', 30, [0]));
    const outFile = join(dir, 'b.json');
    await main([], { catalogDir, outFile, query: sqliteQuery(db), now: NOW });
    expect(JSON.parse(readFileSync(outFile, 'utf8')).skills[0]).toMatchObject({ status: 'published', n: 30 });
    expect(db.prepare('SELECT COUNT(*) AS c FROM badges_ever').get()).toMatchObject({ c: 1 });
  });

  it('fails clearly without a catalog', () => {
    expect(() => loadCatalog(join(dir, 'missing'))).toThrow(/catalog:fetch-live/);
  });
});
