import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type BadgesIndex,
  bloomHasSync,
  type Catalog,
  isValidSkillId,
  type LeaderboardData,
  namesShardPath,
  parseBloom,
  type SiteDistribution,
  type SiteStats,
  type SkillPageData,
  type SkillPublicStats,
  type SkillsShard,
  skillsShardPathSync,
  slugForIdSync,
} from '@keeprate/protocol';
import { Resvg } from '@resvg/resvg-js';
import * as fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FIXTURE_RETIRED_SLUG, fixtureAggregate, fixtureRoles } from '../src/aggregate/fixture';
import { parseCatalog } from '../src/catalog/fetch-live';
import type { CatalogDetails } from '../src/catalog/types';
import { badgeSvg, badgeValue } from '../src/sitedata/badges';
import { buildSiteFiles, MAX_SKILL_PAGES, type SiteFiles } from '../src/sitedata/build';
import {
  FIXTURE_NOW,
  FIXTURE_REPOS,
  FIXTURE_SIZE,
  fixtureCatalog,
  HOSTILE_SKILLS,
  useFixtureCatalog,
} from '../src/sitedata/fixture-catalog';
import { DEFAULT_CONFIG, loadConfig, main } from '../src/sitedata/run';
import { escapeXml, sanitizeDescription } from '../src/sitedata/text';

const { catalog, details } = fixtureCatalog();
const SITE = {
  env: 'production' as const,
  site: 'https://example.invalid',
  api: 'https://api.example.invalid',
};
// Control, bidi and zero-width characters: none may survive generation.
const UNSAFE = /[\p{Cc}\p{Bidi_Control}\u200b-\u200f]/u;

let files: SiteFiles;
let aggregate: Awaited<ReturnType<typeof fixtureAggregate>>;
const read = <T>(path: string): T => {
  const content = files.get(path);
  if (typeof content !== 'string') throw new Error(`missing ${path}`);
  return JSON.parse(content) as T;
};
const paths = (prefix: string) => [...files.keys()].filter((p) => p.startsWith(prefix)).sort();
const build = (cat: Catalog = catalog, det: CatalogDetails = details) =>
  buildSiteFiles({
    catalog: cat,
    bloom: new Uint8Array([1]),
    details: det,
    aggregate,
    config: DEFAULT_CONFIG,
    site: SITE,
  });

beforeAll(async () => {
  aggregate = await fixtureAggregate(catalog);
  files = build();
});

/** Parsed by resvg's XML parser, which rejects anything that is not well formed. */
function assertXml(svg: string): void {
  expect(() => new Resvg(svg, { font: { loadSystemFonts: false } })).not.toThrow();
}

const STAT_KEYS = ['id', 'slug', 'name', 'repo', 'path', 'stars', 'license', 'status', 'n'];
const PUBLISHED_KEYS = ['keep', 'wilsonLower', 'wilsonUpper', 'heavy', 'netsOk'];
/** All three or none: none for a published skill below the ranking bar. */
const RANK_KEYS = ['keepRank', 'starsRank', 'gap'];

function assertStats(skill: SkillPublicStats, extra: string[] = []): void {
  const published = skill.status === 'published';
  const allowed = [
    ...STAT_KEYS,
    ...extra,
    ...(published ? [...PUBLISHED_KEYS, ...RANK_KEYS] : []),
    // Network count: only for the meter of an unlocking skill.
    ...(skill.status === 'unlocking' ? ['nets'] : []),
  ];
  for (const key of Object.keys(skill)) expect(allowed, `${skill.id} has "${key}"`).toContain(key);
  expect(isValidSkillId(skill.id)).toBe(true);
  expect(skill.slug).toBe(slugForIdSync(skill.id));
  expect(skill.name.length).toBeGreaterThan(0);
  expect(Array.from(skill.name).length).toBeLessThanOrEqual(64);
  expect(skill.name).not.toMatch(UNSAFE);
  expect(Number.isInteger(skill.stars)).toBe(true);
  expect(['published', 'unlocking', 'collecting', 'under_review']).toContain(skill.status);
  expect(skill.n !== undefined).toBe(published || skill.status === 'unlocking');
  if (published) {
    for (const key of PUBLISHED_KEYS) expect(skill).toHaveProperty(key);
    expect(skill.wilsonLower).toBeLessThanOrEqual(skill.keep as number);
    expect(skill.wilsonUpper).toBeGreaterThanOrEqual(skill.keep as number);
    if (skill.keepRank === undefined) {
      for (const key of RANK_KEYS) expect(skill).not.toHaveProperty(key);
    } else {
      expect(skill.n).toBeGreaterThanOrEqual(50);
      expect(skill.gap).toBe((skill.starsRank as number) - skill.keepRank);
    }
  }
}

