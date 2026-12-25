// Build-time only: reads the files written by `jobs sitedata` (docs/CONTRACTS.md).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BadgesIndex, LeaderboardData, ScatterData, SiteStats, SkillPageData } from '@keeprate/protocol';

declare const __KR_WEB_ROOT__: string;

export interface SiteInfo {
  env: 'production' | 'staging';
  site: string;
  api: string;
  generatedAt: string;
}

function readJson<T>(...parts: string[]): T {
  const file = join(__KR_WEB_ROOT__, ...parts);
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch (cause) {
    throw new Error(
      `Missing or invalid generated data: ${file}. Run sitedata first (see apps/web/README.md).`,
      {
        cause,
      },
    );
  }
}

export const siteInfo = () => readJson<SiteInfo>('src', 'generated', 'site.json');
export const leaderboard = () => readJson<LeaderboardData>('src', 'generated', 'leaderboard.json');
export const skillPages = () => readJson<SkillPageData[]>('src', 'generated', 'skill-pages.json');
export const scatter = () => readJson<ScatterData>('src', 'generated', 'scatter.json');
export const siteStats = () => readJson<SiteStats>('public', 'data', 'v1', 'stats.json');

let badges: Set<string> | undefined;

/** Slugs that have a badge file in this build: not every skill with a page has one. */
export function badgeSlugs(): Set<string> {
  badges ??= new Set(readJson<BadgesIndex>('public', 'data', 'v1', 'badges-index.json').map((b) => b.slug));
  return badges;
}
