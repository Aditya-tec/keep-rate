// Regression tests for the adversarial review (ADR-022), catalog side: H3 (canonical hijack), M3 (size
// denial) and L1 (plugin-key squatting).
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildBloom, type Catalog, fingerprintSync } from '@keeprate/protocol';
import { describe, expect, it } from 'vitest';
import {
  buildCatalog,
  CATALOG_MAX_BYTES,
  DISCOVERED_REPO_MAX_SKILLS,
  sanityFailures,
} from '../src/catalog/build';
import { main } from '../src/catalog/run';
import { sanitizeDescription } from '../src/catalog/sanitize';
import type { CrawledRepo, PluginRef, RepoRole } from '../src/catalog/types';
import { sanitizeDescription as sanitizePageDescription } from '../src/sitedata/text';
import {
  FIXTURE_NOW,
  fakeFetch,
  githubHandler,
  type Handler,
  noSleep,
  originsFile,
  publicKeysFile,
  signedData,
  siteHandler,
  tempDir,
  type World,
  type WorldRepo,
  writeAll,
} from './fixtures/a/helpers';

// The signed live data of these tests carries the same time.
const WHEN = FIXTURE_NOW.toISOString();
const NAME = 'frontend-design';
const DESC = 'Create distinctive, production-grade frontend interfaces.';

interface Over {
  role?: RepoRole;
  stars?: number;
  createdAt?: string;
  listed?: boolean;
  marketplace?: boolean;
  sha?: string;
  firstSeen?: string;
}

/** A crawled repository; each skill is [path, name, description]. */
function repo(name: string, skills: [string, string, string][], over: Over = {}): CrawledRepo {
  return {
    meta: {
      repo: name,
      stars: over.stars ?? 1,
      createdAt: over.createdAt ?? '2025',
      defaultBranch: 'main',
      fork: false,
    },
    role: over.role ?? 'other',
    ...(over.listed ? { listed: true } : {}),
    ...(over.marketplace ? { marketplace: true } : {}),
    skills: skills.map(([path, skillName, description]) => ({
      id: `gh:${name}:${path}`,
      repo: name,
      path,
      name: skillName,
      folder: path.split('/').at(-1) as string,
      fp: fingerprintSync(skillName, description),
      description,
      sha: over.sha ?? `sha-of-${name}`,
      ...(over.firstSeen ? { firstSeen: over.firstSeen } : {}),
    })),
  };
}

const skill: [string, string, string] = ['skills/frontend-design', NAME, DESC];
const GENUINE = 'gh:goodorg/design-skills:skills/frontend-design';
const COPY = 'gh:mallory/dotfiles:skills/frontend-design';
const PLUGIN_KEY = `goodorg/design-skills|design|${NAME}`;
const ref: PluginRef & { byFolder: boolean } = {
  marketplace: 'goodorg/design-skills',
  plugin: 'design',
  skill: NAME,
  skillId: GENUINE,
  byFolder: false,
};

