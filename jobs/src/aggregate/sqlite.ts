// An in-memory stand-in for D1 (node:sqlite), so fixtures and tests run the real aggregation SQL.
import { DatabaseSync } from 'node:sqlite';
import type { QueryFn } from './queries';

/** Spec 7.3. Production is migrated from apps/api/migrations; this copy is only for in-memory use. */
export const SCHEMA_SQL = `
CREATE TABLE snapshots (
  install_hash   TEXT PRIMARY KEY,
  contributor_no INTEGER NOT NULL,
  first_day      TEXT NOT NULL,
  updated_day    TEXT NOT NULL,
  updated_minute INTEGER NOT NULL,
  client         TEXT NOT NULL,
  sources        INTEGER NOT NULL,
  observed_days  INTEGER NOT NULL,
  active_days    INTEGER NOT NULL,
  net_bucket     INTEGER NOT NULL,
  n_installed    INTEGER NOT NULL,
  n_eligible     INTEGER NOT NULL,
  n_used         INTEGER NOT NULL,
  n_unmatched    INTEGER NOT NULL,
  skills_sig     TEXT NOT NULL,
  skills         TEXT NOT NULL,
  ids_verified   INTEGER NOT NULL DEFAULT 1
) STRICT, WITHOUT ROWID;
CREATE TABLE counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL) STRICT, WITHOUT ROWID;
INSERT INTO counters (name, value) VALUES ('contributor_no', 0);
CREATE TABLE moderation (
  id INTEGER PRIMARY KEY,
  created_at TEXT NOT NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('skill','sig','net')),
  target TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('flag','exclude','clear')),
  reason TEXT NOT NULL
) STRICT;
CREATE TABLE aggregates_weekly (
  iso_week TEXT NOT NULL, skill_id TEXT NOT NULL, n INTEGER NOT NULL, kept INTEGER NOT NULL,
  PRIMARY KEY (iso_week, skill_id)
) STRICT, WITHOUT ROWID;
CREATE TABLE badges_ever (
  slug TEXT PRIMARY KEY, skill_id TEXT NOT NULL, first_day TEXT NOT NULL
) STRICT, WITHOUT ROWID;
`;

export function openMemoryDb(schema: string = SCHEMA_SQL): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(schema);
  return db;
}

export function sqliteQuery(db: DatabaseSync): QueryFn {
  return async <T>(sql: string, params: readonly (string | number | null)[] = []) =>
    db.prepare(sql).all(...params) as T[];
}

/** snapshots.skills stores each skill as [id, u, c, e, m]; these are the codes of `m`. */
export const STORED_METHODS = ['fp', 'lock', 'plugin'] as const;

export function storedSkills(skills: SnapshotInsert['skills']): string {
  return JSON.stringify(
    skills.map((s) => [s.id, s.u, s.c, s.e, Math.max(0, STORED_METHODS.indexOf(s.m as 'fp'))]),
  );
}

export interface SnapshotInsert {
  installHash: string;
  firstDay: string;
  updatedDay: string;
  netBucket: number;
  skillsSig: string;
  skills: { id: string; u: number; c: number; e: number; m: string }[];
  installed?: number;
  eligible?: number;
  used?: number;
  observedDays?: number;
  activeDays?: number;
}

export function insertSnapshots(db: DatabaseSync, rows: readonly SnapshotInsert[]): void {
  const insert = db.prepare(
    `INSERT INTO snapshots (install_hash, contributor_no, first_day, updated_day, updated_minute, client,
       sources, observed_days, active_days, net_bucket, n_installed, n_eligible, n_used, n_unmatched,
       skills_sig, skills)
     VALUES (?, ?, ?, ?, 0, 'cli/1.0', 3, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
  );
  db.exec('BEGIN');
  rows.forEach((row, i) => {
    const eligible = row.eligible ?? row.skills.filter((s) => s.e === 1).length;
    insert.run(
      row.installHash,
      i + 1,
      row.firstDay,
      row.updatedDay,
      row.observedDays ?? 30,
      row.activeDays ?? 10,
      row.netBucket,
      row.installed ?? row.skills.length,
      eligible,
      row.used ?? row.skills.filter((s) => s.e === 1 && s.u === 1).length,
      row.skillsSig,
      storedSkills(row.skills),
    );
  });
  db.exec('COMMIT');
}
