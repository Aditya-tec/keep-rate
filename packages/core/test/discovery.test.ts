import { describe, expect, it } from 'vitest';
import { type Analysis, analyze } from '../src';
import { compareVersionNames } from '../src/discover';
import { isLocalAbsolute } from '../src/util';
import {
  daysAgo,
  iso,
  type MemEntry,
  type MemFsOptions,
  memFs,
  memOptions,
  skillMd,
  toolLine,
} from './helpers/mem-fs';

const P = '/h/.claude/skills';
const CACHE = '/h/.claude/plugins/cache';
const PLUGINS_JSON = '/h/.claude/plugins/installed_plugins.json';
const MARKETS_JSON = '/h/.claude/plugins/known_marketplaces.json';
const LOCK = '/h/.agents/.skill-lock.json';

async function run(tree: Record<string, MemEntry>, fsOptions: MemFsOptions = {}, extra = {}) {
  const fs = memFs(tree, fsOptions);
  const analysis = await analyze(memOptions(fs, extra));
  return { fs, analysis };
}

const codes = (a: Analysis) => Object.fromEntries(a.diagnostics.map((d) => [d.code, d.count]));
const invoked = (a: Analysis) => a.skills.map((s) => s.invokeName).sort();
const find = (a: Analysis, name: string) => {
  const skill = a.skills.find((s) => s.invokeName === name);
  if (!skill) throw new Error(`no skill ${name}`);
  return skill;
};

describe('analyze arguments', () => {
  it('rejects a bad clock or window (programming errors)', async () => {
    const options = memOptions(memFs({}));
    await expect(analyze({ ...options, now: new Date('nope') })).rejects.toThrow(TypeError);
    await expect(analyze({ ...options, windowDays: 3 as 7 })).rejects.toThrow(TypeError);
  });

  it('reports no data for an empty machine', async () => {
    const { analysis } = await run({});
    expect(analysis).toMatchObject({
      noData: true,
      sources: 0,
      keep: null,
      tokensWasted: 0,
      archetype: 'fresh',
      observedDays: 0,
      activeDays: 0,
      transcriptDays: null,
      skills: [],
      diagnostics: [],
    });
  });

  it('copes without any config dir', async () => {
    const options = memOptions(memFs({ '/h/.claude.json': '{}' }));
    const analysis = await analyze({ ...options, env: { ...options.env, configDirs: [] } });
    expect(analysis.noData).toBe(false);
  });
});

