// pnpm og: spec 8.2 step 6 and 9.3. Renders only what changed, from the files sitedata wrote.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { type LeaderboardData, reachablePairs, type SkillPageData } from '@keeprate/protocol';
import { isSafeSlug } from '../aggregate/compute';
import { readJsonIfExists, writeJson, writeText } from '../lib/files';
import { isMain, runMain } from '../lib/main';
import { krEnv, loadOrigins } from '../lib/origins';
import { JOBS_DIR } from '../lib/paths';
import { WEB_DIR } from '../sitedata/run';
import { FONT_FILES, loadFonts, pngTag, renderPng, tagPng } from './render';
import {
  landingImage,
  leaderboardData,
  leaderboardImage,
  type OgNode,
  shareImage,
  skillData,
  skillImage,
} from './templates';

export const MAX_SKILL_IMAGES = 300;
export const OG_CACHE_FILE = join(JOBS_DIR, '.cache', 'og-hashes.json');

export interface OgImage {
  /** Relative to public/og. */
  path: string;
  data: unknown;
  node: () => OgNode;
}

/** Every image of this build: landing, leaderboard, reachable share pairs and the top skill pages. */
export function imageList(host: string, board: LeaderboardData, pages: readonly SkillPageData[]): OgImage[] {
  const summary = leaderboardData(board);
  const images: OgImage[] = [
    { path: 'landing.png', data: { host }, node: () => landingImage(host) },
    { path: 'leaderboard.png', data: { host, summary }, node: () => leaderboardImage(host, summary) },
  ];
  for (const { key, band } of reachablePairs()) {
    images.push({
      path: `c/${key}/${band}.png`,
      data: { host, key, band },
      node: () => shareImage(host, key, band),
    });
  }
  for (const page of pages.slice(0, MAX_SKILL_IMAGES)) {
    if (!isSafeSlug(page.slug)) continue;
    const data = skillData(page);
    images.push({ path: `s/${page.slug}.png`, data: { host, data }, node: () => skillImage(host, data) });
  }
  return images;
}

/** Template source and fonts: any change re-renders everything. */
function templateHash(): string {
  const hash = createHash('sha256');
  for (const file of ['templates.ts', 'render.ts']) {
    hash.update(readFileSync(new URL(file, import.meta.url), 'utf8').replaceAll('\r\n', '\n'));
  }
  for (const font of FONT_FILES) hash.update(font.sha256);
  return hash.digest('hex');
}

function removeStale(root: string, keep: ReadonlySet<string>, relative = ''): number {
  const dir = join(root, relative);
  if (!existsSync(dir)) return 0;
  let removed = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      removed += removeStale(root, keep, path);
      if (readdirSync(join(root, path)).length === 0) rmSync(join(root, path), { recursive: true });
    } else if (entry.name.endsWith('.png') && !keep.has(path)) {
      rmSync(join(root, path));
      removed += 1;
    }
  }
  return removed;
}

export interface OgResult {
  rendered: number;
  skipped: number;
  removed: number;
}

export async function renderAll(
  images: readonly OgImage[],
  outDir: string,
  cacheFile: string,
): Promise<OgResult> {
  const fonts = loadFonts();
  const source = templateHash();
  const cache = readJsonIfExists<Record<string, string>>(cacheFile) ?? {};
  const next: Record<string, string> = {};
  let rendered = 0;
  let skipped = 0;
  const queue = [...images];

  const worker = async () => {
    for (let image = queue.shift(); image; image = queue.shift()) {
      const key = createHash('sha256').update(source).update(JSON.stringify(image.data)).digest('hex');
      next[image.path] = key;
      const file = join(outDir, image.path);
      if (existsSync(file) && (pngTag(readFileSync(file)) ?? cache[image.path]) === key) {
        skipped += 1;
        continue;
      }
      writeText(file, tagPng(await renderPng(image.node(), fonts), key));
      rendered += 1;
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, availableParallelism()) }, worker));

  const removed = removeStale(outDir, new Set(images.map((image) => image.path)));
  writeJson(cacheFile, Object.fromEntries(Object.entries(next).sort(([a], [b]) => (a < b ? -1 : 1))));
  return { rendered, skipped, removed };
}

export interface OgDeps {
  webDir?: string;
  cacheFile?: string;
}

export async function main(
  env: Record<string, string | undefined> = process.env,
  deps: OgDeps = {},
): Promise<number> {
  const webDir = deps.webDir ?? WEB_DIR;
  const generated = join(webDir, 'src', 'generated');
  const board = readJsonIfExists<LeaderboardData>(join(generated, 'leaderboard.json'));
  const pages = readJsonIfExists<SkillPageData[]>(join(generated, 'skill-pages.json'));
  if (!board || !pages) throw new Error('no generated site data: run "sitedata" first');
  const site =
    readJsonIfExists<{ site: string }>(join(generated, 'site.json'))?.site ??
    loadOrigins(krEnv(env.KR_ENV)).site;

  const started = performance.now();
  const images = imageList(new URL(site).host, board, pages);
  const result = await renderAll(images, join(webDir, 'public', 'og'), deps.cacheFile ?? OG_CACHE_FILE);
  console.log(
    `og: ${result.rendered} rendered, ${result.skipped} unchanged, ${result.removed} removed ` +
      `in ${((performance.now() - started) / 1000).toFixed(1)} s`,
  );
  return 0;
}

if (isMain(import.meta.url)) runMain(() => main());
