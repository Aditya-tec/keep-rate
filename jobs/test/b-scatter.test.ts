// The P1 page extras of sitedata and aggregate: the stars-vs-kept geometry, the weekly trend and the
// "unlocking" progress.
import type {
  LeaderboardData,
  ScatterData,
  ScatterPlot,
  SkillPageData,
  SkillPublicStats,
  SkillsShard,
} from '@keeprate/protocol';
import * as fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { TREND_MIN_WEEKS, TREND_WEEKS, trendFor } from '../src/aggregate/compute';
import { fixtureAggregate } from '../src/aggregate/fixture';
import { loadAggregateRows } from '../src/aggregate/queries';
import { openMemoryDb, sqliteQuery } from '../src/aggregate/sqlite';
import { buildSiteFiles, type SiteFiles } from '../src/sitedata/build';
import { fixtureCatalog } from '../src/sitedata/fixture-catalog';
import { DEFAULT_CONFIG } from '../src/sitedata/run';
import {
  FULL_LAYOUT,
  MAX_SCATTER_POINTS,
  plottedSkills,
  rankedSkills,
  scatterData,
  scatterPlot,
  starLabel,
  TEASER_LAYOUT,
} from '../src/sitedata/scatter';

function skill(i: number, over: Partial<SkillPublicStats> = {}): SkillPublicStats {
  return {
    id: `gh:o/r:s${i}`,
    slug: `o/r/s${i}-aaaaaa`,
    name: `skill-${i}`,
    repo: 'o/r',
    path: `s${i}`,
    stars: 100,
    status: 'published',
    n: 60,
    keep: 0.5,
    wilsonLower: 0.4,
    wilsonUpper: 0.6,
    keepRank: i + 1,
    starsRank: i + 1,
    gap: 0,
    ...over,
  };
}

/** The box a label occupies, with the estimate the placement uses. */
function labelBox(label: ScatterPlot['labels'][number], size: number) {
  const width = Array.from(label.text).length * size * 0.62;
  const x0 =
    label.anchor === 'start' ? label.x : label.anchor === 'end' ? label.x - width : label.x - width / 2;
  return { x0, x1: x0 + width, y0: label.y - size * 0.8, y1: label.y + size * 0.2 };
}