describe('skill folders', () => {
  it('caps the inventory and says so', async () => {
    const tree = Object.fromEntries(['a', 'b', 'c'].map((n) => [`${P}/${n}/SKILL.md`, skillMd(n)]));
    const capped = (await run(tree, {}, { limits: { maxSkills: 2 } })).analysis;
    expect(invoked(capped)).toEqual(['a', 'b']);
    expect(codes(capped)).toEqual({ 'skill-cap-reached': 1 });
    const exact = (await run(tree, {}, { limits: { maxSkills: 3 } })).analysis;
    expect(codes(exact)).toEqual({});
  });

  it('turns file-system failures into diagnostics', async () => {
    const tree = {
      [`${P}/denied/SKILL.md`]: skillMd('denied'),
      [`${P}/busy/SKILL.md`]: skillMd('busy'),
      [`${P}/broken-io/SKILL.md`]: skillMd('broken-io'),
      [`${P}/ok/SKILL.md`]: skillMd('ok'),
      [`${P}/notes.txt`]: 'not a skill',
    };
    const { analysis } = await run(tree, {
      errors: {
        [`${P}/denied/SKILL.md`]: 'EPERM',
        [`read:${P}/busy/SKILL.md`]: 'EBUSY',
        [`stat:${P}/broken-io/SKILL.md`]: 'EIO',
        'list:/h/.claude/plugins/cache': 'EACCES',
        'list:/h/.claude/projects': 'ELOOP',
      },
    });
    expect(invoked(analysis)).toEqual(['ok']);
    expect(codes(analysis)).toEqual({
      'file-busy': 1,
      'permission-denied': 2,
      'read-error': 1,
      'symlink-loop': 1,
    });
    expect(analysis.diagnostics.find((d) => d.code === 'file-busy')?.paths).toEqual([`${P}/busy/SKILL.md`]);
  });

  it('follows skill links only to a SKILL.md', async () => {
    const { analysis, fs } = await run(
      {
        '/h/store/linked/SKILL.md': skillMd('linked'),
        [`${P}/linked`]: { link: '/h/store/linked' },
        [`${P}/gone`]: { link: '/h/store/nothing' },
        [`${P}/loop-a`]: { link: `${P}/loop-b` },
        [`${P}/loop-b`]: { link: `${P}/loop-a` },
        [`${P}/sealed`]: { link: '/h/store/linked' },
        [`${P}/sneaky/SKILL.md`]: { link: '/h/private/secrets.env' },
        '/h/private/secrets.env': 'TOKEN=abc',
        // A folder called SKILL.md and a link to a folder without one are not skills.
        [`${P}/odd/SKILL.md/x`]: '',
        [`${P}/notes`]: { link: '/h/private' },
      },
      { errors: { [`realpath:${P}/sealed`]: 'EACCES' } },
    );
    expect(invoked(analysis)).toEqual(['linked']);
    expect(codes(analysis)).toEqual({
      'broken-symlink': 1,
      'permission-denied': 1,
      'skill-link-outside': 1,
      'symlink-loop': 2,
    });
    expect([...fs.touched].filter((p) => p.startsWith('/h/private/'))).toEqual(
      ['/h/private/SKILL.md'].slice(1),
    );
  });

  it('reads both synced layouts and never walks a linked bucket', async () => {
    const synced = `${P}/synced`;
    const { analysis, fs } = await run({
      [`${synced}/flat/SKILL.md`]: skillMd('flat'),
      [`${synced}/bucket-1/inside/SKILL.md`]: skillMd('inside'),
      [`${synced}/bucket-1/inside/references/SKILL.md`]: skillMd('nested'),
      [`${synced}/.bucket-marker`]: '',
      [`${synced}/linked-bucket`]: { link: '/h/elsewhere' },
      '/h/elsewhere/deep/SKILL.md': skillMd('deep'),
    });
    expect(invoked(analysis)).toEqual(['flat', 'inside']);
    expect(analysis.skills.map((s) => s.scope)).toEqual(['synced', 'synced']);
    expect([...fs.touched]).not.toContain('/h/elsewhere/deep/SKILL.md');
  });

  it('takes the install time from the best source', async () => {
    const skill = (name: string, times: { mtimeMs?: number; birthtimeMs?: number }) => ({
      [`${P}/${name}/SKILL.md`]: { content: skillMd(name), ...times },
    });
    const { analysis } = await run({
      // What APFS reports once an older mtime is set: both times are the same moment.
      ...skill('backdated', { birthtimeMs: daysAgo(40), mtimeMs: daysAgo(40) }),
      ...skill('born', { birthtimeMs: daysAgo(30), mtimeMs: daysAgo(1) }),
      ...skill('copied', { birthtimeMs: daysAgo(0), mtimeMs: daysAgo(40) }),
      ...skill('epoch', { birthtimeMs: 0, mtimeMs: daysAgo(40) }),
      ...skill('unknown', { mtimeMs: 0 }),
    });
    expect(analysis.skills.map((s) => [s.name, s.installedAtMethod, s.eligible])).toEqual([
      ['backdated', 'mtime', true],
      ['born', 'birthtime', true],
      ['copied', 'mtime', true],
      ['epoch', 'mtime', true],
      ['unknown', 'unknown', false],
    ]);
    expect(find(analysis, 'unknown').installedAt).toBeNull();
    expect(find(analysis, 'unknown').status).toBe('too-new');
  });

  it('sanitises names for output, with a fallback for invisible ones', async () => {
    const { analysis } = await run({
      [`${P}/ghostly/SKILL.md`]: '---\nname: "\\u200b\\u200b"\n---\nBody\n',
      [`${P}/\u200b/SKILL.md`]: 'no frontmatter',
    });
    expect(analysis.skills.map((s) => s.sanitizedName).sort()).toEqual(['?', 'ghostly']);
  });

  it('counts one linked folder once and keeps same-named copies apart', async () => {
    const { analysis } = await run({
      '/h/store/shared/SKILL.md': skillMd('shared'),
      [`${P}/shared`]: { link: '/h/store/shared' },
      '/h/code/app/.claude/skills/shared': { link: '/h/store/shared' },
      '/h/code/app/.claude/skills/own/SKILL.md': skillMd('twice'),
      [`${P}/own/SKILL.md`]: skillMd('twice'),
    });
    expect(analysis.skills.map((s) => [s.invokeName, s.scope, s.shadowed])).toEqual([
      ['shared', 'personal', false],
      ['twice', 'personal', false],
      ['twice', 'project', true],
    ]);
    expect(codes(analysis)).toEqual({ 'duplicate-invoke-name': 1 });
    expect(analysis.totals.installed).toBe(3);
    // The shadowed copy is not listed to Claude, so only two entries cost tokens.
    expect(analysis.tokensWasted).toBe(
      find(analysis, 'shared').tokensEstimate + find(analysis, 'twice').tokensEstimate,
    );
  });
});

