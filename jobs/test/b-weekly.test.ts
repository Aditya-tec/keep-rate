import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { openMemoryDb, sqliteQuery } from '../src/aggregate/sqlite';
import { main, moderationLog, weeklyCsv } from '../src/aggregate/weekly-export';

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'kr-week-'));
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const entry = (id: number, target: string, action: 'flag' | 'exclude' | 'clear', reason = 'why') => ({
  id,
  created_at: '2026-12-22T00:00:00.000Z',
  target_type: 'skill' as const,
  target,
  action,
  reason,
});

describe('weekly export', () => {
  it('lists published, unmoderated skills with a licence header', () => {
    const csv = weeklyCsv(
      '2026-W52',
      [
        { skill_id: 'gh:a/b:ok', n: 50, kept: 31 },
        { skill_id: 'gh:a/b:small', n: 24, kept: 1 },
        { skill_id: 'gh:a/b:flagged', n: 90, kept: 9 },
        { skill_id: 'gh:a/b:excluded', n: 90, kept: 9 },
        { skill_id: 'gh:a/b:cleared', n: 25, kept: 25 },
      ],
      [
        entry(1, 'gh:a/b:flagged', 'flag'),
        entry(2, 'gh:a/b:excluded', 'exclude'),
        entry(3, 'gh:a/b:cleared', 'flag'),
        entry(4, 'gh:a/b:cleared', 'clear'),
      ],
    );
    const lines = csv.trimEnd().split('\n');
    expect(lines[1]).toContain('CC BY 4.0');
    expect(lines[2]).toBe('iso_week,skill_id,n,kept,keep,wilson_lower,wilson_upper');
    expect(lines.slice(3)).toEqual([
      expect.stringMatching(/^2026-W52,gh:a\/b:ok,50,31,0\.6200,0\.\d{4},0\.\d{4}$/),
      expect.stringMatching(/^2026-W52,gh:a\/b:cleared,25,25,1\.0000,/),
    ]);
  });

  it('renders the moderation table as markdown, escaping cell breaks', () => {
    const log = moderationLog([entry(1, 'gh:a/b:s', 'flag', 'x | <img>')]);
    expect(log).toContain('# Moderation log');
    expect(log).toContain('| 2026-12-22T00:00:00.000Z | skill | gh:a/b:s | flag | x \\| &lt;img> |');
  });

  it('exports the current ISO week from the database', async () => {
    const db = openMemoryDb();
    db.exec(
      "INSERT INTO aggregates_weekly VALUES ('2026-W52','gh:a/b:s',40,20), ('2026-W51','gh:a/b:old',40,20)",
    );
    await main({ query: sqliteQuery(db), outDir: dir, now: new Date('2026-12-24T00:00:00Z') });
    const csv = readFileSync(join(dir, 'aggregates', '2026-W52.csv'), 'utf8');
    expect(csv).toContain('gh:a/b:s,40,20');
    expect(csv).not.toContain('old');
    expect(readFileSync(join(dir, 'moderation-log.md'), 'utf8')).toContain('| Date (UTC) |');
  });
});