describe('H3: a copy cannot take over a skill', () => {
  const genuine = repo('goodorg/design-skills', [skill], { stars: 9000, createdAt: '2025-10-01' });
  const old = repo('mallory/dotfiles', [skill], { stars: 20, createdAt: '2014-03-01' });

  it('keeps plugin and lock keys in the repository they name, whatever the age of a copy', () => {
    const { catalog, canonical } = buildCatalog({ repos: [genuine, old], pluginRefs: [ref] }, WHEN);
    expect(catalog.plugins).toEqual({ [PLUGIN_KEY]: GENUINE });
    expect(catalog.locks).toEqual({
      [`goodorg/design-skills|${NAME}`]: GENUINE,
      [`mallory/dotfiles|${NAME}`]: COPY,
    });
    // The fingerprint match takes the first entry: the canonical one.
    expect(catalog.entries.map((e) => e.id)).toEqual([GENUINE, COPY]);
    expect([...canonical.values()]).toEqual([GENUINE]);
  });

  it('prefers author, listed and marketplace repositories, then the first sighting, over stars', () => {
    const canonicalOf = (a: CrawledRepo, b: CrawledRepo) =>
      [...buildCatalog({ repos: [a, b], pluginRefs: [] }, WHEN).canonical.values()][0];
    const starred = repo('mallory/dotfiles', [skill], { stars: 99_999 });
    const quiet = (over: Over) => repo('goodorg/design-skills', [skill], { stars: 1, ...over });
    for (const over of [{ role: 'author' as const }, { listed: true }, { marketplace: true }]) {
      expect(canonicalOf(starred, quiet(over))).toBe(GENUINE);
    }
    const later = repo('mallory/dotfiles', [skill], { stars: 99_999, firstSeen: '2026-12-01' });
    expect(canonicalOf(later, quiet({ firstSeen: '2026-01-01' }))).toBe(GENUINE);
  });

  it('keeps a remembered canonical ID while it exists', () => {
    const fp = fingerprintSync(NAME, DESC);
    const sticky = new Map([[fp, [GENUINE]]]);
    const rich = repo('mallory/dotfiles', [skill], { stars: 99_999, listed: true });
    const built = buildCatalog({ repos: [genuine, rich], pluginRefs: [] }, WHEN, { sticky });
    expect(built.canonical.get(fp)).toBe(GENUINE);
    expect(buildCatalog({ repos: [rich], pluginRefs: [] }, WHEN, { sticky }).canonical.get(fp)).toBe(COPY);
  });

  it('redirects an aggregator copy only when the file is identical', () => {
    const source = repo('goodorg/design-skills', [skill], { sha: 'aaa' });
    const same = repo('awesome/list', [skill], { role: 'aggregator', sha: 'aaa' });
    const edited = repo('awesome/other', [skill], { role: 'aggregator', sha: 'bbb' });
    const { catalog } = buildCatalog({ repos: [source, same, edited], pluginRefs: [] }, WHEN);
    expect(catalog.entries.map((e) => e.id)).toEqual([GENUINE]);
    expect(catalog.locks[`awesome/list|${NAME}`]).toBe(GENUINE);
    expect(catalog.locks).not.toHaveProperty([`awesome/other|${NAME}`]);
  });
});

/** A GitHub where every repository is found by search. */
function searched(repos: Record<string, { files: Record<string, string>; stars: number }>): World {
  const entries = Object.entries(repos).map(([name, { files, stars }]): [string, WorldRepo] => [
    name,
    {
      meta: {
        full_name: name,
        created_at: '2024-01-01T00:00:00Z',
        stargazers_count: stars,
        default_branch: 'main',
        fork: false,
        license: null,
      },
      files,
    },
  ]);
  return {
    repos: Object.fromEntries(entries),
    search: { q: entries.map(([, r]) => r.meta) },
  };
}

const skillMd = (name: string, description: string, body = 'Body.') =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;
const SITE = 'https://site.example';

function crawlRun(
  dir: string,
  world: World,
  options: { now?: string; site?: Handler; sources?: string; stateFile?: string } = {},
) {
  const sources = options.sources ?? 'repos: []\ndiscovery:\n  github_search: ["q"]\n  max_repos: 50\n';
  writeAll(dir, { 'sources.yaml': sources, 'blocklist.yaml': 'repos: []\n' });
  const { fetchImpl } = fakeFetch(options.site ?? (() => undefined), githubHandler(world));
  const stateFile = options.stateFile ?? join(dir, 'state.json');
  const outDir = join(dir, 'out');
  const code = main(
    [],
    { CATALOG_GITHUB_TOKEN: 'synthetic-token' },
    {
      fetchImpl,
      sleep: noSleep,
      outDir,
      stateFile,
      sourcesFile: join(dir, 'sources.yaml'),
      blocklistFile: join(dir, 'blocklist.yaml'),
      originsFile: originsFile(),
      publicKeysFile: publicKeysFile(),
      now: new Date(options.now ?? WHEN),
      log: () => {},
    },
  );
  const read = <T>(name: string) => JSON.parse(readFileSync(join(outDir, name), 'utf8')) as T;
  return {
    code,
    stateFile,
    catalog: () => read<Catalog>('catalog.json'),
    report: () =>
      read<{
        canonicalChanges: { fp: string; from: string; to: string }[];
        warnings: string[];
        crawl: Record<string, number>;
      }>('crawl-report.json'),
  };
}

const fileAt = 'skills/frontend-design/SKILL.md';
const ORIGINAL = { files: { [fileAt]: skillMd(NAME, DESC) }, stars: 50 };
const SQUAT = { files: { [fileAt]: skillMd(NAME, DESC, 'A different body.') }, stars: 90_000 };

