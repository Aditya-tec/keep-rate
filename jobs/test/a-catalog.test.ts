import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bloomHasSync, type Catalog, fingerprintSync, parseBloom, parseSkillFile } from '@keeprate/protocol';
import { describe, expect, it } from 'vitest';
import { buildCatalog, CATALOG_MAX_BYTES, compareCopies, sanityFailures } from '../src/catalog/build';
import { rawUrl, toMeta } from '../src/catalog/crawl';
import { parseCatalog } from '../src/catalog/fetch-live';
import {
  declaredSkillPaths,
  githubRepo,
  parseMarketplace,
  pluginSkillDirs,
  pluginSource,
} from '../src/catalog/marketplace';
import { main, parseArgs } from '../src/catalog/run';
import { sanitizeDescription } from '../src/catalog/sanitize';
import { loadBlocklist, loadSources, parseBlocklist, parseSources } from '../src/catalog/sources';
import { emptyState, loadState, parserStamp, saveState } from '../src/catalog/state';
import type { CatalogDetails, CrawledRepo, RepoRole } from '../src/catalog/types';
import {
  catalogFiles,
  FIXTURE_NOW,
  fakeFetch,
  fixturePath,
  githubHandler,
  type Handler,
  json,
  loadWorld,
  noSleep,
  originsFile,
  publicKeysFile,
  signedData,
  siteHandler,
  tempDir,
  type World,
  writeAll,
} from './fixtures/a/helpers';

const SITE = 'https://site.example';

interface Run {
  outDir: string;
  stateFile: string;
  calls: ReturnType<typeof fakeFetch>['calls'];
  catalog: () => Catalog;
  details: () => CatalogDetails;
  report: () => {
    crawl: Record<string, number>;
    catalog: Record<string, number>;
    failures: string[];
    warnings: string[];
    dropGate: { count?: number; note: string };
  };
  code: Promise<number>;
}

const read = <T>(path: string) => JSON.parse(readFileSync(path, 'utf8')) as T;

function run(
  options: {
    argv?: string[];
    world?: World;
    site?: Handler;
    dirs?: { outDir: string; stateFile: string };
    token?: string;
    keysFile?: string;
  } = {},
): Run {
  const dir = tempDir();
  const outDir = options.dirs?.outDir ?? join(dir, 'out');
  const stateFile = options.dirs?.stateFile ?? join(dir, 'state.json');
  const { fetchImpl, calls } = fakeFetch(
    options.site ?? (() => undefined),
    githubHandler(options.world ?? loadWorld()),
  );
  const code = main(
    options.argv ?? [],
    { CATALOG_GITHUB_TOKEN: options.token ?? 'synthetic-token' },
    {
      fetchImpl,
      sleep: noSleep,
      outDir,
      stateFile,
      sourcesFile: fixturePath('sources.yaml'),
      blocklistFile: fixturePath('blocklist.yaml'),
      originsFile: originsFile(),
      publicKeysFile: options.keysFile ?? publicKeysFile(),
      now: FIXTURE_NOW,
      log: () => {},
    },
  );
  return {
    outDir,
    stateFile,
    calls,
    code,
    catalog: () => read<Catalog>(join(outDir, 'catalog.json')),
    details: () => read<CatalogDetails>(join(outDir, 'catalog-details.json')),
    report: () => read(join(outDir, 'crawl-report.json')),
  };
}

const ACME = 'gh:acme/skills';

