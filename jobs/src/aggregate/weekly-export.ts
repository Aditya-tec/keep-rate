// pnpm weekly-export: spec 8.2 step 12. Writes data/aggregates/<ISO-week>.csv (published stats only,
// CC BY 4.0) and data/moderation-log.md; the workflow copies data/ to the `data` branch.
import { join } from 'node:path';
import { PUBLISH_MIN_N, wilson } from '@keeprate/protocol';
import { LOG_HEADER, logLine } from '../admin/moderate';
import { writeText } from '../lib/files';
import { isMain, runMain } from '../lib/main';
import { REPO_ROOT } from '../lib/paths';
import { isoWeek, resolveModeration } from './compute';
import { d1, loadModeration, type QueryFn } from './queries';
import type { ModerationRow } from './types';

export interface WeeklyRow {
  skill_id: string;
  n: number;
  kept: number;
}

export function weeklyCsv(
  week: string,
  rows: readonly WeeklyRow[],
  moderation: readonly ModerationRow[],
): string {
  const latest = resolveModeration(moderation);
  const lines = [
    `# KeepRate keep rates for ISO week ${week}. Published skills only.`,
    '# License: CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). Credit: KeepRate.',
    'iso_week,skill_id,n,kept,keep,wilson_lower,wilson_upper',
  ];
  for (const { skill_id, n, kept } of rows) {
    const action = latest.get(`skill:${skill_id}`)?.action;
    // A skill flagged or excluded after its numbers were stored is not published again.
    if (n < PUBLISH_MIN_N || action === 'flag' || action === 'exclude') continue;
    const { p, lower, upper } = wilson(kept, n);
    // Catalog ids contain no comma, quote or newline, and start with "gh:" (no spreadsheet formulas).
    lines.push([week, skill_id, n, kept, p.toFixed(4), lower.toFixed(4), upper.toFixed(4)].join(','));
  }
  return `${lines.join('\n')}\n`;
}

export function moderationLog(rows: readonly ModerationRow[]): string {
  return (
    LOG_HEADER +
    rows
      .map((row) =>
        logLine(
          { targetType: row.target_type, target: row.target, action: row.action, reason: row.reason },
          row.created_at,
        ),
      )
      .join('')
  );
}

export interface WeeklyDeps {
  query?: QueryFn;
  outDir?: string;
  now?: Date;
}

export async function main(deps: WeeklyDeps = {}): Promise<number> {
  const query = deps.query ?? d1;
  const week = isoWeek(deps.now ?? new Date());
  const moderation = await loadModeration(query);
  const rows = await query<WeeklyRow>(
    'SELECT skill_id, n, kept FROM aggregates_weekly WHERE iso_week = ?1 ORDER BY skill_id',
    [week],
  );
  const outDir = deps.outDir ?? join(REPO_ROOT, 'data');
  const csv = weeklyCsv(week, rows, moderation);
  writeText(join(outDir, 'aggregates', `${week}.csv`), csv);
  writeText(join(outDir, 'moderation-log.md'), moderationLog(moderation));
  // Numbers only: CI logs are public.
  console.log(
    `weekly-export: ${csv.split('\n').length - 4} skills for ${week}, ${moderation.length} log entries`,
  );
  return 0;
}

if (isMain(import.meta.url)) runMain(() => main());