describe('plugin cache without installed_plugins.json', () => {
  it('walks the cache and keeps the newest version of each plugin', async () => {
    const { analysis } = await run({
      [`${CACHE}/mkt/tools/1.2.0/skills/old/SKILL.md`]: skillMd('old'),
      [`${CACHE}/mkt/tools/1.10.0/skills/new/SKILL.md`]: skillMd('new'),
      [`${CACHE}/mkt/tools/1.10.0/.claude-plugin/plugin.json`]: '{"name":" toolbox "}',
      [`${CACHE}/mkt/tools/9.0.0/.orphaned_at`]: '1',
      [`${CACHE}/mkt/tools/9.0.0/skills/orphan/SKILL.md`]: skillMd('orphan'),
      [`${CACHE}/mkt/skills/1.0.0/skills/named-skills/SKILL.md`]: skillMd('named-skills'),
      [`${CACHE}/mkt/bare/skills/unversioned/SKILL.md`]: skillMd('unversioned'),
      [`${CACHE}/mkt/bad/1.0.0/skills/fallback/SKILL.md`]: skillMd('fallback'),
      [`${CACHE}/mkt/bad/1.0.0/.claude-plugin/plugin.json`]: '{broken',
      [`${CACHE}/mkt/anon/1.0.0/skills/quiet/SKILL.md`]: skillMd('quiet'),
      [`${CACHE}/mkt/anon/1.0.0/.claude-plugin/plugin.json`]: '{"name":""}',
      [`${CACHE}/mkt/deep/1.0.0/a/b/c/skills/too-deep/SKILL.md`]: skillMd('too-deep'),
      [`${CACHE}/mkt/dep/1.0.0/node_modules/x/skills/vendored/SKILL.md`]: skillMd('vendored'),
      '/h/.claude/plugins/marketplaces/mkt/plugins/x/skills/clone/SKILL.md': skillMd('clone'),
    });
    expect(invoked(analysis)).toEqual([
      'anon:quiet',
      'bad:fallback',
      'bare:unversioned',
      'skills:named-skills',
      'toolbox:new',
    ]);
    expect(find(analysis, 'toolbox:new').plugin).toEqual({
      name: 'toolbox',
      marketplace: 'mkt',
      repo: null,
    });
    expect(codes(analysis)).toEqual({ 'plugin-metadata-unreadable': 1 });
    expect(analysis.sources & 4).toBe(0);
    expect(analysis.pluginCount).toBe(5);
  });

  it('honours a cache directory override', async () => {
    const tree = { '/h/alt-cache/mkt/tools/1.0.0/skills/moved/SKILL.md': skillMd('moved') };
    const options = memOptions(memFs(tree));
    const analysis = await analyze({ ...options, env: { ...options.env, pluginCacheDir: '/h/alt-cache' } });
    expect(invoked(analysis)).toEqual(['tools:moved']);
  });

  it('orders version names numerically', () => {
    expect(compareVersionNames('1.10.0', '1.9.9')).toBeGreaterThan(0);
    expect(compareVersionNames('2.0', '2.0.1')).toBeLessThan(0);
    expect(compareVersionNames('1.0.0-beta', '1.0.0-alpha')).toBeGreaterThan(0);
    expect(compareVersionNames('3.0', '3.0')).toBe(0);
  });
});

