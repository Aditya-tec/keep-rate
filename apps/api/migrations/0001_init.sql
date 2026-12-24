CREATE TABLE snapshots (
  install_hash   TEXT PRIMARY KEY,       -- hex HMAC-SHA256(KR_PEPPER, secret)
  contributor_no INTEGER NOT NULL,
  first_day      TEXT NOT NULL,          -- 'YYYY-MM-DD' UTC
  updated_day    TEXT NOT NULL,
  updated_minute INTEGER NOT NULL,       -- floor(unix/60), throttling only
  client         TEXT NOT NULL,          -- 'cli/1.0' (major.minor only)
  sources        INTEGER NOT NULL,
  observed_days  INTEGER NOT NULL,
  active_days    INTEGER NOT NULL,
  net_bucket     INTEGER NOT NULL,       -- 0..65535
  n_installed    INTEGER NOT NULL,
  n_eligible     INTEGER NOT NULL,
  n_used         INTEGER NOT NULL,
  n_unmatched    INTEGER NOT NULL,
  skills_sig     TEXT NOT NULL,
  skills         TEXT NOT NULL,          -- validated compact JSON array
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