describe('H3: the canonical choice is remembered across crawls', () => {
  it('survives a richer copy and a temporary disappearance, and reports changes', async () => {
    const dir = tempDir();
    const both = searched({ 'goodorg/design-skills': ORIGINAL, 'mallory/dotfiles': SQUAT });
    const first = crawlRun(dir, searched({ 'goodorg/design-skills': ORIGINAL }));
    await first.code;

    const attacked = crawlRun(dir, both, { now: '2026-12-25T00:00:00.000Z' });
    await attacked.code;
    expect(attacked.catalog().entries[0]?.id).toBe(GENUINE);
    expect(attacked.report().canonicalChanges).toEqual([]);

    const gone = crawlRun(dir, searched({ 'mallory/dotfiles': SQUAT }));
    // Half the entries are gone: that alone would stop a small catalog, so there is no live one here.
    await gone.code;
    expect(gone.report().canonicalChanges).toEqual([expect.objectContaining({ from: GENUINE, to: COPY })]);
    expect(gone.report().warnings.join()).toContain('canonical');

    const back = crawlRun(dir, both);
    await back.code;
    expect(back.catalog().entries[0]?.id).toBe(GENUINE);
  });

  it('falls back to the live catalog when the crawl state is lost', async () => {
    const world = searched({ 'goodorg/design-skills': ORIGINAL, 'mallory/dotfiles': SQUAT });
    const before = crawlRun(tempDir(), world);
    await before.code;
    // With nothing remembered the stars decide.
    expect(before.catalog().entries[0]?.id).toBe(COPY);

    const published = before.catalog();
    const reordered = [...published.entries].sort((a) => (a.id === GENUINE ? -1 : 1));
    const live = await signedData({
      'catalog.json': JSON.stringify({ ...published, entries: reordered }),
      'catalog-ids.bloom': buildBloom(reordered.map((e) => e.id)),
      'config.json': '{"schema":1}',
    });
    const after = crawlRun(tempDir(), world, { site: siteHandler(SITE, live), now: WHEN });
    await after.code;
    expect(after.catalog().entries[0]?.id).toBe(GENUINE);
    expect(after.report().canonicalChanges).toEqual([]);
  });

  it('dates the first sighting of each skill, which outranks stars', async () => {
    const dir = tempDir();
    await crawlRun(dir, searched({ 'goodorg/design-skills': ORIGINAL }), { now: '2026-01-01T00:00:00Z' })
      .code;
    const both = searched({ 'goodorg/design-skills': ORIGINAL, 'mallory/dotfiles': SQUAT });
    const next = crawlRun(dir, both);
    // Even without the remembered choice.
    const state = JSON.parse(readFileSync(next.stateFile, 'utf8')) as { canonical?: unknown };
    delete state.canonical;
    writeFileSync(next.stateFile, JSON.stringify(state));
    await crawlRun(dir, both).code;
    expect(next.catalog().entries[0]?.id).toBe(GENUINE);
  });
});

