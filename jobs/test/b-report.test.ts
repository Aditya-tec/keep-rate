// The weekly report (spec 8.6): what it says comes from the data, and nothing else.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SiteDistribution, SiteStats, SkillPublicStats } from '@keeprate/protocol';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { scatterSvg } from '../src/report/charts';
import {
  biggestGaps,
  draftPost,
  fixtureReportData,
  main,
  markdownText,
  medianBin,
  type ReportData,
  reportMarkdown,
  writeReport,
} from '../src/report/weekly';
import { FIXTURE_NOW } from '../src/sitedata/fixture-catalog';
import {
  catalogFiles,
  fakeFetch,
  noSleep,
  originsFile,
  publicKeysFile,
  signedData,
  siteHandler,
} from './fixtures/a/helpers';

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'kr-report-'));
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** Odd numbers on purpose: an invented one would not be among them. */
function skill(name: string, over: Partial<SkillPublicStats>): SkillPublicStats {
  return {
    id: `gh:acme/kit:${name}`,
    slug: `acme/kit/${name}-aaaaaa`,
    name,
    repo: 'acme/kit',
    path: name,
    stars: 1234,
    status: 'published',
    n: 157,
    keep: 0.73,
    wilsonLower: 0.67,
    wilsonUpper: 0.79,
    keepRank: 1,
    starsRank: 1,
    gap: 0,
    ...over,
  };
}

const stats: SiteStats = {
  schema: 1,
  generatedAt: '2026-12-21T06:17:00.000Z',
  contributors: 8317,
  activeContributors: 6143,
  skillsTracked: 4421,
  skillsPublished: 317,
  skillsUnlocking: 219,
};
const distribution: SiteDistribution = {
  schema: 1,
  ready: true,
  generatedAt: stats.generatedAt,
  total: 613,
  installed: [
    { lo: 0, hi: 9, count: 211 },
    { lo: 10, hi: 29, count: 307 },
    { lo: 30, hi: null, count: 95 },
  ],
  keepRatio: [
    { lo: 0, hi: 39, count: 401 },
    { lo: 40, hi: 100, count: 212 },
  ],
};
const skills = [
  skill('alpha', { keepRank: 1, starsRank: 3, gap: 2, stars: 911 }),
  skill('bravo', { keepRank: 2, starsRank: 1, gap: -1, stars: 70_301, keep: 0.61, n: 89 }),
  skill('charlie', { keepRank: 3, starsRank: 2, gap: -1, stars: 40_009, keep: 0.33, n: 53 }),
  skill('unranked', { keepRank: undefined as never, starsRank: undefined as never, n: 997 }),
  skill('unlocking', { status: 'unlocking', n: 23 }),
];
const data: ReportData = { week: '2026-W52', site: 'https://site.example', stats, distribution, skills };

/** Every number of the data, as the report may write it. */
function numbersOf(input: ReportData): Set<string> {
  const out: number[] = [];
  const walk = (value: unknown) => {
    if (typeof value === 'number') {
      out.push(value, Math.abs(value));
      // Ratios are written as percentages.
      if (value > 0 && value <= 1) out.push(Math.round(value * 100));
    } else if (typeof value === 'object' && value !== null) Object.values(value).forEach(walk);
  };
  walk(input);
  // Fixed rules of the method (95% interval, 30 days, the two ranking bars), the licence, the week and date.
  const constants = ['95', '30', '50', '20', '4.0', ...(input.week.match(/\d+/g) ?? [])];
  const asOf = input.stats.generatedAt.slice(0, 16).match(/\d+/g) ?? [];
  return new Set([...out.map(String), ...constants, ...asOf]);
}

function inventedNumbers(markdown: string, input: ReportData): string[] {
  const text = markdown.replace(/\]\([^)]*\)/g, ']').replace(/https?:\/\/\S+/g, '');
  const allowed = numbersOf(input);
  return (text.match(/\d+(?:[.,]\d+)*/g) ?? [])
    .map((n) => n.replaceAll(',', ''))
    .filter((n) => !allowed.has(n));
}

