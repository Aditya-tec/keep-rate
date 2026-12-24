// All D1 access. Budget (spec 7.2 step 12): at most 4 queries and 3 written rows per submission.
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
  /** JSON array, as validated. */
  skills: string;
  ids_verified: number;
}

const READ_COLUMNS = ['contributor_no', 'first_day', ...MUTABLE_COLUMNS].join(', ');

// ?1 is the install hash and ?2.. follow MUTABLE_COLUMNS, in both statements.
const SET_PARAMETERS = MUTABLE_COLUMNS.map((column, i) => `${column} = ?${i + 2}`).join(', ');
const UPDATE_SQL = `UPDATE snapshots SET ${SET_PARAMETERS} WHERE install_hash = ?1 AND updated_minute <= ?${
  MUTABLE_COLUMNS.length + 2
}`;

const INSERT_SQL = `INSERT INTO snapshots (install_hash, contributor_no, first_day, ${MUTABLE_COLUMNS.join(', ')})
VALUES (?1, (SELECT value FROM counters WHERE name = 'contributor_no'), ?${MUTABLE_COLUMNS.length + 2}, ${MUTABLE_COLUMNS.map(
  (_, i) => `?${i + 2}`,
).join(', ')})
ON CONFLICT(install_hash) DO UPDATE SET ${MUTABLE_COLUMNS.map((c) => `${c} = excluded.${c}`).join(', ')}
RETURNING contributor_no`;

const NEXT_CONTRIBUTOR_SQL = "UPDATE counters SET value = value + 1 WHERE name = 'contributor_no'";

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
}

export async function findInstall(db: D1Database, hash: string): Promise<InstallState | undefined> {
  const result = await query(() =>
    db
      .prepare('SELECT updated_minute, contributor_no FROM snapshots WHERE install_hash = ?1')
      .bind(hash)
      .all<InstallState>(),
  );
  return result.results[0];
}

/** False when the row was updated more recently than `notAfterMinute` (a racing request won). */
export async function updateInstall(
  db: D1Database,
  hash: string,
  values: SnapshotValues,
  notAfterMinute: number,
): Promise<boolean> {
  const result = await query(() =>
    db
      .prepare(UPDATE_SQL)
      .bind(hash, ...ordered(values), notAfterMinute)
      .run(),
  );
  return result.meta.changes > 0;
}

/**
 * Takes the next contributor number and inserts, in one transaction. If a racing request inserted the
 * same install first, its number is returned and the one taken here is skipped (spec 7.2).
 */
export async function insertInstall(
  db: D1Database,
  hash: string,
  firstDay: string,
  values: SnapshotValues,
): Promise<number> {
  const results = await query(() =>
    db.batch<{ contributor_no: number }>([
      db.prepare(NEXT_CONTRIBUTOR_SQL),
      db.prepare(INSERT_SQL).bind(hash, ...ordered(values), firstDay),
    ]),
  );
  const number = results[1]?.results[0]?.contributor_no;
  if (number === undefined) throw new UnavailableError('insert returned no row');
  return number;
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