describe('scatter geometry', () => {
  const plot = scatterPlot(
    [
      skill(0, { stars: 1, wilsonLower: 0, wilsonUpper: 0.5 }),
      skill(1, { stars: 100, wilsonLower: 0.5, wilsonUpper: 1 }),
      skill(2, { stars: 10_000, wilsonLower: 1, wilsonUpper: 1 }),
    ],
    FULL_LAYOUT,
  );

  it('puts stars on a log scale across whole decades', () => {
    const { area } = plot;
    const middle = Math.round(((area.x0 + area.x1) / 2) * 10) / 10;
    expect(plot.points.map((p) => p.x)).toEqual([area.x0, middle, area.x1]);
    expect(plot.xTicks.map((t) => t.label)).toEqual(['1', '10', '100', '1k', '10k']);
    expect(plot.xTicks[2]?.x).toBe(middle);
  });

  it('puts the lower bound up, from 0 to 100%, with the upper bound above it', () => {
    const { area } = plot;
    const half = (area.y0 + area.y1) / 2;
    expect(plot.points.map((p) => p.y)).toEqual([area.y1, half, area.y0]);
    expect(plot.points.map((p) => p.top)).toEqual([half, area.y0, area.y0]);
    expect(plot.yTicks.map((t) => [t.label, t.y])).toEqual([
      ['0%', area.y1],
      ['25%', area.y1 - (area.y1 - area.y0) / 4],
      ['50%', half],
      ['75%', area.y0 + (area.y1 - area.y0) / 4],
      ['100%', area.y0],
    ]);
  });

  it('handles no data, no stars and one decade', () => {
    expect(scatterPlot([], FULL_LAYOUT).xTicks.map((t) => t.label)).toEqual(['1', '10']);
    const none = scatterPlot([skill(0, { stars: 0 })], TEASER_LAYOUT);
    expect(none.points[0]?.x).toBe(none.area.x0);
    expect([starLabel(5), starLabel(20_000), starLabel(1_000_000)]).toEqual(['5', '20k', '1M']);
  });

  it('names the biggest gaps of both directions, and only those', () => {
    const skills = [
      skill(0, { stars: 10, gap: 30, wilsonLower: 0.9 }),
      skill(1, { stars: 100_000, gap: -40, wilsonLower: 0.1 }),
      skill(2, { stars: 1000, gap: 1, wilsonLower: 0.5 }),
      skill(3, { stars: 100, gap: 0, wilsonLower: 0.5 }),
    ];
    const one = scatterPlot(skills, { ...FULL_LAYOUT, labels: 1 });
    expect(one.labels.map((l) => [l.point, l.text])).toEqual([
      [1, 'skill-1'],
      [0, 'skill-0'],
    ]);
    expect(scatterPlot(skills, FULL_LAYOUT).labels.map((l) => l.point)).toEqual([1, 0, 2]);
    expect(scatterPlot(skills, TEASER_LAYOUT).labels).toEqual([]);
    expect(scatterPlot([skill(0, { name: 'x'.repeat(64), gap: 5 })], FULL_LAYOUT).labels[0]?.text).toBe(
      `${'x'.repeat(21)}…`,
    );
  });

  it('never lets two names overlap or leave the plot', async () => {
    const point = fc.record({
      stars: fc.integer({ min: 0, max: 200_000 }),
      lower: fc.double({ min: 0, max: 1, noNaN: true }),
      gap: fc.integer({ min: -50, max: 50 }),
      name: fc.string({ minLength: 1, maxLength: 64 }),
    });
    // Once found by this property (seed 801251076): the name above a dot reached into the one beside its
    // neighbour, because the box that was checked ended higher than the text's descenders.
    const touching = [
      { stars: 0, lower: 0.07217741935483886, gap: 1, name: ' ' },
      { stars: 1001, lower: 0, gap: 0, name: ' ' },
      { stars: 2, lower: 0, gap: 1, name: '        ' },
    ];
    await fc.assert(
      fc.property(fc.array(point, { maxLength: 40 }), (input) => {
        const skills = input.map((p, i) =>
          skill(i, { stars: p.stars, wilsonLower: p.lower, wilsonUpper: 1, gap: p.gap, name: p.name }),
        );
        const { labels, area, width, points } = scatterPlot(skills, FULL_LAYOUT);
        expect(points).toHaveLength(skills.length);
        for (const p of points) {
          expect(p.x).toBeGreaterThanOrEqual(area.x0);
          expect(p.x).toBeLessThanOrEqual(area.x1);
          expect(p.y).toBeGreaterThanOrEqual(area.y0);
          expect(p.y).toBeLessThanOrEqual(area.y1);
        }
        expect(labels.length).toBeLessThanOrEqual(2 * FULL_LAYOUT.labels);
        const boxes = labels.map((l) => labelBox(l, FULL_LAYOUT.fontSize));
        for (const [i, a] of boxes.entries()) {
          expect(a.x0).toBeGreaterThanOrEqual(area.x0 - 0.2);
          expect(a.x1).toBeLessThanOrEqual(width);
          for (const b of boxes.slice(i + 1)) {
            const over = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 0.2;
            expect(over && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 0.2).toBe(false);
          }
        }
      }),
      { examples: [[touching]] },
    );
  });

  it('draws published and ranked skills only, the largest samples when there are too many', () => {
    const others = [
      skill(1, { keepRank: undefined as never }),
      skill(2, { status: 'unlocking' }),
      skill(3, { status: 'under_review' }),
    ];
    expect(rankedSkills([skill(4), ...others, skill(0)]).map((s) => s.keepRank)).toEqual([1, 5]);
    const many = Array.from({ length: MAX_SCATTER_POINTS + 5 }, (_, i) => skill(i, { n: 1000 - i }));
    expect(plottedSkills(many).map((s) => s.keepRank)).toEqual(
      many.slice(0, MAX_SCATTER_POINTS).map((s) => s.keepRank),
    );
    const data = scatterData(many, 'now');
    expect([data.ranked, data.skills.length, data.full.points.length, data.teaser.points.length]).toEqual([
      MAX_SCATTER_POINTS + 5,
      MAX_SCATTER_POINTS,
      MAX_SCATTER_POINTS,
      MAX_SCATTER_POINTS,
    ]);
  });
});

describe('weekly trend', () => {
  const week = (iso_week: string, n = 40, kept = 20) => ({ skill_id: 'a', iso_week, n, kept });
  const current = { week: '2026-W52', n: 50, kept: 40 };

  it('needs three published weeks, this one included', () => {
    expect(TREND_MIN_WEEKS).toBe(3);
    expect(trendFor([], current)).toBeUndefined();
    expect(trendFor([week('2026-W51')], current)).toBeUndefined();
    expect(trendFor([week('2026-W51'), week('2026-W49', 30, 3)], current)).toEqual([
      { week: '2026-W49', keep: 0.1, n: 30 },
      { week: '2026-W51', keep: 0.5, n: 40 },
      { week: '2026-W52', keep: 0.8, n: 50 },
    ]);
  });

  it('takes published weeks before this one only, and at most twelve weeks', () => {
    const ignored = [week('2026-W52'), week('2026-W53'), week('2026-W50', 24), week('2026-W49', 40, 41)];
    expect(trendFor([...ignored, week('2026-W51')], current)).toBeUndefined();
    const long = Array.from({ length: 20 }, (_, i) => week(`2026-W${String(30 + i).padStart(2, '0')}`));
    const trend = trendFor(long, current);
    expect(trend).toHaveLength(TREND_WEEKS);
    expect(trend?.[0]?.week).toBe('2026-W39');
    expect(trend?.at(-1)?.week).toBe('2026-W52');
  });

  it('reads the last twelve weeks of aggregates_weekly', async () => {
    const db = openMemoryDb();
    db.exec(`INSERT INTO aggregates_weekly VALUES ('2026-W41','a',40,4), ('2026-W40','a',40,4),
             ('2026-W52','b',40,4), ('2026-W51','a',40,4)`);
    const rows = await loadAggregateRows(sqliteQuery(db), '2026-12-24', []);
    expect(rows.history?.map((r) => [r.skill_id, r.iso_week])).toEqual([
      ['a', '2026-W41'],
      ['a', '2026-W51'],
      ['b', '2026-W52'],
    ]);
  });
});