describe('plugin registry and marketplaces', () => {
  const skillAt = (root: string, name: string) => ({ [`${root}/skills/${name}/SKILL.md`]: skillMd(name) });
  const install = (extra: Record<string, unknown>) => ({ scope: 'user', version: '1.0.0', ...extra });

  it('counts only listed installations, preferring the user scope', async () => {
    const { analysis } = await run({
      ...skillAt(`${CACHE}/mkt/tools/1.0.0`, 'listed'),
      ...skillAt(`${CACHE}/mkt/tools/2.0.0`, 'project-copy'),
      ...skillAt(`${CACHE}/mkt/unlisted/1.0.0`, 'leftover'),
      ...skillAt(`${CACHE}/mkt/moved/1.0.0`, 'relocated'),
      ...skillAt(`${CACHE}/git/legacy/1.0.0`, 'v1-format'),
      ...skillAt('/h/dev/local-plugin', 'local'),
      [PLUGINS_JSON]: JSON.stringify({
        version: 2,
        plugins: {
          'tools@mkt': [
            { scope: 'project', installPath: `${CACHE}/mkt/tools/2.0.0`, installedAt: iso(1) },
            install({ installPath: `${CACHE}/mkt/tools/1.0.0`, installedAt: iso(60) }),
          ],
          // installPath from another machine: found again through the cache layout.
          'moved@mkt': [install({ installPath: '/old/home/cache/moved', installedAt: daysAgo(5) })],
          'legacy@git': install({ installPath: `${CACHE}/git/legacy/1.0.0` }),
          'dev@dir': [install({ installPath: '/h/dev/local-plugin', version: '../..' })],
          'unc@dir': [install({ installPath: '\\\\server\\share\\plugin', version: null })],
          'relative@dir': [install({ installPath: 'relative/path' })],
          'gone@mkt': [install({ installPath: `${CACHE}/mkt/gone/1.0.0` })],
          '@mkt': [install({})],
          'bare-key': [],
        },
      }),
      [MARKETS_JSON]: JSON.stringify({
        mkt: { source: { source: 'github', repo: 'Acme/Market' } },
        git: { source: { source: 'git', url: 'https://user:tok@github.com/acme/git-market.git' } },
        dir: { source: { source: 'directory', path: '/h/dev' } },
        junk: 5,
      }),
    });
    expect(invoked(analysis)).toEqual(['dev:local', 'legacy:v1-format', 'moved:relocated', 'tools:listed']);
    expect(find(analysis, 'tools:listed')).toMatchObject({
      installedAtMethod: 'plugin',
      eligible: true,
      plugin: { name: 'tools', marketplace: 'mkt', repo: 'Acme/Market' },
    });
    expect(find(analysis, 'moved:relocated')).toMatchObject({ installedAt: daysAgo(5), eligible: false });
    expect(find(analysis, 'legacy:v1-format').plugin?.repo).toBe('acme/git-market');
    expect(find(analysis, 'legacy:v1-format').installedAtMethod).toBe('mtime');
    expect(find(analysis, 'dev:local').plugin?.repo).toBeNull();
    expect(analysis.sources & 4).toBe(4);
    expect(analysis.sourceDetail.installedPlugins[0]).toMatchObject({ ok: true, formatVersion: 2 });
  });

  it('falls back to the cache when the registry cannot be used', async () => {
    const cache = skillAt(`${CACHE}/mkt/tools/1.0.0`, 'listed');
    const broken = (await run({ ...cache, [PLUGINS_JSON]: '{oops', [MARKETS_JSON]: '[]' })).analysis;
    expect(invoked(broken)).toEqual(['tools:listed']);
    expect(codes(broken)).toEqual({ 'plugin-metadata-unreadable': 2 });
    expect(broken.sources & 4).toBe(0);

    const unknownShape = (await run({ ...cache, [PLUGINS_JSON]: '{"version":3,"installed":[]}' })).analysis;
    expect(invoked(unknownShape)).toEqual(['tools:listed']);
    expect(unknownShape.sources & 4).toBe(4);

    const huge = (
      await run({ ...cache, [PLUGINS_JSON]: '{"version":2}' }, {}, { limits: { maxJsonBytes: 3 } })
    ).analysis;
    expect(codes(huge)).toEqual({ 'plugin-metadata-unreadable': 1 });
  });

  it('reports the synced plugin folder', async () => {
    const { analysis } = await run({ '/h/.claude/plugins/synced/x/y.json': '{}' });
    expect(analysis.sourceDetail.syncedPluginDirs).toBe(1);
  });
});