describe('fixture data', () => {
  it('is a deterministic synthetic catalog with hostile names', () => {
    expect(fixtureCatalog()).toEqual({ catalog, details });
    expect(catalog.entries).toHaveLength(FIXTURE_SIZE);
    expect(new Set(catalog.entries.map((e) => e.r)).size).toBe(FIXTURE_REPOS);
    expect(catalog.entries.every((e) => e.r.startsWith('fx-'))).toBe(true);
    expect(parseCatalog(Buffer.from(JSON.stringify(catalog)))).toBeDefined();
    expect(new Set(catalog.entries.map((e) => slugForIdSync(e.id))).size).toBe(FIXTURE_SIZE);
    const names = catalog.entries.map((e) => e.n);
    for (const [, name] of HOSTILE_SKILLS) expect(names).toContain(name);
  });

  it('gives each role its status', async () => {
    const roles = fixtureRoles(catalog);
    const status = (id: string) => aggregate.skills.find((s) => s.id === id)?.status;
    for (const id of roles.published) expect(status(id)).toBe('published');
    // Anomalies never change a status: the concentrated skill is capped, the burst one waits.
    expect(status(roles.concentrated)).toBe('published');
    expect(status(roles.burst)).toBe('unlocking');
    expect(status(roles.flagged)).toBe('under_review');
    expect(status(roles.excluded)).toBeUndefined();
    expect(roles.unlocking.filter((id) => status(id) === 'unlocking').length).toBeGreaterThan(40);
    expect(aggregate.generatedAt).toBe(FIXTURE_NOW.toISOString());
  });

  it('never overwrites a real catalog, nor uses it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kr-fx-'));
    try {
      useFixtureCatalog(dir);
      expect(parseBloom(readFileSync(join(dir, 'catalog-ids.bloom')))).toBeDefined();
      const real = { ...catalog, entries: [{ ...catalog.entries[0], id: 'gh:o/r:s', r: 'o/r', p: 's' }] };
      writeFileSync(join(dir, 'catalog.json'), JSON.stringify(real));
      // The real files stay, and the fixture run still gets the fictional catalog.
      expect(useFixtureCatalog(dir).catalog.entries).toHaveLength(FIXTURE_SIZE);
      expect(JSON.parse(readFileSync(join(dir, 'catalog.json'), 'utf8')).entries).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('generated data', () => {
  it('writes counters that match the skills', () => {
    const stats = read<SiteStats>('public/data/v1/stats.json');
    const count = (status: string) => aggregate.skills.filter((s) => s.status === status).length;
    expect(stats).toEqual({
      schema: 1,
      generatedAt: aggregate.generatedAt,
      contributors: aggregate.contributors,
      activeContributors: aggregate.activeContributors,
      skillsTracked: FIXTURE_SIZE,
      skillsPublished: count('published'),
      skillsUnlocking: count('unlocking'),
    });
    expect(read<SiteDistribution>('public/data/v1/distribution.json')).toEqual(aggregate.distribution);
    expect(read('public/data/v1/config.json')).toEqual(DEFAULT_CONFIG);
    expect(read('src/generated/site.json')).toEqual({ ...SITE, generatedAt: aggregate.generatedAt });
  });

  it('serves the catalog with sanitised names', () => {
    const served = read<Catalog>('public/data/v1/catalog.json');
    expect(served.entries).toHaveLength(FIXTURE_SIZE);
    for (const entry of served.entries) expect(entry.n).not.toMatch(UNSAFE);
    expect(served.locks).toEqual(catalog.locks);
  });

  it('lists every skill in the shard of its id, with no keep fields unless published', () => {
    const seen: string[] = [];
    for (const path of paths('public/data/v1/skills/')) {
      expect(path).toMatch(/skills\/[0-9a-f]{2}\.json$/);
      const shard = read<SkillsShard>(path);
      expect(Object.keys(shard).length).toBeGreaterThan(0);
      for (const [id, skill] of Object.entries(shard)) {
        expect(path.endsWith(skillsShardPathSync(id))).toBe(true);
        expect(skill.id).toBe(id);
        assertStats(skill);
        seen.push(id);
      }
    }
    expect(seen.sort()).toEqual(catalog.entries.map((e) => e.id).sort());
  });

  it('maps fp8 to names and leaves out both sides of a collision', () => {
    const [a, b, c] = catalog.entries;
    if (!a || !b || !c) throw new Error('fixture too small');
    const twin = { ...b, fp: `${a.fp.slice(0, 16)}${'0'.repeat(16)}` };
    const third = { ...c, fp: a.fp };
    for (const entries of [
      [a, twin],
      [a, twin, third],
    ]) {
      const out = build({ ...catalog, entries });
      const names = [...out].filter(([p]) => p.includes('/names/')).map(([, v]) => JSON.parse(v as string));
      expect(Object.assign({}, ...names)).toEqual({});
    }
    let total = 0;
    for (const path of paths('public/data/v1/names/')) {
      for (const [fp8, name] of Object.entries(read<Record<string, string>>(path))) {
        expect(path.endsWith(namesShardPath(fp8))).toBe(true);
        expect(name).not.toMatch(UNSAFE);
        total += 1;
      }
    }
    expect(total).toBe(FIXTURE_SIZE);
  });

  it('writes a badge per recorded slug, shields only for published skills, and a matching index', () => {
    const badges = paths('public/badge/').map((p) => p.slice('public/badge/'.length, -'.svg'.length));
    expect(badges).toEqual(aggregate.badges.map((b) => b.slug).sort());
    const index = read<BadgesIndex>('public/data/v1/badges-index.json');
    expect(index.map((b) => b.slug).sort()).toEqual(badges);
    for (const entry of index) expect(Object.keys(entry).sort()).toEqual(['name', 'repo', 'slug']);
    expect(files.get(`public/badge/${FIXTURE_RETIRED_SLUG}.svg`)).toContain('collecting data');
    expect(index.find((b) => b.slug === FIXTURE_RETIRED_SLUG)).toEqual({
      slug: FIXTURE_RETIRED_SLUG,
      name: 'gone-skill',
      repo: 'fx-retired/old-skills',
    });
    const published = aggregate.skills
      .filter((s) => s.status === 'published')
      .map((s) => slugForIdSync(s.id));
    expect(paths('public/shields/')).toEqual(published.map((s) => `public/shields/${s}.json`).sort());
    expect(read(paths('public/shields/')[0] as string)).toMatchObject({
      schemaVersion: 1,
      label: 'keep rate',
      message: expect.stringMatching(/^\d{1,3}%$/),
      color: expect.stringMatching(/^#[0-9a-f]{6}$/),
    });
    for (const path of paths('public/badge/')) {
      const svg = files.get(path) as string;
      expect(svg).not.toContain('<script');
      expect(svg).not.toContain('<img');
      assertXml(svg);
    }
  });

  it('writes leaderboard tables in their three orders', () => {
    const board = read<LeaderboardData>('src/generated/leaderboard.json');
    const published = aggregate.skills.filter((s) => s.status === 'published').length;
    const ranked = aggregate.skills.filter((s) => s.keepRank !== undefined).length;
    expect(ranked).toBeGreaterThan(0);
    expect(ranked).toBeLessThan(published);
    // mostKept: the ranked ones in order, then "published, not yet ranked". The other lists: ranked only.
    expect(board.mostKept).toHaveLength(published);
    for (const list of [board.mostStarred, board.gap]) expect(list).toHaveLength(ranked);
    for (const list of [board.mostKept, board.mostStarred, board.gap])
      for (const skill of list) assertStats(skill);
    expect(board.mostKept.map((s) => s.keepRank)).toEqual(
      board.mostKept.map((_, i) => (i < ranked ? i + 1 : undefined)),
    );
    const lower = board.mostKept.slice(ranked).map((s) => s.wilsonLower as number);
    expect(lower).toEqual([...lower].sort((a, b) => b - a));
    const stars = board.mostStarred.map((s) => s.stars);
    expect(stars).toEqual([...stars].sort((a, b) => b - a));
    const gaps = board.gap.map((s) => s.gap as number);
    expect(gaps).toEqual([...gaps].sort((a, b) => b - a));
    expect(board.unlocking.length).toBeGreaterThan(0);
    for (const skill of board.unlocking) {
      assertStats(skill);
      expect(skill.status).toBe('unlocking');
    }
  });

  it('writes skill pages, published first, with safe descriptions', () => {
    const pages = read<SkillPageData[]>('src/generated/skill-pages.json');
    const published = read<LeaderboardData>('src/generated/leaderboard.json').mostKept;
    expect(pages.length).toBe(Math.min(FIXTURE_SIZE, MAX_SKILL_PAGES));
    expect(pages.slice(0, published.length).map((p) => p.id)).toEqual(published.map((p) => p.id));
    for (const page of pages) {
      assertStats(page, page.status === 'published' ? ['description', 'trend'] : ['description']);
      expect(page.description ?? '').not.toMatch(UNSAFE);
      expect(Array.from(page.description ?? '').length).toBeLessThanOrEqual(300);
    }
  });

  it('caps skill pages at 2,000 and fills them with the most starred', () => {
    const entries = Array.from({ length: 2100 }, (_, i) => ({
      id: `gh:fx-big/repo:skills/s${i}`,
      n: `s${i}`,
      fp: i.toString(16).padStart(32, '0'),
      r: 'fx-big/repo',
      p: `skills/s${i}`,
      st: i,
    }));
    const out = build({ ...catalog, entries }, { ...details, entries: {} });
    const pages = JSON.parse(out.get('src/generated/skill-pages.json') as string) as SkillPageData[];
    expect(pages).toHaveLength(MAX_SKILL_PAGES);
    expect(Math.min(...pages.map((p) => p.stars))).toBe(100);
  });
});

describe('badges and text', () => {
  it('describes each status', () => {
    expect(badgeValue({ status: 'published', keep: 0.624 })).toEqual({ message: '62%', color: '#0f7b3e' });
    expect(badgeValue({ status: 'published', keep: 0.2 }).color).toBe('#46607a');
    expect(badgeValue({ status: 'unlocking', n: 14 }).message).toBe('unlocking 14/25');
    expect(badgeValue({ status: 'collecting' }).message).toBe('collecting data');
    expect(badgeValue({ status: 'under_review' }).message).toBe('under review');
    const svg = badgeSvg('a-skill', badgeValue({ status: 'published', keep: 0.62 }));
    expect(svg).toContain('<title>keep rate: 62% (a-skill)</title>');
    expect(svg).toContain('role="img"');
  });

  it('stays well-formed XML for any skill name', async () => {
    // The parser used here does reject broken markup.
    expect(() => new Resvg('<svg xmlns="http://www.w3.org/2000/svg"><title><b></title></svg>')).toThrow();
    for (const [, name] of HOSTILE_SKILLS) {
      const svg = badgeSvg(name, badgeValue({ status: 'collecting' }));
      expect(svg).not.toContain('<script');
      assertXml(svg);
    }
    await fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 80 }), (name) => {
        const svg = badgeSvg(name, badgeValue({ status: 'unlocking', n: 7 }));
        expect(svg).not.toContain('<script');
        assertXml(svg);
      }),
    );
  });

  it('escapes XML and removes characters XML forbids', () => {
    expect(escapeXml(`<a b="c" d='e'>&\u0000\ufffe\ud800`)).toBe(
      '&lt;a b=&quot;c&quot; d=&#39;e&#39;&gt;&amp;???',
    );
  });

  it('sanitises descriptions to one safe line of at most 300 code points', async () => {
    expect(sanitizeDescription('  a\r\nb\t\u001b[31mred\u001b[0m\u001b]0;t\u0007 \u202ex\u200b ')).toBe(
      'a b red x',
    );
    expect(sanitizeDescription('e\u0301\u0301\u0301\u0301')).toBe('\u00e9\u0301\u0301');
    await fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 500 }), (text) => {
        const clean = sanitizeDescription(text);
        expect(clean).not.toMatch(UNSAFE);
        expect(Array.from(clean).length).toBeLessThanOrEqual(300);
      }),
    );
  });
});

