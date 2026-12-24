import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { type LeaderboardData, reachablePairs, type SkillPageData } from '@keeprate/protocol';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FONT_DIR, FONT_FILES, loadFonts, pngTag, renderPng, renderSvg, tagPng } from '../src/og/render';
import { imageList, MAX_SKILL_IMAGES, main, renderAll } from '../src/og/run';
import {
  clip,
  landingImage,
  leaderboardImage,
  printable,
  type SkillImageData,
  shareImage,
  skillImage,
} from '../src/og/templates';

const HOST = 'keeprate.example';
const fonts = loadFonts();
const skill: SkillImageData = {
  slug: 'fx-a/b/c-0a1b2c',
  name: '<script>alert(1)</script>',
  repo: 'fx-a/b',
  stars: 1234,
  status: 'published',
  n: 120,
  keep: 0.62,
  wilsonLower: 0.53,
  wilsonUpper: 0.7,
};
const top = { name: 'alpha', keep: 0.9, n: 40 };

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'kr-og-'));
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const size = (png: Buffer) => [png.readUInt32BE(16), png.readUInt32BE(20)];
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

describe('templates (one snapshot each)', () => {
  it.each([
    ['landing', () => landingImage(HOST)],
    ['leaderboard', () => leaderboardImage(HOST, { top: [top], unlocking: 3 })],
    ['share', () => shareImage(HOST, 'hoarder', 'r1')],
    ['skill', () => skillImage(HOST, skill)],
  ])('%s renders a deterministic 1200x630 PNG', async (_, node) => {
    const png = await renderPng(node(), fonts);
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(size(png)).toEqual([1200, 630]);
    expect(sha(await renderPng(node(), fonts))).toBe(sha(png));
    // The SVG hash pins the layout; update the snapshot only after looking at the image. Only the SVG is
    // pinned: satori is plain JS and WASM, so its output does not depend on the platform (these hashes were
    // made on Windows and also pass on the Linux CI runner). The PNG bytes come from the native resvg
    // binary of each platform, so they are only required to be deterministic on one machine.
    expect(sha(await renderSvg(node(), fonts))).toMatchSnapshot();
  });

  it('renders every archetype and band, every skill status and an empty leaderboard', async () => {
    const nodes = [
      ...[...new Map(reachablePairs().map((p) => [p.key, p])).values()].map((p) =>
        shareImage(HOST, p.key, p.band),
      ),
      ...(['unlocking', 'under_review', 'collecting'] as const).map((status) =>
        skillImage(HOST, { ...skill, status, name: 'x'.repeat(64), n: 14 }),
      ),
      leaderboardImage(HOST, { top: [], unlocking: 2 }),
    ];
    for (const node of nodes) expect(await renderSvg(node, fonts)).toContain('<svg');
  });

  it('draws only characters the font has', () => {
    expect(printable('Ünï Κό Мир … 🚀 漢')).toBe('Ünï Κό Мир … ? ?');
    expect(clip('abcdef', 4)).toBe('abc…');
    expect(clip('abcd', 4)).toBe('abcd');
  });

  it('refuses a font that does not match its recorded checksum', () => {
    const fake = join(dir, 'fonts');
    mkdirSync(fake);
    for (const { file } of FONT_FILES) copyFileSync(join(FONT_DIR, file), join(fake, file));
    writeFileSync(join(fake, FONT_FILES[0].file), 'not a font');
    expect(() => loadFonts(fake)).toThrow(/checksum/);
  });
});

describe('PNG tag', () => {
  it('adds a valid tEXt chunk after IHDR and reads it back', async () => {
    const png = await renderPng(landingImage(HOST), fonts);
    expect(pngTag(png)).toBeUndefined();
    const tagged = tagPng(png, 'abc123');
    expect(pngTag(tagged)).toBe('abc123');
    expect(size(tagged)).toEqual([1200, 630]);
    const length = tagged.readUInt32BE(33);
    expect(tagged.readUInt32BE(41 + length)).toBe(crc32(tagged.subarray(37, 41 + length)));
    expect(pngTag(Buffer.alloc(10))).toBeUndefined();
  });
});

const page = (i: number, slug = `fx-a/b/s${i}-0a1b2c`): SkillPageData => ({
  id: `gh:fx-a/b:s${i}`,
  slug,
  name: `s${i}`,
  repo: 'fx-a/b',
  path: `s${i}`,
  stars: i,
  status: 'collecting',
});
const board = (): LeaderboardData => ({
  schema: 1,
  generatedAt: '2026-12-24T12:00:00.000Z',
  mostKept: [{ ...page(1), status: 'published', keep: 0.5, n: 30 }],
  mostStarred: [],
  gap: [],
  unlocking: [],
});

describe('image set', () => {
  it('covers landing, leaderboard, every reachable pair and the first 300 skill pages', () => {
    const pages = [page(0, '../escape'), ...Array.from({ length: 400 }, (_, i) => page(i + 1))];
    const paths = imageList(HOST, board(), pages).map((i) => i.path);
    expect(paths).toContain('landing.png');
    expect(paths).toContain('leaderboard.png');
    for (const { key, band } of reachablePairs()) expect(paths).toContain(`c/${key}/${band}.png`);
    expect(paths.filter((p) => p.startsWith('s/'))).toHaveLength(MAX_SKILL_IMAGES - 1);
    expect(paths.some((p) => p.includes('..'))).toBe(false);
  });

  it('renders only what changed and removes what is gone', async () => {
    const out = join(dir, 'og');
    const cache = join(dir, 'cache', 'og-hashes.json');
    const images = (keep: number) =>
      imageList(HOST, board(), [{ ...page(1), status: 'published', keep, n: 30 }]).filter(
        (i) => !i.path.startsWith('c/'),
      );
    expect(await renderAll(images(0.5), out, cache)).toEqual({ rendered: 3, skipped: 0, removed: 0 });
    expect(await renderAll(images(0.5), out, cache)).toEqual({ rendered: 0, skipped: 3, removed: 0 });
    // Without the cache file (a fresh CI runner) the tag inside each PNG is enough.
    rmSync(cache);
    expect(await renderAll(images(0.5), out, cache)).toEqual({ rendered: 0, skipped: 3, removed: 0 });
    expect(await renderAll(images(0.75), out, cache)).toEqual({ rendered: 1, skipped: 2, removed: 0 });
    mkdirSync(join(out, 's', 'gone'), { recursive: true });
    writeFileSync(join(out, 's', 'gone', 'old.png'), 'x');
    expect(await renderAll(images(0.75), out, cache)).toEqual({ rendered: 0, skipped: 3, removed: 1 });
    expect(existsSync(join(out, 's', 'gone'))).toBe(false);
    expect(Object.keys(JSON.parse(readFileSync(cache, 'utf8')))).toHaveLength(3);
  });

  it('reads the files sitedata wrote', async () => {
    const web = join(dir, 'web');
    await expect(main({}, { webDir: web })).rejects.toThrow(/sitedata/);
    mkdirSync(join(web, 'src', 'generated'), { recursive: true });
    writeFileSync(join(web, 'src', 'generated', 'leaderboard.json'), JSON.stringify(board()));
    writeFileSync(join(web, 'src', 'generated', 'skill-pages.json'), JSON.stringify([page(1)]));
    await main({}, { webDir: web, cacheFile: join(dir, 'main-cache.json') });
    expect(existsSync(join(web, 'public', 'og', 's', 'fx-a', 'b', 's1-0a1b2c.png'))).toBe(true);
    expect(existsSync(join(web, 'public', 'og', 'c', 'ghost', 'r0.png'))).toBe(true);
  });
});