describe('weekly report text', () => {
  const markdown = reportMarkdown(data, [{ name: 'top-kept.png', alt: 'Most kept' }]);

  it('has no number that is not in its input', () => {
    expect(inventedNumbers(markdown, data)).toEqual([]);
    // The check does see a number that is not in the data.
    expect(inventedNumbers(`${markdown}\nAbout 77% of users`, data)).toEqual(['77']);
  });

  it('lists ranked skills with intervals, and the gaps of both directions', () => {
    expect(markdown).toContain('| 1 | alpha | acme/kit | 73% | 67%–79% | 157 | 911 |');
    expect(markdown).toContain('| alpha | acme/kit | 1 | 3 | 73% | 67%–79% | 157 |');
    expect(markdown).not.toContain('unranked');
    expect(markdown).not.toContain('997');
    expect(biggestGaps(skills.slice(0, 3))).toEqual({
      keptMore: [skills[0]],
      starredMore: [skills[1], skills[2]],
    });
    expect(markdown).toContain('![Most kept](2026-W52/top-kept.png)');
    expect(markdown).not.toContain('SYNTHETIC');
    expect(markdown).not.toMatch(/overrated|underrated/i);
  });

  it('gives the global numbers and the middle of each distribution', () => {
    expect(markdown).toContain('- Contributors so far: 8,317');
    expect(markdown).toContain('- The middle setup has 10–29 skills installed.');
    expect(markdown).toContain('- The middle setup uses 0–39% of its eligible skills.');
    const open = { ...distribution, installed: [{ lo: 50, hi: null, count: 613 }] };
    expect(reportMarkdown({ ...data, distribution: open }, [])).toContain('has 50 or more skills');
    const none = reportMarkdown({ ...data, distribution: { schema: 1, ready: false, generatedAt: 'x' } }, []);
    expect(none).toContain('not published yet');
    expect(none).not.toContain('## Charts');
    expect(medianBin([])).toBeUndefined();
  });

  it('drafts a post from the same values', () => {
    const post = draftPost(data);
    expect(post).toContain('Most kept: alpha (73% keep rate, 95% interval 67%–79%, n=157).');
    expect(post).toContain('Starred more than kept: bravo, #1 by stars and #2 by keep rate');
    expect(post).toContain('8,317 contributors so far.');
    expect(inventedNumbers(post, data)).toEqual([]);
  });

  it('says that nothing is ranked yet, rather than inventing a winner', () => {
    const early = { ...data, skills: skills.slice(3) };
    const text = reportMarkdown(early, []);
    expect(text).toContain('No skill has a rank yet: a rank needs 50 contributors on 20 or more networks.');
    expect(text).toContain('None this week.');
    expect(draftPost(early)).toContain('219 skills are unlocking and 8,317 contributors');
    expect(inventedNumbers(text, early)).toEqual([]);
  });

  it('keeps hostile names inert, and out of the post', () => {
    const hostile = '<script>x</script> | [a](http://evil.example) @all www.evil.example';
    const bad = { ...data, skills: [skill(hostile, {}), skill('evil.example', { keepRank: 2 })] };
    const text = reportMarkdown(bad, []);
    expect(text).not.toContain('<script');
    // Brackets are escaped, so nothing from a name becomes a markdown link.
    expect(text).not.toMatch(/(?<!\\)\]\(http/);
    expect(text).not.toContain('http://evil');
    expect(text).not.toContain('www.evil');
    expect(draftPost(bad)).not.toContain('evil');
    expect(markdownText('a|b\nc')).toBe('a\\|b c');
  });

  it('draws an XML-safe chart for any name', () => {
    const svg = scatterSvg('2026-W52', [skill('</text><script>alert(1)</script>', { gap: 9 })]);
    expect(svg).not.toContain('<script');
    expect(svg).toContain('&lt;/text&gt;');
  });
});

describe('weekly-report command', () => {
  const isPng = (file: string) => readFileSync(file).subarray(1, 4).toString('latin1') === 'PNG';

  it('writes a report and both charts from the fixture, marked as synthetic', async () => {
    const out = join(dir, 'fixture');
    await expect(main(['--fixture'], {}, { outDir: out })).resolves.toBe(0);
    const markdown = readFileSync(join(out, '2026-W52.md'), 'utf8');
    expect(markdown).toContain('**SYNTHETIC test data');
    expect(markdown.slice(markdown.indexOf('```text'))).toContain('SYNTHETIC');
    expect(markdown).toContain('![Most kept skills');
    for (const name of ['top-kept.png', 'stars-vs-kept.png'])
      expect(isPng(join(out, '2026-W52', name))).toBe(true);
    const fixture = await fixtureReportData('https://site.example');
    const note = /\*\*SYNTHETIC[^\n]*|SYNTHETIC test data[^\n]*/g;
    expect(inventedNumbers(markdown.replace(note, ''), { ...fixture, synthetic: true })).toEqual([]);
  });

  it('draws no chart without ranked skills, and no scatter with too few', async () => {
    const none = join(dir, 'none');
    expect(await writeReport({ ...data, skills: [] }, none)).toEqual([]);
    expect(readdirSync(none)).toEqual(['2026-W52.md']);
    const two = join(dir, 'two');
    expect(await writeReport({ ...data, skills: skills.slice(0, 2) }, two)).toEqual(['top-kept.png']);
    expect(existsSync(join(two, '2026-W52', 'stars-vs-kept.png'))).toBe(false);
  });

  it('reads the signed live data, and refuses data that does not verify', async () => {
    const shard = Object.fromEntries(skills.map((s) => [s.id, s]));
    const site = await signedData(
      {
        ...catalogFiles(['gh:acme/kit:alpha']),
        'stats.json': JSON.stringify(stats),
        'distribution.json': JSON.stringify(distribution),
        'skills/0a.json': JSON.stringify(shard),
      },
      { generatedAt: FIXTURE_NOW.toISOString() },
    );
    const deps = {
      originsFile: originsFile(),
      publicKeysFile: publicKeysFile(),
      fetchImpl: fakeFetch(siteHandler('https://site.example', site)).fetchImpl,
      sleep: noSleep,
      now: FIXTURE_NOW,
    };
    const out = join(dir, 'live');
    await expect(main([], {}, { ...deps, outDir: out })).resolves.toBe(0);
    const markdown = readFileSync(join(out, '2026-W52.md'), 'utf8');
    expect(markdown).toContain('| 1 | alpha | acme/kit |');
    expect(markdown).not.toContain('SYNTHETIC');

    const tampered = fakeFetch(
      (call) => (call.url.pathname.endsWith('/skills/0a.json') ? new Response('{}') : undefined),
      siteHandler('https://site.example', site),
    );
    await expect(
      main([], {}, { ...deps, fetchImpl: tampered.fetchImpl, outDir: join(dir, 'bad') }),
    ).rejects.toThrow(/does not match the manifest/);
    expect(existsSync(join(dir, 'bad'))).toBe(false);
  });
});