describe('catalog crawl over a synthetic GitHub', () => {
  it('applies the ID rules, canonicalisation, locks and plugin keys', async () => {
    const r = run();
    await expect(r.code).resolves.toBe(0);
    const catalog = r.catalog();
    const ids = catalog.entries.map((e) => e.id);
    // Canonical entries first (the fingerprint match takes the first), then the other repositories' copies.
    expect(ids).toEqual([
      'gh:acme/skills:skills/Folder-Alias',
      'gh:acme/skills:skills/no-frontmatter',
      // shortest path wins inside one repository
      `${ACME}:skills/pdf-wizard`,
      // an author beats an aggregator and an older plain repository
      `${ACME}:skills/shared-notes`,
      // neither listed nor older-first: stars decide, never the repository's age
      'gh:delta/newer:skills/dup',
      'gh:other/plugin-repo:nested/extra/bonus',
      'gh:other/plugin-repo:nested/skills/inner',
      'gh:other/plugin-repo:skills/helper',
      // copies
      'gh:delta/older:skills/dup',
      'gh:gamma/tool:skills/shared-notes',
    ]);
    // no forks, blocked, truncated, symlinked, root or wrongly-cased files
    expect(ids.join()).not.toMatch(/forked|blocked|trunc|link|lower|:SKILL|only-here/);

    const pdf = catalog.entries.find((e) => e.id === `${ACME}:skills/pdf-wizard`);
    const parsed = parseSkillFile(
      loadWorld().repos['Acme/Skills']?.files['skills/pdf-wizard/SKILL.md'] as string,
      'pdf-wizard',
    );
    expect(pdf).toEqual({
      id: `${ACME}:skills/pdf-wizard`,
      n: 'pdf-wizard',
      fp: fingerprintSync(parsed.name, parsed.description),
      r: 'acme/skills',
      p: 'skills/pdf-wizard',
      pl: 'acme/skills|documents|pdf-wizard',
      st: 100,
      lic: 'MIT',
    });
    expect(catalog.entries.find((e) => e.r === 'delta/older')?.lic).toBe('MIT');

    // Only an identical aggregator copy resolves elsewhere; every other key stays in the repository it names.
    expect(catalog.locks['beta/collection|pdf-wizard']).toBe(`${ACME}:skills/pdf-wizard`);
    expect(catalog.locks['gamma/tool|shared-notes']).toBe('gh:gamma/tool:skills/shared-notes');
    expect(catalog.locks['delta/older|dup']).toBe('gh:delta/older:skills/dup');
    expect(catalog.locks['acme/skills|frontmatter-name']).toBe('gh:acme/skills:skills/Folder-Alias');
    expect(catalog.locks['acme/skills|Folder-Alias']).toBe('gh:acme/skills:skills/Folder-Alias');
    expect(catalog.locks['beta/collection|only-here']).toBeUndefined();

    expect(catalog.plugins).toMatchObject({
      'acme/skills|documents|pdf-wizard': `${ACME}:skills/pdf-wizard`,
      'acme/skills|documents|frontmatter-name': 'gh:acme/skills:skills/Folder-Alias',
      'acme/skills|external|helper': 'gh:other/plugin-repo:skills/helper',
      'acme/skills|ext-tools|helper': 'gh:other/plugin-repo:skills/helper',
      'acme/skills|nested|inner': 'gh:other/plugin-repo:nested/skills/inner',
      'acme/skills|nested-plugin|bonus': 'gh:other/plugin-repo:nested/extra/bonus',
    });
    expect(Object.keys(catalog.plugins).some((k) => k.includes('|documents|shared-notes'))).toBe(false);

    const bloom = parseBloom(readFileSync(join(r.outDir, 'catalog-ids.bloom')));
    expect(ids.every((id) => bloomHasSync(bloom as NonNullable<typeof bloom>, id))).toBe(true);
    expect(r.details().entries['gh:acme/skills:skills/no-frontmatter']).toEqual({
      description: '# Heading used as the description red',
      license: 'MIT',
    });

    const report = r.report();
    expect(report.failures).toEqual([]);
    expect(report.crawl).toMatchObject({
      skippedForks: 1,
      skippedBlocked: 1,
      skippedTruncated: 1,
      skippedErrors: 2, // a listed repository and a plugin repository that do not exist
      invalidIds: 1,
      tooLarge: 1,
      fileErrors: 1,
      unresolvedPlugins: 1,
    });
    expect(report.catalog.aggregatorOnly).toBe(1);
    expect(report.dropGate.note).toBe('skipped: no live catalog yet');
    expect(report.warnings.join('\n')).toContain('unusable name or source');
    // the token never goes to raw.githubusercontent.com
    for (const call of r.calls) {
      expect(call.headers.get('authorization') === null).toBe(call.url.hostname !== 'api.github.com');
    }
  });

  it('reuses ETags and unchanged files on the next run', async () => {
    const first = run();
    await first.code;
    const second = run({ dirs: first });
    await second.code;
    expect(second.catalog().entries).toEqual(first.catalog().entries);
    const raw = second.calls.filter((c) => c.url.hostname === 'raw.githubusercontent.com');
    // only the marketplace and plugin manifests, and the file that keeps failing
    expect(raw.map((c) => c.url.pathname).filter((p) => p.endsWith('SKILL.md'))).toEqual([
      '/acme/skills/main/skills/absent/SKILL.md',
    ]);
    expect(second.report().crawl.cachedFiles).toBeGreaterThan(8);
    expect(second.calls.some((c) => c.headers.get('if-none-match') !== null)).toBe(true);
  });

  it('keeps the last parsed copy of a file that cannot be fetched', async () => {
    const first = run();
    await first.code;
    const world = loadWorld();
    const acme = world.repos['Acme/Skills'] as World['repos'][string];
    delete acme.files['skills/pdf-wizard/SKILL.md'];
    acme.extraTree?.push({
      path: 'skills/pdf-wizard/SKILL.md',
      mode: '100644',
      type: 'blob',
      sha: 'changed',
      size: 5,
    });
    const state = read<ReturnType<typeof emptyState>>(first.stateFile);
    for (const repo of Object.values(state.repos)) delete repo.treeEtag;
    writeFileSync(first.stateFile, JSON.stringify(state));
    const second = run({ world, dirs: first });
    await second.code;
    expect(second.report().crawl.staleFiles).toBe(1);
    expect(second.catalog().entries.map((e) => e.id)).toContain(`${ACME}:skills/pdf-wizard`);
  });

  it('limits a smoke run to the first listed repositories', async () => {
    const r = run({ argv: ['--', '--limit-repos', '1'], token: '' });
    await expect(r.code).resolves.toBe(0);
    expect(r.calls.some((c) => c.url.pathname.startsWith('/search/'))).toBe(false);
    expect(r.calls.some((c) => c.url.pathname.includes('plugin-repo'))).toBe(false);
    expect(r.report().dropGate.note).toBe('skipped: limited run');
    expect(r.catalog().entries.every((e) => e.r === 'acme/skills')).toBe(true);
  });

  it('skips the drop gate before any key exists', async () => {
    const r = run({ keysFile: join(tempDir(), 'none.json') });
    await expect(r.code).resolves.toBe(0);
    expect(r.report().dropGate.note).toContain('no public keys');
  });

  it('fails, writing no catalog, when the entry count drops more than 20% against the live one', async () => {
    const live = await signedData(catalogFiles(Array.from({ length: 40 }, (_, i) => `gh:a/b:s${i}`)));
    const r = run({ site: siteHandler(SITE, live) });
    await expect(r.code).rejects.toThrow(/dropped more than 20%: 40 live, 10 now/);
    expect(existsSync(join(r.outDir, 'catalog.json'))).toBe(false);
    expect(r.report().failures).toHaveLength(1);

    const skipped = run({ site: siteHandler(SITE, live), argv: ['--skip-drop-gate'] });
    await expect(skipped.code).resolves.toBe(0);
  });

  it('accepts a similar live catalog, even a stale one', async () => {
    const live = await signedData(catalogFiles(Array.from({ length: 9 }, (_, i) => `gh:a/b:s${i}`)), {
      generatedAt: '2025-01-01T00:00:00.000Z',
    });
    const r = run({ site: siteHandler(SITE, live) });
    await expect(r.code).resolves.toBe(0);
    expect(r.report().dropGate).toEqual({ count: 9, note: 'compared with the live catalog' });
  });

  it('fails when the live catalog exists but cannot be checked', async () => {
    const broken = run({
      site: (c) => (c.url.origin === SITE ? new Response('', { status: 503 }) : undefined),
    });
    await expect(broken.code).rejects.toThrow(/cannot compare with the live catalog/);
    const live = await signedData(catalogFiles(['gh:a/b:s']), { env: 'staging' });
    const forged = run({ site: siteHandler(SITE, live) });
    await expect(forged.code).rejects.toThrow(/unknown_key/);
  });

  it('keeps going when one repository has a network failure, but not with a bad token', async () => {
    const flaky: Handler = (c) => {
      if (c.url.pathname === '/repos/beta/collection') throw new TypeError('fetch failed');
      return undefined;
    };
    const r = run({ site: flaky });
    await expect(r.code).resolves.toBe(0);
    expect(r.report().warnings.join()).toContain('beta/collection: skipped (network error)');

    const unauthorised = run({
      site: (c) => (c.url.hostname === 'api.github.com' ? json({}, 401) : undefined),
    });
    await expect(unauthorised.code).rejects.toThrow(/HTTP 401/);
  });

  it('aborts on an exhausted rate limit', async () => {
    const limited: Handler = (c) =>
      c.url.hostname === 'api.github.com'
        ? json({ message: 'API rate limit exceeded' }, 403, {
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 9999),
          })
        : undefined;
    await expect(run({ site: limited, token: '' }).code).rejects.toThrow(/rate limit/);
  });
});