describe('config override', () => {
  it('merges valid fields and sanitises the message', () => {
    expect(loadConfig(undefined)).toEqual(DEFAULT_CONFIG);
    expect(loadConfig('{"submissionsPaused":true,"powBits":22,"message":"Back soon\\u001b[31m"}')).toEqual({
      ...DEFAULT_CONFIG,
      submissionsPaused: true,
      powBits: 22,
      message: 'Back soon',
    });
  });

  it.each(['nope', '[]', '{"powBits":29}', '{"apiOrigin":"x"}', '{"minClientVersion":"1"}', '{"schema":2}'])(
    'rejects %s',
    (override) => {
      expect(() => loadConfig(override)).toThrow(/KR_CONFIG_JSON/);
    },
  );
});

describe('sitedata command', () => {
  let dir: string;
  const deps = () => ({
    catalogDir: join(dir, 'catalog'),
    aggregateFile: join(dir, 'aggregate.json'),
    webDir: join(dir, 'web'),
  });
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'kr-site-'));
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('writes everything with --fixture, replacing stale files, then rebuilds from aggregate.json', async () => {
    await main(['--fixture'], { KR_ENV: 'staging' }, deps());
    const stale = join(dir, 'web', 'public', 'badge', 'stale.svg');
    writeFileSync(stale, 'old');
    await main([], { KR_ENV: 'staging' }, deps());
    expect(existsSync(stale)).toBe(false);
    const site = JSON.parse(readFileSync(join(dir, 'web', 'src', 'generated', 'site.json'), 'utf8'));
    expect(site.env).toBe('staging');
    expect(site.site).toContain('staging.');
    expect(readdirSync(join(dir, 'web', 'public', 'data', 'v1'))).toEqual(
      expect.arrayContaining([
        'catalog.json',
        'catalog-ids.bloom',
        'config.json',
        'stats.json',
        'names',
        'skills',
      ]),
    );
    const bloom = parseBloom(readFileSync(join(dir, 'web', 'public', 'data', 'v1', 'catalog-ids.bloom')));
    expect(bloom && bloomHasSync(bloom, catalog.entries[0]?.id as string)).toBe(true);
  });

  it('rebuilds a missing bloom filter', async () => {
    rmSync(join(dir, 'catalog', 'catalog-ids.bloom'));
    await main([], {}, deps());
    expect(
      parseBloom(readFileSync(join(dir, 'web', 'public', 'data', 'v1', 'catalog-ids.bloom'))),
    ).toBeDefined();
  });

  it('refuses to run without an aggregate', async () => {
    rmSync(join(dir, 'aggregate.json'));
    await expect(main([], {}, deps())).rejects.toThrow(/aggregate/);
  });
});