describe('skills.sh lock', () => {
  const personal = (name: string) => ({ [`${P}/${name}/SKILL.md`]: skillMd(name) });

  it('provides the source repo and install time of personal skills', async () => {
    const { analysis } = await run({
      ...personal('plain'),
      ...personal('by-url'),
      ...personal('gitlab'),
      ...personal('no-time'),
      '/h/code/app/.claude/skills/scoped/SKILL.md': skillMd('scoped'),
      [`${P}/renamed/SKILL.md`]: skillMd('frontmatter-name'),
      [LOCK]: JSON.stringify({
        version: 3,
        skills: {
          plain: { source: 'acme/skills', sourceType: 'github', installedAt: iso(3) },
          'by-url': {
            source: 'https://github.com/x/y',
            sourceUrl: 'https://x-access-token:ghp_secret@github.com/acme/url-repo.git',
            installedAt: daysAgo(20),
          },
          gitlab: { source: 'group/project', sourceType: 'gitlab', sourceUrl: 'https://gitlab.com/g/p' },
          'no-time': { source: 'acme/..' },
          scoped: { source: 'acme/skills', installedAt: iso(1) },
          'frontmatter-name': { source: 'acme/named', installedAt: iso(30) },
          junk: 'text',
        },
      }),
    });
    expect(find(analysis, 'plain')).toMatchObject({
      installedAtMethod: 'lock',
      eligible: false,
      lock: { name: 'plain', repo: 'acme/skills' },
    });
    expect(find(analysis, 'by-url').lock).toEqual({ name: 'by-url', repo: 'acme/url-repo' });
    expect(JSON.stringify(analysis)).not.toContain('ghp_secret');
    expect(find(analysis, 'gitlab').lock).toBeNull();
    expect(find(analysis, 'no-time')).toMatchObject({ lock: null, installedAtMethod: 'mtime' });
    expect(find(analysis, 'scoped')).toMatchObject({ lock: null, installedAtMethod: 'mtime' });
    expect(find(analysis, 'frontmatter-name').lock?.name).toBe('frontmatter-name');
    expect(analysis.sources & 8).toBe(8);
  });

  it('accepts a list form, merges candidates (first wins) and tolerates junk', async () => {
    const options = memOptions(
      memFs({
        ...personal('one'),
        ...personal('two'),
        [LOCK]: JSON.stringify({ skills: [{ name: 'one', source: 'first/repo' }, { source: 'x/y' }, 3] }),
        '/h/xdg.json': JSON.stringify({
          skills: { one: { source: 'second/repo' }, two: { source: 'second/repo' } },
        }),
        '/h/empty.json': '{}',
        '/h/bad.json': '[1]',
      }),
    );
    const analysis = await analyze({
      ...options,
      env: {
        ...options.env,
        agentsLockCandidates: [LOCK, '/h/xdg.json', '/h/empty.json', '/h/bad.json', '/h/missing.json'],
      },
    });
    expect(find(analysis, 'one').lock?.repo).toBe('first/repo');
    expect(find(analysis, 'two').lock?.repo).toBe('second/repo');
    expect(codes(analysis)).toEqual({ 'lock-unreadable': 1 });
  });
});