describe('catalog arguments, sources and state', () => {
  it('parses the flags and rejects anything else', () => {
    expect(parseArgs(['--limit-repos=3'])).toEqual({ limitRepos: 3, skipDropGate: false });
    expect(() => parseArgs(['--limit-repos'])).toThrow();
    expect(() => parseArgs(['--limit-repos', '0'])).toThrow();
    expect(() => parseArgs(['--nope'])).toThrow(/usage/);
  });

  it('reads the committed sources and blocklist', () => {
    const sources = loadSources();
    expect(sources.repos.length).toBeGreaterThan(30);
    expect(sources.maxRepos).toBeGreaterThan(0);
    expect(loadBlocklist()).toBeInstanceOf(Set);
  });

  it('rejects malformed sources', () => {
    expect(() => parseSources('repos: [{repo: "not a repo", role: author}]')).toThrow(/owner\/repo/);
    expect(() => parseSources('repos: [{repo: a/b, role: owner}]')).toThrow(/role/);
    expect(() => parseSources('discovery: {max_repos: -1}')).toThrow(/max_repos/);
    expect(() => parseBlocklist('repos: [{reason: x}]')).toThrow();
    expect(parseSources('').repos).toEqual([]);
    expect(parseBlocklist('').size).toBe(0);
  });

  it('drops cached parse results when the parser changes', () => {
    const file = join(tempDir(), 'state.json');
    const state = emptyState();
    state.files['a/b'] = {};
    state.repos['a/b'] = { etag: 'x' };
    saveState(file, state);
    expect(loadState(file)).toEqual(state);
    expect(loadState(file, 'other-parser')).toMatchObject({ repos: state.repos, files: {} });
    writeAll(join(file, '..'), { 'state.json': 'not json' });
    expect(loadState(file).repos).toEqual({});
    expect(parserStamp()).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe('marketplace parsing', () => {
  it('understands every source form and rejects escapes', () => {
    expect(pluginSource('./plugins/a/')).toEqual({ path: 'plugins/a' });
    expect(pluginSource('a', 'plugins')).toEqual({ path: 'plugins/a' });
    expect(pluginSource('./', 'plugins')).toEqual({ path: '' });
    expect(pluginSource('../a')).toBeUndefined();
    expect(pluginSource('/etc')).toBeUndefined();
    expect(pluginSource({ source: 'github', repo: 'o/r', ref: 'v1' })).toEqual({ repo: 'o/r', path: '' });
    expect(pluginSource({ source: 'url', url: 'git@github.com:o/r.git' })).toEqual({ repo: 'o/r', path: '' });
    expect(pluginSource({ source: 'git-subdir', url: 'o/r', path: './p' })).toEqual({
      repo: 'o/r',
      path: 'p',
    });
    expect(pluginSource({ source: 'git-subdir', url: 'o/r', path: '../p' })).toBeUndefined();
    expect(pluginSource({ source: 'git-subdir', url: 'o/r' })).toBeUndefined();
    expect(pluginSource({ source: 'url', url: 'https://gitlab.com/o/r' })).toBeUndefined();
    expect(pluginSource({ source: 'other', url: 'o/r' })).toBeUndefined();
    expect(pluginSource(7)).toBeUndefined();
    expect(githubRepo('https://github.com/o/r.git/')).toBe('o/r');
    expect(githubRepo('o/..')).toBeUndefined();
    expect(githubRepo(undefined)).toBeUndefined();
  });

  it('parses plugins defensively', () => {
    expect(parseMarketplace(null)).toEqual({ plugins: [], skipped: 0 });
    const parsed = parseMarketplace({
      metadata: { pluginRoot: './plugins' },
      plugins: [{ name: 'a', source: 'a', skills: 'skills/x' }, { name: 'b|c', source: './b' }, 'junk'],
    });
    expect(parsed).toEqual({
      plugins: [{ name: 'a', source: { path: 'plugins/a' }, skills: ['skills/x'] }],
      skipped: 2,
    });
    expect(declaredSkillPaths(['./a', '../b', 3])).toEqual(['a']);
    expect(declaredSkillPaths(3)).toEqual([]);
  });

  it('selects skill directories', () => {
    const dirs = ['p/skills/a', 'p/skills/b', 'p/skills/b/deep', 'p/other/c', 'solo'];
    expect(pluginSkillDirs(dirs, 'p', [])).toEqual(['p/skills/a', 'p/skills/b']);
    expect(pluginSkillDirs(dirs, 'p', ['other'])).toEqual(['p/other/c']);
    expect(pluginSkillDirs(dirs, 'p', ['skills/a'])).toEqual(['p/skills/a']);
    expect(pluginSkillDirs(dirs, 'solo', [])).toEqual(['solo']);
    expect(pluginSkillDirs(dirs, 'none', [])).toEqual([]);
  });
});

function repo(
  name: string,
  role: RepoRole,
  skills: [string, string, string][],
  stars = 1,
  createdAt = '2024',
): CrawledRepo {
  return {
    meta: { repo: name, stars, createdAt, defaultBranch: 'main', fork: false },
    role,
    skills: skills.map(([path, skillName, fp]) => ({
      id: `gh:${name}:${path}`,
      repo: name,
      path,
      name: skillName,
      folder: path,
      fp,
      description: '',
    })),
  };
}

describe('canonicalisation and gates', () => {
  it('prefers stars, then names, when age and role are equal', () => {
    const [a] = repo('z/one', 'other', [['s', 's', 'f']], 5).skills;
    const [b] = repo('a/two', 'other', [['s', 's', 'f']], 9).skills;
    const copy = (skill: NonNullable<typeof a>, stars: number) => ({
      skill,
      repo: repo(skill.repo, 'other', [], stars),
    });
    expect(compareCopies(copy(a as never, 5), copy(b as never, 9))).toBeGreaterThan(0);
    expect(compareCopies(copy(a as never, 9), copy(b as never, 9))).toBeGreaterThan(0);
  });

  it('leaves ambiguous keys out and keeps renamed repositories reachable', () => {
    const one = repo('a/b', 'author', [
      ['x', 'same', 'f1'],
      ['y', 'same', 'f2'],
      ['z', 'pipe|name', 'f3'],
    ]);
    one.formerName = 'old/name';
    const { catalog, stats, details } = buildCatalog(
      {
        repos: [one],
        pluginRefs: [
          { marketplace: 'a/b', plugin: 'p', skill: 'same', skillId: 'gh:a/b:x', byFolder: false },
          { marketplace: 'a/b', plugin: 'p', skill: 'same', skillId: 'gh:a/b:y', byFolder: false },
          { marketplace: 'a/b', plugin: 'p', skill: 'x', skillId: 'gh:a/b:x', byFolder: true },
          { marketplace: 'a/b', plugin: 'p', skill: 'gone', skillId: 'gh:a/b:gone', byFolder: false },
        ],
      },
      '2026-12-24T00:00:00.000Z',
    );
    expect(catalog.locks).not.toHaveProperty(['a/b|same']);
    expect(catalog.locks['a/b|x']).toBe('gh:a/b:x');
    expect(catalog.locks['old/name|y']).toBe('gh:a/b:y');
    expect(catalog.plugins).toEqual({ 'a/b|p|x': 'gh:a/b:x' });
    expect(stats.ambiguousKeys).toBeGreaterThan(0);
    expect(details.entries['gh:a/b:x']).toEqual({});
  });

  it('fails on an empty, shrunken, oversized or invalid catalog', () => {
    const catalog = (ids: string[]): Catalog => ({
      schema: 1,
      generatedAt: '',
      entries: ids.map((id) => ({ id, n: '', fp: '', r: '', p: '', st: 0 })),
      plugins: {},
      locks: {},
    });
    const ten = Array.from({ length: 10 }, (_, i) => `gh:a/b:s${i}`);
    expect(sanityFailures(catalog(ten.slice(0, 8)), 1, 10)).toEqual([]);
    expect(sanityFailures(catalog(ten.slice(0, 7)), 1, 10)[0]).toContain('dropped');
    expect(sanityFailures(catalog([]), 1, undefined)).toEqual(['the catalog is empty']);
    expect(sanityFailures(catalog(ten), CATALOG_MAX_BYTES + 1, undefined)[0]).toContain('bytes');
    const bad = catalog(ten);
    bad.locks = { k: 'gh:a/b:../x' };
    expect(sanityFailures(bad, 1, undefined)).toEqual(['1 IDs fail the ID rules']);
  });

  it('rejects malformed live catalogs', () => {
    const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));
    expect(parseCatalog(Buffer.from('{'))).toBeUndefined();
    expect(parseCatalog(bytes(null))).toBeUndefined();
    expect(parseCatalog(bytes({ schema: 2 }))).toBeUndefined();
    expect(
      parseCatalog(bytes({ schema: 1, entries: [{ id: 'bad' }], plugins: {}, locks: {} })),
    ).toBeUndefined();
  });
});

describe('helpers of the crawl', () => {
  it('sanitises descriptions to one safe line of at most 300 characters', () => {
    expect(sanitizeDescription('a\n\tb\u202e c\x1b]0;title\x07 d\u200b')).toBe('a b c d');
    expect(sanitizeDescription('e\u0301\u0301\u0301\u0301')).toBe('é\u0301\u0301');
    expect(sanitizeDescription('\ue000')).toBe('?');
    const long = sanitizeDescription('x'.repeat(400));
    expect(Array.from(long)).toHaveLength(300);
    expect(long.endsWith('…')).toBe(true);
  });

  it('encodes raw URLs and ignores unknown licences', () => {
    const meta = toMeta({
      full_name: 'O/R',
      created_at: 'c',
      default_branch: 'release/v1',
      license: { spdx_id: 'NOASSERTION' },
    });
    expect(meta).toEqual({ repo: 'o/r', stars: 0, createdAt: 'c', defaultBranch: 'release/v1', fork: false });
    expect(rawUrl(meta, 'a b/#x/SKILL.md')).toBe(
      'https://raw.githubusercontent.com/o/r/release/v1/a%20b/%23x/SKILL.md',
    );
  });
});
