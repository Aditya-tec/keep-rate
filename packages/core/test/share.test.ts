import {
  type Catalog,
  decodeReceipt,
  encodeReceipt,
  lockKey,
  pluginKey,
  validatePayload,
} from '@keeprate/protocol';
import { describe, expect, it } from 'vitest';
import { analyze, buildReceipt, buildSharePayload, matchCatalog, type Skill } from '../src';
import { byUse } from '../src/share';
import { command, daysAgo, memFs, memOptions, skillMd, toolLine, userLine } from './helpers/mem-fs';

const P = '/h/.claude/skills';
const ROOT = '/h/.claude/plugins/cache/mkt/tools/1.0.0';

const tree = {
  [`${ROOT}/skills/by-plugin/SKILL.md`]: skillMd('by-plugin'),
  [`${ROOT}/skills/plugin-folder/SKILL.md`]: skillMd('renamed-in-plugin'),
  '/h/.claude/plugins/known_marketplaces.json': '{"mkt":{"source":{"source":"github","repo":"Acme/Market"}}}',
  [`${P}/by-lock/SKILL.md`]: skillMd('by-lock'),
  [`${P}/by-fp/SKILL.md`]: skillMd('by-fp'),
  [`${P}/private-one/SKILL.md`]: skillMd('private-one'),
  [`${P}/constructor/SKILL.md`]: skillMd('constructor'),
  [`${P}/switched-off/SKILL.md`]: skillMd('switched-off'),
  [`${P}/fresh/SKILL.md`]: { content: skillMd('fresh'), mtimeMs: daysAgo(3) },
  '/h/.agents/.skill-lock.json': JSON.stringify({
    skills: { 'by-lock': { source: 'acme/locked' }, 'private-one': { source: 'acme/locked' } },
  }),
  '/h/.claude/settings.json': '{"skillOverrides":{"switched-off":"off"}}',
  '/h/.claude.json': JSON.stringify({
    skillUsage: { 'private-one': { usageCount: 4, lastUsedAt: daysAgo(2) } },
  }),
  '/h/.claude/projects/p/s.jsonl': [
    toolLine('by-lock', 1),
    toolLine('tools:by-plugin', 2),
    userLine(command('by-fp'), 3),
    userLine(command('by-fp'), 4),
    toolLine('fresh', 1),
    toolLine('switched-off', 1),
  ].join('\n'),
};

const load = (extra = {}) => analyze(memOptions(memFs(tree), extra));

const entry = (id: string, fp: string) => ({ id, n: 'x', fp, r: 'acme/x', p: 'skills/x', st: 1 });

async function setUp() {
  const analysis = await load();
  const skill = (name: string) => analysis.skills.find((s) => s.name === name) as Skill;
  const catalog: Catalog = {
    schema: 1,
    generatedAt: '2026-12-20T00:00:00Z',
    entries: [
      entry('not a valid id', skill('by-fp').fingerprint),
      entry('gh:canonical/repo:skills/by-fp', skill('by-fp').fingerprint),
      entry('gh:copy/repo:skills/by-fp', skill('by-fp').fingerprint),
      entry('gh:off/repo:skills/switched-off', skill('switched-off').fingerprint),
      entry('gh:fresh/repo:skills/fresh', skill('fresh').fingerprint),
    ],
    plugins: {
      [pluginKey('acme/market', 'tools', 'by-plugin')]: 'gh:acme/market:plugins/tools/skills/by-plugin',
      [pluginKey('acme/market', 'tools', 'plugin-folder')]: 'gh:acme/market:plugins/tools/skills/folder',
    },
    locks: {
      [lockKey('acme/locked', 'by-lock')]: 'gh:acme/locked:skills/by-lock',
      [lockKey('acme/locked', 'private-one')]: 'not-an-id',
    },
  };
  return { analysis, catalog, skill };
}

describe('matchCatalog', () => {
  it('prefers plugin, then lock, then fingerprint; disabled skills are left out', async () => {
    const { analysis, catalog } = await setUp();
    const result = matchCatalog(analysis, catalog);
    expect(Object.fromEntries(result.matched.map((m) => [m.skillRef.name, [m.method, m.id]]))).toEqual({
      'by-plugin': ['plugin', 'gh:acme/market:plugins/tools/skills/by-plugin'],
      'renamed-in-plugin': ['plugin', 'gh:acme/market:plugins/tools/skills/folder'],
      'by-lock': ['lock', 'gh:acme/locked:skills/by-lock'],
      'by-fp': ['fp', 'gh:canonical/repo:skills/by-fp'],
      fresh: ['fp', 'gh:fresh/repo:skills/fresh'],
    });
    // private-one (bad lock id) and constructor.
    expect(result.unmatchedCount).toBe(2);
  });

  it('copes with an incomplete catalog', async () => {
    const { analysis } = await setUp();
    const result = matchCatalog(analysis, { schema: 1 } as unknown as Catalog);
    expect(result).toEqual({ matched: [], unmatchedCount: analysis.totals.installed });
  });
});