describe('.claude.json and settings', () => {
  const alpha = { [`${P}/alpha/SKILL.md`]: skillMd('alpha') };
  const usage = (count: number, days: number) =>
    JSON.stringify({ secret: 'x', skillUsage: { alpha: { usageCount: count, lastUsedAt: daysAgo(days) } } });

  it('merges several files without adding counts up, reading each file once', async () => {
    const options = memOptions(
      memFs({
        ...alpha,
        '/h/.claude.json': usage(5, 20),
        '/h/.claude/.claude.json': usage(9, 40),
        '/h/link.json': { link: '/h/.claude.json' },
      }),
    );
    const analysis = await analyze({
      ...options,
      env: {
        ...options.env,
        claudeJsonCandidates: ['/h/.claude.json', '/h/.claude/.claude.json', '/h/link.json', '/h/none.json'],
      },
    });
    expect(find(analysis, 'alpha')).toMatchObject({
      lifetimeCount: 9,
      lastUsedAt: daysAgo(20),
      used: true,
      usesWindow: null,
    });
    expect(analysis.sourceDetail.claudeJson).toHaveLength(3);
    expect(analysis.sources & 1).toBe(1);
  });

  it.each([
    ['not an object', '[1,2]', 'claude-json-unreadable'],
    ['a skillUsage that is not an object', '{"skillUsage":[1]}', 'claude-json-unreadable'],
    ['a half-written file', '{"skillUsage":{', 'claude-json-unreadable'],
    ['an oversized file', usage(1, 1), 'claude-json-too-large'],
  ])('reports %s', async (_label, content, code) => {
    const limits = code === 'claude-json-too-large' ? { maxJsonBytes: 10 } : {};
    const { analysis } = await run({ ...alpha, '/h/.claude.json': content }, {}, { limits });
    expect(codes(analysis)).toEqual({ [code]: 1 });
    expect(analysis.sources & 1).toBe(0);
    expect(find(analysis, 'alpha').lifetimeCount).toBeNull();
  });

  it('accepts a missing key, a BOM and an unreadable file', async () => {
    const plain = (await run({ ...alpha, '/h/.claude.json': '\ufeff{"numStartups":1}' })).analysis;
    expect(codes(plain)).toEqual({});
    const denied = (
      await run({ ...alpha, '/h/.claude.json': '{}' }, { errors: { '/h/.claude.json': 'EACCES' } })
    ).analysis;
    expect(codes(denied)).toEqual({ 'permission-denied': 1 });
    expect(denied.sourceDetail.claudeJson[0]).toMatchObject({ found: true, ok: false });
  });

  it('applies overrides: local over project over user, first profile first', async () => {
    const settings = (map: Record<string, string>) =>
      JSON.stringify({ env: { K: 'v' }, skillOverrides: map });
    const names = ['a', 'b', 'c', 'd'];
    const options = memOptions(
      memFs({
        ...Object.fromEntries(names.map((n) => [`${P}/${n}/SKILL.md`, skillMd(n)])),
        '/h/.claude/settings.json': settings({ a: 'off', b: 'off', c: 'name-only', d: 'sometimes' }),
        '/h/.claude-work/settings.json': settings({ a: 'on', c: 'off', d: 'off' }),
        '/h/code/app/.claude/settings.json': settings({ a: 'name-only' }),
        '/h/code/app/.claude/settings.local.json': settings({ b: 'user-invocable-only' }),
      }),
    );
    const analysis = await analyze({
      ...options,
      env: { ...options.env, configDirs: ['/h/.claude', '/h/.claude-work'] },
    });
    expect(analysis.skills.map((s) => [s.name, s.override])).toEqual([
      ['a', 'name-only'],
      ['b', 'user-invocable-only'],
      ['c', 'name-only'],
      ['d', 'off'],
    ]);
    expect(analysis.totals).toMatchObject({ installed: 3, disabled: 1 });
  });

  it('reports settings it cannot understand', async () => {
    const bad = (await run({ ...alpha, '/h/.claude/settings.json': '{"skillOverrides":[]}' })).analysis;
    expect(codes(bad)).toEqual({ 'settings-unreadable': 1 });
    const broken = (await run({ ...alpha, '/h/code/app/.claude/settings.json': '{"a":' })).analysis;
    expect(codes(broken)).toEqual({ 'settings-unreadable': 1 });
    const big = (
      await run({ ...alpha, '/h/.claude/settings.json': '{}' }, {}, { limits: { maxJsonBytes: 1 } })
    ).analysis;
    expect(codes(big)).toEqual({ 'settings-unreadable': 1 });
  });

  describe('enabledPlugins (ADR-019)', () => {
    const skillAt = (id: string, name: string) => ({
      [`${CACHE}/mkt/${id}/1.0.0/skills/${name}/SKILL.md`]: skillMd(name),
    });
    const registry = (...ids: string[]) =>
      JSON.stringify({
        version: 2,
        plugins: Object.fromEntries(
          ids.map((id) => [`${id}@mkt`, [{ scope: 'user', installPath: `${CACHE}/mkt/${id}/1.0.0` }]]),
        ),
      });
    const settings = (enabledPlugins: unknown, extra: object = {}) =>
      JSON.stringify({ env: { TOKEN: 'x' }, enabledPlugins, ...extra });
    const tree = { ...skillAt('one', 'a'), ...skillAt('two', 'b'), ...skillAt('three', 'c') };

    it('follows local over project over the first profile, with or without a registry', async () => {
      const files = {
        ...tree,
        '/h/.claude/settings.json': settings({ 'one@mkt': false, 'two@mkt': false, 'three@mkt': true }),
        '/h/.claude-work/settings.json': settings({ 'three@mkt': false }),
        '/h/code/app/.claude/settings.json': settings({ 'two@mkt': true }),
        '/h/code/app/.claude/settings.local.json': settings({ 'absent@mkt': false }),
      };
      for (const extra of [{}, { [PLUGINS_JSON]: registry('one', 'two', 'three', 'uncached') }]) {
        const options = memOptions(memFs({ ...files, ...extra }));
        const analysis = await analyze({
          ...options,
          env: { ...options.env, configDirs: ['/h/.claude', '/h/.claude-work'] },
        });
        expect(invoked(analysis)).toEqual(['three:c', 'two:b']);
        expect(analysis.totals).toMatchObject({ installed: 2, disabled: 0 });
        expect(analysis.pluginCount).toBe(2);
        expect(analysis.sourceDetail.disabledPlugins).toBe(1);
      }
    });

    it('matches a plugin without a marketplace by its bare name, and counts only installed ones', async () => {
      const bare = JSON.stringify({ plugins: { solo: [{ installPath: `${CACHE}/mkt/one/1.0.0` }] } });
      const { analysis } = await run({
        ...tree,
        [PLUGINS_JSON]: bare,
        '/h/.claude/settings.json': settings({ solo: false, 'ghost@mkt': false }),
      });
      expect(analysis.skills).toEqual([]);
      expect(analysis.sourceDetail.disabledPlugins).toBe(1);
    });

    it.each([
      ['a string value', { 'one@mkt': false, 'two@mkt': 'no' }],
      ['a version list', { 'one@mkt': false, 'two@mkt': ['^1.0'] }],
      ['not an object', ['one@mkt']],
    ])('rejects the whole value for %s, keeping the overrides', async (_label, value) => {
      const { analysis } = await run({
        ...tree,
        [`${P}/own/SKILL.md`]: skillMd('own'),
        '/h/.claude/settings.json': settings(value, { skillOverrides: { own: 'off' } }),
      });
      expect(invoked(analysis)).toEqual(['one:a', 'own', 'three:c', 'two:b']);
      expect(find(analysis, 'own').override).toBe('off');
      expect(analysis.sourceDetail.disabledPlugins).toBe(0);
      expect(codes(analysis)).toEqual({ 'settings-unreadable': 1 });
    });
  });

  it('never applies overrides to plugin skills', async () => {
    const { analysis } = await run({
      [`${CACHE}/mkt/tools/1.0.0/skills/x/SKILL.md`]: skillMd('x'),
      '/h/.claude/settings.json': '{"skillOverrides":{"tools:x":"off"}}',
    });
    expect(find(analysis, 'tools:x').override).toBe('on');
  });
});

