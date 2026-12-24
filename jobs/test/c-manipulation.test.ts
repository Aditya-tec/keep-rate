// Regression tests for the adversarial review (ADR-022): the attack scenarios of its PoCs, run through the real
// aggregation SQL, computeAggregate and the site data builder.
import {
  buildPayload,
  type Catalog,
  type LeaderboardData,
  skillsSignature,
  slugForIdSync,
} from '@keeprate/protocol';
import { describe, expect, it } from 'vitest';
import { packSkills } from '../../apps/api/src/skills-column';
import * as webCopy from '../../apps/web/src/copy';
import {
  BADGE_MIN_NETS,
  computeAggregate,
  MAX_NEW_BADGES,
  NET_CAP_DIVISOR,
  RANK_MIN_N,
  RANK_MIN_NETS,
} from '../src/aggregate/compute';
import {
  loadAggregateRows,
  loadModeration,
  type QueryFn,
  writeAggregateResults,
} from '../src/aggregate/queries';
import {
  insertSnapshots,
  openMemoryDb,
  type SnapshotInsert,
  sqliteQuery,
  storedSkills,
} from '../src/aggregate/sqlite';
import type { AggregateOutput } from '../src/aggregate/types';
import { countProblems } from '../src/publish/check-dist';
import { buildSiteFiles } from '../src/sitedata/build';
import { DEFAULT_CONFIG } from '../src/sitedata/run';

const NOW = new Date('2026-12-24T12:00:00.000Z');
const TODAY = '2026-12-24';
const day = (ago: number) => new Date(NOW.getTime() - ago * 86_400_000).toISOString().slice(0, 10);
const id = (name: string) => `gh:org/repo:skills/${name}`;
const BUNDLE = Array.from({ length: 10 }, (_, i) => id(`popular-${i}`));
const range = (n: number) => Array.from({ length: n }, (_, i) => i);

function catalogOf(ids: string[], plugins: Record<string, string> = {}): Catalog {
  return {
    schema: 1,
    generatedAt: NOW.toISOString(),
    entries: ids.map((skill, i) => ({
      id: skill,
      n: `s${i}`,
      fp: i.toString(16).padStart(32, '0'),
      r: skill.split(':')[1] as string,
      p: skill.split(':')[2] as string,
      st: 1,
    })),
    plugins,
    locks: {},
  };
}