describe('buildSharePayload', () => {
  it('builds a valid payload from matched skills only', async () => {
    const { analysis, catalog } = await setUp();
    const match = matchCatalog(analysis, catalog);
    const payload = buildSharePayload(analysis, match, '1.2.3');
    expect(validatePayload(payload, { clientHeader: 'cli/1.2.3' }).ok).toBe(true);
    expect(payload.client).toBe('cli/1.2.3');
    expect(buildSharePayload(analysis, match, 'web/2.0.0').client).toBe('web/2.0.0');
    expect(payload).toMatchObject({
      window: 30,
      unmatched: 1,
      sources: analysis.sources,
      totals: { installed: 7, eligible: 6, used: 4 },
    });
    const byId = Object.fromEntries(payload.skills.map((s) => [s.id.split('/').at(-1), s]));
    expect(byId['by-fp']).toMatchObject({ u: 1, c: 1, e: 1, m: 'fp' });
    expect(byId.fresh).toMatchObject({ u: 1, e: 0 });
    expect(byId.folder).toMatchObject({ u: 0, c: 0, e: 1, m: 'plugin' });
    // Disabled entries are dropped even from a hand-made match result.
    const off = analysis.skills.find((s) => s.disabled) as Skill;
    const forged = { matched: [{ skillRef: off, id: 'gh:a/b:c', method: 'fp' as const }], unmatchedCount: 0 };
    expect(buildSharePayload(analysis, forged, '1.0.0').skills).toEqual([]);
  });

  it('requires the 30-day analysis', async () => {
    const analysis = await load({ windowDays: 7 });
    expect(() => buildSharePayload(analysis, { matched: [], unmatchedCount: 0 }, '1.0.0')).toThrow(TypeError);
  });

  it('sends a count of 0 when there are no transcripts', async () => {
    const fs = memFs({
      [`${P}/a/SKILL.md`]: skillMd('a'),
      '/h/.claude.json': JSON.stringify({ skillUsage: { a: { usageCount: 9, lastUsedAt: daysAgo(1) } } }),
    });
    const analysis = await analyze(memOptions(fs));
    const match = {
      matched: [{ skillRef: analysis.skills[0] as Skill, id: 'gh:a/b:c', method: 'fp' as const }],
      unmatchedCount: 0,
    };
    expect(buildSharePayload(analysis, match, '1.0.0').skills).toEqual([
      { id: 'gh:a/b:c', u: 1, c: 0, e: 1, m: 'fp' },
    ]);
    expect(buildReceipt(analysis).s).toEqual([[analysis.skills[0]?.fp8, 0, 3]]);
  });
});

describe('buildReceipt', () => {
  it('lists used skills by uses, then unused ones by cost', async () => {
    const { analysis, skill } = await setUp();
    const receipt = buildReceipt(analysis, { contributor: 42 });
    expect(receipt).toMatchObject({
      v: 1,
      w: 30,
      i: 7,
      e: 6,
      u: 4,
      t: analysis.tokensWasted,
      a: analysis.archetype,
      f: 42,
    });
    const byFp8 = new Map(analysis.skills.map((s) => [s.fp8, s.name]));
    const items = receipt.s.map(([fp, n, flags]) => [byFp8.get(fp), n, flags]);
    expect(items[0]).toEqual(['by-fp', 2, 3]);
    expect(items.map((i) => i[0])).not.toContain('fresh');
    expect(items.map((i) => i[0])).not.toContain('switched-off');
    // Window uses first: private-one (used per skillUsage only, 0 in transcripts) comes last.
    expect(items.slice(1, 4).map((i) => i[0])).toEqual(['by-lock', 'by-plugin', 'private-one']);
    const unused = items.slice(4);
    expect(unused.map((i) => i[2])).toEqual([2, 2]);
    expect(unused.map((i) => i[0])).toEqual(
      [skill('renamed-in-plugin'), skill('constructor')]
        .sort((a, b) => b.tokensEstimate - a.tokensEstimate)
        .map((s) => s.name),
    );
    const decoded = decodeReceipt(encodeReceipt(receipt));
    expect(decoded.ok && decoded.value).toEqual(receipt);
  });

  it('keeps at most 60 items and only a valid contributor number', async () => {
    const many = Object.fromEntries(
      Array.from({ length: 70 }, (_, i) => [`${P}/s${i}/SKILL.md`, skillMd(`s${i}`)]),
    );
    const analysis = await analyze(memOptions(memFs(many), { windowDays: 14 }));
    for (const contributor of [undefined, 0, -1, 1.5, 2e9]) {
      const receipt = buildReceipt(analysis, { contributor });
      expect(receipt.s).toHaveLength(60);
      expect(receipt.w).toBe(14);
      expect(receipt).not.toHaveProperty('f');
    }
  });

  it('orders equal skills by name', () => {
    const skill = (invokeName: string) =>
      ({ invokeName, usesWindow: null, lifetimeCount: null, lastUsedAt: null }) as Skill;
    expect(byUse(skill('a'), skill('b'))).toBeLessThan(0);
  });
});