describe('site data', () => {
  let files: SiteFiles;
  const read = <T>(path: string): T => JSON.parse(files.get(path) as string) as T;
  let aggregate: Awaited<ReturnType<typeof fixtureAggregate>>;

  beforeAll(async () => {
    const { catalog, details } = fixtureCatalog();
    aggregate = await fixtureAggregate(catalog);
    files = buildSiteFiles({
      catalog,
      details,
      bloom: new Uint8Array(),
      aggregate,
      config: DEFAULT_CONFIG,
      site: { env: 'production', site: 'https://site.example', api: 'https://api.example' },
    });
  });

  it('writes the chart data for exactly the ranked skills of the leaderboard', () => {
    const data = read<ScatterData>('src/generated/scatter.json');
    const board = read<LeaderboardData>('src/generated/leaderboard.json');
    const ranked = board.mostKept.filter((s) => s.keepRank !== undefined);
    expect(data.schema).toBe(1);
    expect(data.ranked).toBe(ranked.length);
    expect(data.skills).toEqual(ranked);
    expect(data.full.points).toHaveLength(ranked.length);
    expect(data.teaser.points).toHaveLength(ranked.length);
    expect(data.full.labels.length).toBeGreaterThan(0);
  });

  it('gives skill pages a trend where there are enough weeks, and shards none', () => {
    const pages = read<SkillPageData[]>('src/generated/skill-pages.json');
    const withTrend = pages.filter((p) => p.trend);
    const published = pages.filter((p) => p.status === 'published');
    expect(withTrend.length).toBeGreaterThan(30);
    // Some fixture skills have only one past week.
    expect(withTrend.length).toBeLessThan(published.length);
    for (const page of withTrend) {
      expect(page.status).toBe('published');
      expect(page.trend?.length).toBeGreaterThanOrEqual(3);
      expect(page.trend?.at(-1)).toMatchObject({ week: aggregate.isoWeek, n: page.n });
      for (const w of page.trend ?? []) expect(Object.keys(w).sort()).toEqual(['keep', 'n', 'week']);
    }
    for (const [path, content] of files) {
      if (!path.startsWith('public/data/v1/skills/')) continue;
      for (const entry of Object.values(JSON.parse(content as string) as SkillsShard)) {
        expect(entry).not.toHaveProperty('trend');
      }
    }
  });

  it('shows both requirements of unlocking skills, counts only, closest first', () => {
    const { unlocking } = read<LeaderboardData>('src/generated/leaderboard.json');
    const closeness = unlocking.map((s) => Math.min((s.n as number) / 25, (s.nets as number) / 10));
    expect(closeness).toEqual([...closeness].sort((a, b) => b - a));
    for (const s of unlocking) {
      expect(s.nets).toBeGreaterThan(0);
      expect(s.nets).toBeLessThanOrEqual(10);
      expect(s).not.toHaveProperty('keep');
    }
    const pages = read<SkillPageData[]>('src/generated/skill-pages.json');
    for (const page of pages) expect(page.nets !== undefined).toBe(page.status === 'unlocking');
  });

  it('sorts by the requirement that is further off', () => {
    const { catalog, details } = fixtureCatalog();
    const [a, b, c] = catalog.entries.map((e) => e.id) as [string, string, string];
    const out = buildSiteFiles({
      catalog,
      details,
      bloom: new Uint8Array(),
      aggregate: {
        ...aggregate,
        badges: [],
        skills: [
          { id: a, status: 'unlocking', n: 20, nets: 3 },
          { id: b, status: 'unlocking', n: 12, nets: 12 },
          { id: c, status: 'unlocking', n: 24, nets: 7 },
        ],
      },
      config: DEFAULT_CONFIG,
      site: { env: 'production', site: 'https://site.example', api: 'https://api.example' },
    });
    const board = JSON.parse(out.get('src/generated/leaderboard.json') as string) as LeaderboardData;
    expect(board.unlocking.map((s) => [s.id, s.nets])).toEqual([
      [c, 7],
      [b, 10],
      [a, 3],
    ]);
  });
});