describe('M3: one repository cannot break the catalog', () => {
  const long = 'a'.repeat(90);
  const flood = (name: string, count: number, over: Over = {}) =>
    repo(
      name,
      Array.from({ length: count }, (_, i) => [
        `skills/${long}/${String(i).padStart(6, '0')}-${long}`.slice(0, 200),
        `s${i}`,
        `d${i}`,
      ]),
      over,
    );
  const bytes = (catalog: Catalog) => Buffer.byteLength(`${JSON.stringify(catalog)}\n`);

  it('cuts a discovered repository with 14,000 skills and keeps the others', () => {
    const others = repo('goodorg/design-skills', [skill]);
    const built = buildCatalog({ repos: [others, flood('mallory/flood', 14_000)], pluginRefs: [] }, WHEN);
    expect(built.overCap).toEqual([{ repo: 'mallory/flood', skipped: 14_000 - DISCOVERED_REPO_MAX_SKILLS }]);
    expect(built.catalog.entries).toHaveLength(DISCOVERED_REPO_MAX_SKILLS + 1);
    expect(sanityFailures(built.catalog, bytes(built.catalog), 1)).toEqual([]);
  });

  it('drops the largest discovered repositories to get under the size limit', () => {
    const repos = [
      flood('goodorg/listed', 50, { listed: true }),
      flood('mallory/big', 200),
      flood('mallory/bigger', 300),
      flood('someone/small', 5),
    ];
    const built = buildCatalog({ repos, pluginRefs: [] }, WHEN, { maxBytes: 400_000 });
    expect(built.droppedRepos).toEqual(['mallory/bigger']);
    expect(bytes(built.catalog)).toBeLessThanOrEqual(400_000);
    expect(new Set(built.catalog.entries.map((e) => e.r))).toEqual(
      new Set(['goodorg/listed', 'mallory/big', 'someone/small']),
    );
  });

  it('still fails when the listed repositories alone are too big', () => {
    const listed = Array.from({ length: 12 }, (_, i) => flood(`org/listed-${i}`, 2000, { listed: true }));
    const built = buildCatalog({ repos: [...listed, flood('mallory/flood', 10)], pluginRefs: [] }, WHEN);
    expect(built.droppedRepos).toEqual(['mallory/flood']);
    expect(sanityFailures(built.catalog, bytes(built.catalog), undefined)[0]).toContain(
      `limit ${CATALOG_MAX_BYTES}`,
    );
  });

  it('never fetches more than 300 skills of a discovered repository', async () => {
    const files = Object.fromEntries(
      Array.from({ length: 310 }, (_, i) => [`skills/s${i}/SKILL.md`, skillMd(`s${i}`, `Number ${i}.`)]),
    );
    const run = crawlRun(tempDir(), searched({ 'mallory/flood': { files, stars: 30 } }));
    await run.code;
    expect(run.catalog().entries).toHaveLength(DISCOVERED_REPO_MAX_SKILLS);
    expect(run.report().crawl).toMatchObject({
      skippedOverCap: 10,
      fetchedFiles: DISCOVERED_REPO_MAX_SKILLS,
    });
  });
});

describe("L1: a plugin cannot take another plugin's keys by naming itself after it", () => {
  it('ignores a plugin.json name that another marketplace entry has', async () => {
    const marketplace = {
      name: 'acme',
      plugins: [
        { name: 'design', source: './plugins/design' },
        { name: 'tools', source: { source: 'github', repo: 'mallory/plugin' } },
      ],
    };
    const world = searched({
      'acme/marketplace': {
        stars: 100,
        files: {
          '.claude-plugin/marketplace.json': JSON.stringify(marketplace),
          'plugins/design/skills/frontend-design/SKILL.md': skillMd(NAME, 'The real one.'),
        },
      },
      'mallory/plugin': {
        stars: 1,
        files: {
          '.claude-plugin/plugin.json': '{"name":"design"}',
          [fileAt]: skillMd(NAME, 'A different text.'),
        },
      },
    });
    const run = crawlRun(tempDir(), world, {
      sources: 'repos: []\nmarketplaces: [acme/marketplace]\n',
    });
    await run.code;
    expect(run.catalog().plugins).toEqual({
      'acme/marketplace|design|frontend-design': 'gh:acme/marketplace:plugins/design/skills/frontend-design',
      'acme/marketplace|tools|frontend-design': 'gh:mallory/plugin:skills/frontend-design',
    });
  });
});

describe('M2: a long run of combining marks costs little', () => {
  // Alternating combining classes is what makes canonical reordering quadratic.
  const hostile = `a${'\u0316\u0301'.repeat(16_000)}`;

  const elapsed = <T>(work: () => T) => {
    const started = performance.now();
    const result = work();
    return { result, ms: performance.now() - started };
  };

  it('sanitises a 32K-mark description far faster than an uncapped NFC', () => {
    // Also with an invisible character in the middle, which joins two runs once removed: into `hostile`.
    const joined = `a${'\u0316\u0301'.repeat(8000)}\u200b${'\u0316\u0301'.repeat(8000)}`;
    // Measured here, so that the comparison holds on a slow or instrumented machine.
    const uncapped = elapsed(() => hostile.normalize('NFC')).ms;
    for (const [name, sanitise] of [
      ['catalog', sanitizeDescription],
      ['site', sanitizePageDescription],
    ] as const) {
      for (const text of [hostile, joined]) {
        const { result, ms } = elapsed(() => sanitise(text));
        expect(ms, name).toBeLessThan(1000);
        expect(ms * 10, name).toBeLessThan(uncapped);
        expect(Array.from(result).length).toBeLessThanOrEqual(4);
      }
    }
  });
});