describe('isLocalAbsolute', () => {
  it.each(['/h/code', 'C:\\code', 'c:/code', '/'])('accepts %j', (path) => {
    expect(isLocalAbsolute(path)).toBe(true);
  });

  // Windows treats any two leading separators as the start of a UNC or device path.
  it.each([
    '\\\\host\\share',
    '//host/share',
    '/\\host\\share',
    '\\/host/share',
    '\\\\?\\C:\\x',
    '//./pipe/x',
    '\\code',
    'code',
    '',
  ])('refuses %j', (path) => {
    expect(isLocalAbsolute(path)).toBe(false);
  });
});

describe('--all-projects', () => {
  const tree = {
    '/h/code/app/.claude/skills/here/SKILL.md': skillMd('here'),
    '/h/code/b/.claude/skills/from-b/SKILL.md': skillMd('from-b'),
    '/h/code/c/.claude/skills/from-c/SKILL.md': skillMd('from-c'),
    '/h/.claude/projects/p/s.jsonl': [
      toolLine('from-b', 2, { cwd: '/h/code/b' }),
      toolLine('x', 2, { cwd: '/h/code/c' }),
      toolLine('x', 3, { cwd: '/h/code/app' }),
      toolLine('x', 4, { cwd: '\\\\server\\share' }),
      toolLine('x', 5, { cwd: '//server/share' }),
      toolLine('x', 5, { cwd: '/\\server\\share' }),
      toolLine('x', 5, { cwd: '\\/server\\share' }),
      toolLine('x', 6, { cwd: 'relative/dir' }),
      toolLine('x', 7, { cwd: '' }),
      toolLine('x', 8, { cwd: 'C:\\gone' }),
    ].join('\n'),
  };

  it('scans each local project once and never a network path', async () => {
    const { analysis, fs } = await run(tree, {}, { allProjects: true });
    expect(invoked(analysis)).toEqual(['from-b', 'from-c', 'here']);
    expect(find(analysis, 'from-b').internal.project).toBe('/h/code/b');
    expect([...fs.touched].filter((p) => p.includes('server'))).toEqual([]);
    expect([...fs.touched].filter((p) => p.startsWith('relative'))).toEqual([]);
    expect(analysis.cwdsFromTranscripts).toContain('/h/code/c');
  });

  it('lets the current project win a name shared with another project', async () => {
    const { analysis } = await run(
      {
        '/h/code/app/.claude/skills/deploy/SKILL.md': skillMd('deploy'),
        '/h/code/aaa/.claude/skills/deploy/SKILL.md': skillMd('deploy'),
        '/h/.claude/projects/p/s.jsonl': toolLine('deploy', 2, { cwd: '/h/code/aaa' }),
      },
      {},
      { allProjects: true },
    );
    expect(analysis.skills.map((s) => [s.internal.project, s.shadowed, s.used])).toEqual([
      ['/h/code/app', false, true],
      ['/h/code/aaa', true, false],
    ]);
  });

  it('is off by default and capped', async () => {
    const off = (await run(tree)).analysis;
    expect(invoked(off)).toEqual(['here']);
    expect(off.cwdsFromTranscripts).toEqual([]);
    const capped = (await run(tree, {}, { allProjects: true, limits: { maxProjects: 2 } })).analysis;
    expect(invoked(capped)).toEqual(['from-b', 'here']);
  });
});
