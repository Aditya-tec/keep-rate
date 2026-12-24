// All D1 access. Budget (spec 7.2 step 12): at most 4 queries per stored submission and never more than 3
// written rows. Only a refused one (a lost race, or the storage budget spent) costs one more, read-only, query.
import { UnavailableError } from './errors';

/** The columns an update replaces: every column except the key, contributor_no and first_day. */
export const MUTABLE_COLUMNS = [
  'updated_day',
  'updated_minute',
  'client',
  'sources',
  'observed_days',
  'active_days',
  'net_bucket',
  'n_installed',
  'n_eligible',
  'n_used',
  'n_unmatched',
  'skills_sig',
  'skills',
  'ids_verified',
] as const;

export type SnapshotValues = Record<(typeof MUTABLE_COLUMNS)[number], string | number>;

/** A stored row without install_hash, which never leaves the database. */
export interface StoredSnapshot {
  contributor_no: number;
  first_day: string;
  updated_day: string;
  updated_minute: number;
  client: string;
  sources: number;
  observed_days: number;
  active_days: number;
  net_bucket: number;
  n_installed: number;
  n_eligible: number;
  n_used: number;
  n_unmatched: number;
  skills_sig: string;
  /** JSON array of arrays, see skills-column.ts. */
  skills: string;
  ids_verified: number;
}

const READ_COLUMNS = ['contributor_no', 'first_day', ...MUTABLE_COLUMNS].join(', ');

// ?1 is the install hash and ?2.. follow MUTABLE_COLUMNS, in both statements.
const SET_PARAMETERS = MUTABLE_COLUMNS.map((column, i) => `${column} = ?${i + 2}`).join(', ');
const UPDATE_SQL = `UPDATE snapshots SET ${SET_PARAMETERS} WHERE install_hash = ?1 AND updated_minute <= ?${
  MUTABLE_COLUMNS.length + 2
}`;

// The storage budget (ADR-023) is a ring of 24 counter rows, "stored_bytes:00" to ":23", one per hour of the
// day. A row holds `epochHour * HOUR_SLOT + bytes`, so it starts again from zero when its hour comes round the
// next day: nothing needs cleaning up. New installs and rows that grow are charged to it; a submission fits
// when both its hour and the last 24 hours stay within their caps.
const HOUR_SLOT = 1_000_000_000;

/** The columns of a row besides `skills`, generously. */
const ROW_OVERHEAD_BYTES = 256;
/** SQLite's page size. Rows take disk a page at a time, so new rows and growth are charged in whole pages. */
const PAGE_BYTES = 4096;
const wholePages = (bytes: number) => Math.ceil(bytes / PAGE_BYTES) * PAGE_BYTES;

/** SQL that is true when `bytes` more fit. The arguments are parameters such as "?3". */
function fits(name: string, base: string, bytes: string, perHour: string, perDay: string): string {
  return `COALESCE((SELECT value - ${base} FROM counters
  WHERE name = ${name} AND value >= ${base} AND value < ${base} + ${HOUR_SLOT}), 0) + ${bytes} <= ${perHour}
AND COALESCE((SELECT SUM(value % ${HOUR_SLOT}) FROM counters WHERE name GLOB 'stored_bytes:*'
  AND value >= ${base} - ${23 * HOUR_SLOT} AND value < ${base} + ${HOUR_SLOT}), 0) + ${bytes} <= ${perDay}`;
}

/** Adds ?3 bytes to the row named ?1 of the hour ?2 (epochHour * HOUR_SLOT), if `condition` holds. */
const charge = (
  condition: string,
) => `INSERT INTO counters (name, value) SELECT ?1, ?2 + ?3 WHERE ${condition}
ON CONFLICT(name) DO UPDATE
SET value = CASE WHEN value >= ?2 AND value < ?2 + ${HOUR_SLOT} THEN value + ?3 ELSE excluded.value END`;

const FIRST_DAY_PARAMETER = MUTABLE_COLUMNS.length + 2;
const at = (offset: number) => `?${FIRST_DAY_PARAMETER + offset}`;

// A new install is three statements in one transaction: the row, its charge, the contributor counter. The row
// takes the number after the counter's, which is how the other two know that this batch inserted it: no
// committed row is ahead of the counter. DO NOTHING, not an update, so that the loser of a race cannot get past
// the per-install throttle.
const INSERT_SQL = `INSERT INTO snapshots (install_hash, contributor_no, first_day, ${MUTABLE_COLUMNS.join(', ')})
SELECT ?1, (SELECT value FROM counters WHERE name = 'contributor_no') + 1, ${at(0)}, ${MUTABLE_COLUMNS.map(
  (_, i) => `?${i + 2}`,
).join(', ')}
WHERE ${fits(at(1), at(2), at(3), at(4), at(5))}
ON CONFLICT(install_hash) DO NOTHING
RETURNING contributor_no`;

const INSTALL_CHARGE_SQL = charge(`EXISTS (SELECT 1 FROM snapshots WHERE install_hash = ?4
AND contributor_no = (SELECT value FROM counters WHERE name = 'contributor_no') + 1)`);