/** A database that installs can be added to, aggregated any number of times. */
function world(catalog: Catalog) {
  const db = openMemoryDb();
  const query: QueryFn = sqliteQuery(db);
  let seq = 0;
  const add = async (
    skills: string[],
    opts: { net?: number; used?: boolean; age?: number; updated?: number } = {},
  ) => {
    const install: SnapshotInsert = {
      installHash: `h${seq++}`,
      firstDay: day(opts.age ?? 30),
      updatedDay: day(opts.updated ?? 1),
      netBucket: opts.net ?? 1000 + seq,
      skillsSig: await skillsSignature(skills),
      skills: [...skills]
        .sort()
        .map((skill) => ({ id: skill, u: (opts.used ?? true) ? 1 : 0, c: 1, e: 1, m: 'fp' })),
    };
    insertSnapshots(db, [install]);
  };
  const aggregate = async (now: Date = NOW): Promise<AggregateOutput> => {
    const moderation = await loadModeration(query);
    const rows = await loadAggregateRows(query, now.toISOString().slice(0, 10), moderation);
    const output = computeAggregate(rows, catalog, moderation, now);
    await writeAggregateResults(query, output);
    return output;
  };
  const moderate = (type: string, target: string, action: string) =>
    db
      .prepare(
        "INSERT INTO moderation (created_at, target_type, target, action, reason) VALUES ('t', ?, ?, ?, 'r')",
      )
      .run(type, target, action);
  const count = (table: string) =>
    (db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c;
  return { db, query, add, aggregate, moderate, count };
}

const skillOf = (output: AggregateOutput, skill: string) => output.skills.find((s) => s.id === skill);
const filler = (i: number) => id(`filler-${i}`);
const FILLERS = range(400).map(filler);

describe('H1: identical setups are never excluded automatically', () => {
  const plugin = Object.fromEntries(BUNDLE.map((skill, i) => [`org/market|bundle|popular-${i}`, skill]));

  it('counts 60 honest users of one plugin on 60 networks and lists nothing', async () => {
    const w = world(catalogOf([...BUNDLE, ...FILLERS], plugin));
    for (const _ of range(60)) await w.add(BUNDLE);
    const out = await w.aggregate();
    expect(skillOf(out, BUNDLE[0] as string)).toMatchObject({ status: 'published', n: 60 });
    expect(out.activeContributors).toBe(60);
    expect(out.reviewCandidates.clusters).toEqual([]);
    expect(w.count('moderation')).toBe(0);
  });

  it('only lists, and still counts, 20 identical installs from 2 networks on one day', async () => {
    const w = world(catalogOf([...BUNDLE, ...FILLERS]));
    for (const i of range(20)) await w.add(BUNDLE, { net: 7 + (i % 2) });
    for (const i of range(30)) await w.add([BUNDLE[0] as string, filler(i)]);
    const out = await w.aggregate();
    expect(out.reviewCandidates.clusters).toEqual([
      expect.objectContaining({ installs: 20, size: 10, nets: 2, reasons: ['net', 'day'] }),
    ]);
    // Deduplicated to one per network as before, but not removed, and no public log entry.
    expect(skillOf(out, BUNDLE[0] as string)).toMatchObject({ status: 'published', n: 32 });
    expect(w.count('moderation')).toBe(0);
  });

  it('lets one IP remove nobody by copying a setup until it looks like a cluster', async () => {
    const own = BUNDLE.slice(0, 8);
    const w = world(catalogOf([...BUNDLE, ...FILLERS]));
    for (const _ of range(15)) await w.add(own);
    for (const i of range(40)) await w.add([...own, filler(i)]);
    expect(skillOf(await w.aggregate(), own[0] as string)?.n).toBe(55);
    for (const _ of range(5)) await w.add(own, { net: 7, age: 3 });
    expect(skillOf(await w.aggregate(), own[0] as string)).toMatchObject({ status: 'published', n: 56 });
  });
});

describe('H2: nobody can hide a published number', () => {
  const victim = id('victim');
  const catalog = catalogOf([victim, ...FILLERS]);

  async function published(oldest = 30) {
    const w = world(catalog);
    for (const i of range(40)) await w.add([victim, filler(i)], { used: i % 5 !== 0, age: oldest });
    expect(skillOf(await w.aggregate(), victim)).toMatchObject({ status: 'published', n: 40, keep: 0.8 });
    return w;
  }

  it('holds back 100 new installs from one network: the number does not move', async () => {
    const w = await published();
    for (const i of range(100)) await w.add([victim, filler(100 + i)], { net: 42, used: false, age: 3 });
    const skill = skillOf(await w.aggregate(), victim);
    expect(skill).toMatchObject({ status: 'published', n: 40, keep: 0.8 });
    expect(skill?.flags).toEqual(['concentration', 'burst']);
  });

  it('caps the same 100 installs once they are old, and lists the skill for review', async () => {
    const w = await published();
    for (const i of range(100)) await w.add([victim, filler(100 + i)], { net: 42, used: false });
    const out = await w.aggregate();
    // The cap comes from 40 + 2 installs, not from 140: 3 of the 100 count.
    expect(Math.ceil((40 + 2) / NET_CAP_DIVISOR)).toBe(3);
    expect(skillOf(out, victim)).toMatchObject({ status: 'published', n: 43, kept: 32 });
    expect(out.reviewCandidates.skills).toContainEqual(
      expect.objectContaining({ id: victim, topNet: '2026-Q4:42', topNetInstalls: 100, counted: 43 }),
    );
    // Only a moderator takes it further.
    w.moderate('net', '2026-Q4:42', 'exclude');
    expect(skillOf(await w.aggregate(), victim)).toMatchObject({ n: 40, keep: 0.8 });
  });

  it('lets 1,000 aged installs from one network count as no more than 3 against 40 honest ones', async () => {
    const w = await published();
    // Aged, so the burst hold-back does not apply; each setup differs, so the dedupe does not either.
    for (const i of range(1000))
      await w.add([victim, filler(i % 400), filler(400 + Math.floor(i / 400))], { net: 42, used: false });
    const skill = skillOf(await w.aggregate(), victim);
    expect(skill).toMatchObject({ status: 'published', n: 43, kept: 32 });
    expect(skill?.keep).toBeGreaterThan(0.74);
  });

  it('keeps the last published value when a burst would shrink the sample below the bar', async () => {
    const w = world(catalog);
    for (const i of range(15)) await w.add([victim, filler(i)]);
    for (const i of range(15)) await w.add([victim, filler(20 + i)], { age: 4 });
    const before = skillOf(await w.aggregate(), victim);
    expect(before).toMatchObject({ status: 'published', n: 30 });
    for (const i of range(60)) await w.add([victim, filler(100 + i)], { net: 42, used: false, age: 3 });
    for (const _ of range(2)) {
      expect(skillOf(await w.aggregate(), victim)).toMatchObject({
        status: 'published',
        n: 30,
        keep: before?.keep,
      });
    }
  });

  it('survives 40 submissions of 299 ids each from one IP: every skill stays published', async () => {
    const ids = range(300).map((i) => id(`many-${i}`));
    const w = world(catalogOf(ids));
    for (const u of range(120))
      await w.add(range(100).map((k) => ids[(u * 100 + k + Math.floor(u / 3)) % 300] as string));
    const count = async () => (await w.aggregate()).skills.filter((s) => s.status === 'published').length;
    expect(await count()).toBe(300);
    for (const k of range(40))
      await w.add(
        ids.filter((_, i) => i !== k),
        { net: 4242, age: 3 },
      );
    expect(await count()).toBe(300);
  });
});

describe('M5: 30 installs on 10 networks do not buy the top rank', () => {
  const honest = id('honest');
  const attacker = id('attacker');

  /** 100 honest installs at 80%, and 30 perfect ones of the attacker's skill spread over `nets` networks. */
  async function ranking(nets: number) {
    const w = world(catalogOf([honest, attacker, ...FILLERS]));
    for (const i of range(100)) await w.add([honest, filler(i)], { used: i % 5 !== 0 });
    for (const i of range(19)) await w.add([attacker, filler(120 + i)], { net: 100 + (i % nets), age: 10 });
    for (const i of range(11))
      await w.add([attacker, filler(150 + i)], { net: 100 + ((19 + i) % nets), age: 3 });
    const out = await w.aggregate();
    expect(skillOf(out, honest)).toMatchObject({ status: 'published', keepRank: 1 });
    expect(skillOf(out, attacker)).not.toHaveProperty('keepRank');
    return skillOf(out, attacker);
  }

  it('does not even publish it: each network counts for 2', async () => {
    expect(await ranking(10)).toMatchObject({ status: 'unlocking', n: 20 });
  });

  it('publishes it on more networks, still unranked', async () => {
    const skill = await ranking(30);
    expect(skill).toMatchObject({ status: 'published', n: 30, keep: 1 });
    expect(skill?.n).toBeLessThan(RANK_MIN_N);
  });
});

const siteFiles = (catalog: Catalog, aggregate: AggregateOutput, over: { maxFiles?: number } = {}) => {
  const warnings: string[] = [];
  const files = buildSiteFiles({
    catalog,
    bloom: new Uint8Array([1]),
    details: undefined,
    aggregate,
    config: DEFAULT_CONFIG,
    site: { env: 'production', site: 'https://s.invalid', api: 'https://a.invalid' },
    onWarning: (message) => warnings.push(message),
    ...over,
  });
  const badges = [...files.keys()].filter((p) => p.startsWith('public/badge/'));
  return { files, badges, warnings };
};

describe('H4: badges cannot stop publishing', () => {
  const ids = range(300).map((i) => id(`b${i}`));
  const catalog = catalogOf(ids);

  it('creates no badge for installs from fewer than 3 networks', async () => {
    const w = world(catalog);
    for (const k of range(5))
      await w.add(
        ids.filter((_, i) => i !== k),
        { net: 4242, age: 3 },
      );
    for (const i of range(5)) await w.add([ids[299] as string, ids[i] as string], { net: 4242 });
    const out = await w.aggregate();
    expect(out.badges).toEqual([]);
    expect(w.count('badges_ever')).toBe(0);
  });

  it('adds at most 200 new badges a run', async () => {
    const w = world(catalog);
    for (const k of range(6)) await w.add(ids.filter((_, i) => i !== k));
    const first = await w.aggregate();
    expect(first.newBadges).toHaveLength(MAX_NEW_BADGES);
    expect(first.warnings).toEqual(['badges: 100 new badges deferred (at most 200 a run)']);
    expect((await w.aggregate()).newBadges).toHaveLength(100);
    expect(w.count('badges_ever')).toBe(300);
  });

  it('drops the badge of an excluded skill until a moderator clears it', async () => {
    const skill = ids[0] as string;
    const w = world(catalog);
    for (const _ of range(6)) await w.add([skill]);
    const has = async () => (await w.aggregate()).badges.some((b) => b.skillId === skill);
    expect(await has()).toBe(true);
    w.moderate('skill', skill, 'exclude');
    expect(await has()).toBe(false);
    expect(siteFiles(catalog, await w.aggregate()).badges).toEqual([]);
    expect(w.count('badges_ever')).toBe(1);
    w.moderate('skill', skill, 'clear');
    expect(await has()).toBe(true);
  });

  it('leaves out the newest badges when over the file budget, and the dist check passes', async () => {
    const w = world(catalog);
    const out = await w.aggregate();
    // 16,000 recorded badges, the last 1,000 recorded today.
    out.badges = range(16_000).map((i) => {
      const skillId = `gh:fx-old/repo:s/${String(i).padStart(5, '0')}`;
      return { slug: slugForIdSync(skillId), skillId, firstDay: i < 15_000 ? day(30) : TODAY };
    });
    const { files, badges, warnings } = siteFiles(catalog, out);
    expect(warnings).toEqual([expect.stringMatching(/^badges: \d+ newest badges left out/)]);
    // None of today's: the newest give way first.
    const newest = new Set(out.badges.slice(15_000).map((b) => `public/badge/${b.slug}.svg`));
    expect(badges.some((path) => newest.has(path))).toBe(false);
    expect(badges.length).toBeGreaterThan(10_000);
    const pages = JSON.parse(files.get('src/generated/skill-pages.json') as string) as unknown[];
    const total = [...files.keys()].filter((p) => p.startsWith('public/')).length + pages.length;
    expect(total).toBeLessThanOrEqual(15_000);
    expect(countProblems(total, badges.length)).toEqual({ errors: [], warnings: [] });
  });

  it('keeps published skills without a rank at the end of mostKept', async () => {
    const w = world(catalog);
    for (const i of range(60)) await w.add([ids[0] as string, ids[1 + (i % 30)] as string]);
    for (const i of range(30)) await w.add([ids[100] as string, ids[101 + i] as string]);
    const board = JSON.parse(
      siteFiles(catalog, await w.aggregate()).files.get('src/generated/leaderboard.json') as string,
    ) as LeaderboardData;
    expect(board.mostKept.map((s) => [s.id, s.keepRank])).toEqual([
      [ids[0], 1],
      [ids[100], undefined],
    ]);
    expect(board.mostStarred.map((s) => s.id)).toEqual([ids[0]]);
    expect(board.gap.map((s) => s.id)).toEqual([ids[0]]);
  });
});

describe('the site states the bars the jobs apply', () => {
  it('uses the same numbers in the web copy', () => {
    expect([webCopy.RANK_MIN_N, webCopy.RANK_MIN_NETS, webCopy.BADGE_MIN_NETS]).toEqual([
      RANK_MIN_N,
      RANK_MIN_NETS,
      BADGE_MIN_NETS,
    ]);
    expect(webCopy.LEADERBOARD_NOTE).toContain(
      `from ${RANK_MIN_N} contributors on ${RANK_MIN_NETS}+ networks`,
    );
  });
});

describe('stored skills are [id, u, c, e, m] arrays', () => {
  // With the object form in the SQL, every published number would silently disappear.
  it('counts rows written by the API encoder, and the fixture helper writes the same form', async () => {
    const skill = id('arrays');
    const payload = buildPayload({
      client: 'cli/1.0.0',
      observedDays: 30,
      activeDays: 20,
      sources: 3,
      unmatched: 0,
      totals: { installed: 1, eligible: 1, used: 1 },
      skills: [{ id: skill, used: true, uses: 12, eligible: true, method: 'plugin' }],
    });
    const stored = packSkills(payload.skills);
    expect(stored).toBe(`[["${skill}",1,3,1,2]]`);
    for (const method of ['fp', 'lock', 'plugin'] as const) {
      const skills = [{ id: skill, u: 1 as const, c: 3 as const, e: 1 as const, m: method }];
      expect(storedSkills(skills)).toBe(packSkills(skills));
    }

    const w = world(catalogOf([skill]));
    const insert = w.db.prepare(
      `INSERT INTO snapshots VALUES (?, ?, ?, ?, 0, 'cli/1.0', 3, 30, 20, ?, 1, 1, 1, 0, ?, ?, 1)`,
    );
    for (const i of range(30)) insert.run(`a${i}`, i, day(30), day(1), i, `sig${i}`, stored);
    const out = await w.aggregate();
    expect(skillOf(out, skill)).toMatchObject({ status: 'published', n: 30, kept: 30, heavy: 1 });
  });
});