const NEXT_CONTRIBUTOR_SQL = `UPDATE counters SET value = value + 1 WHERE name = 'contributor_no'
AND EXISTS (SELECT 1 FROM snapshots WHERE install_hash = ?1 AND contributor_no = counters.value + 1)`;

// An update whose row grows: the same guard, plus the budget for the growth, then the charge. changes() is 1
// only when the statement before it (the update) wrote the row.
const GROW_SQL = `${UPDATE_SQL} AND ${fits(at(1), at(2), at(3), at(4), at(5))}`;
const GROWTH_CHARGE_SQL = charge('changes() = 1');

function ordered(values: SnapshotValues): (string | number)[] {
  return MUTABLE_COLUMNS.map((column) => values[column]);
}

async function query<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw new UnavailableError('database query failed', error);
  }
}

export interface InstallState {
  updated_minute: number;
  contributor_no: number;
  /** Length of the stored `skills` column, which is ASCII: its size in bytes. */
  size: number;
}

export async function findInstall(db: D1Database, hash: string): Promise<InstallState | undefined> {
  const result = await query(() =>
    db
      .prepare(
        'SELECT updated_minute, contributor_no, length(skills) AS size FROM snapshots WHERE install_hash = ?1',
      )
      .bind(hash)
      .all<InstallState>(),
  );
  return result.results[0];
}

export interface StorageBudget {
  /** floor(unix seconds / 3600). */
  epochHour: number;
  /** Bytes that may be added in that hour. */
  perHour: number;
  /** Bytes that may be added in that hour and the 23 before it. */
  perDay: number;
  /** What a new install is charged at least, so that small rows are not nearly free. */
  minCharge: number;
}

/** The ring row of the budget's hour, and the value its bytes are counted from. */
function hourRow({ epochHour }: StorageBudget): [name: string, base: number] {
  return [`stored_bytes:${String(epochHour % 24).padStart(2, '0')}`, epochHour * HOUR_SLOT];
}

/**
 * Updates a row. False when nothing was written: the row was updated more recently than `notAfterMinute` (a
 * racing request won), or it would grow and the budget is spent. An update that does not grow the row is never
 * held back by the budget; one that does is charged its growth in whole pages, writing two rows.
 */
export async function updateInstall(
  db: D1Database,
  hash: string,
  values: SnapshotValues,
  notAfterMinute: number,
  storedSize: number,
  budget: StorageBudget,
): Promise<boolean> {
  const growth = String(values.skills).length - storedSize;
  const bound = [hash, ...ordered(values), notAfterMinute];
  if (growth <= 0) {
    const result = await query(() =>
      db
        .prepare(UPDATE_SQL)
        .bind(...bound)
        .run(),
    );
    return result.meta.changes > 0;
  }
  const [name, base] = hourRow(budget);
  const bytes = wholePages(growth);
  const results = await query(() =>
    db.batch([
      db.prepare(GROW_SQL).bind(...bound, name, base, bytes, budget.perHour, budget.perDay),
      db.prepare(GROWTH_CHARGE_SQL).bind(name, base, bytes),
    ]),
  );
  return (results[0]?.meta.changes ?? 0) > 0;
}

/**
 * Inserts, charges the budget and takes the next contributor number, in one transaction. Undefined when
 * nothing was stored: the install exists already (a racing request inserted it first) or the budget is spent.
 * Neither takes a contributor number or writes anything.
 */
export async function insertInstall(
  db: D1Database,
  hash: string,
  firstDay: string,
  values: SnapshotValues,
  budget: StorageBudget,
): Promise<number | undefined> {
  const [name, base] = hourRow(budget);
  const bytes = Math.max(wholePages(String(values.skills).length + ROW_OVERHEAD_BYTES), budget.minCharge);
  const results = await query(() =>
    db.batch<{ contributor_no: number }>([
      db
        .prepare(INSERT_SQL)
        .bind(hash, ...ordered(values), firstDay, name, base, bytes, budget.perHour, budget.perDay),
      db.prepare(INSTALL_CHARGE_SQL).bind(name, base, bytes, hash),
      db.prepare(NEXT_CONTRIBUTOR_SQL).bind(hash),
    ]),
  );
  return results[0]?.results[0]?.contributor_no;
}

export async function readSnapshot(db: D1Database, hash: string): Promise<StoredSnapshot | undefined> {
  const result = await query(() =>
    db
      .prepare(`SELECT ${READ_COLUMNS} FROM snapshots WHERE install_hash = ?1`)
      .bind(hash)
      .all<StoredSnapshot>(),
  );
  return result.results[0];
}

/** True when a row existed. */
export async function deleteSnapshot(db: D1Database, hash: string): Promise<boolean> {
  const result = await query(() =>
    db.prepare('DELETE FROM snapshots WHERE install_hash = ?1').bind(hash).run(),
  );
  return result.meta.changes > 0;
}
