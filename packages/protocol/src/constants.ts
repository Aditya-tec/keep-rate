// Spec 4.1. These are the only definitions; CLI, API, web and jobs import them.
export const PROTOCOL_VERSION = 1;
export const WINDOW_DAYS = 30; // share window (fixed)
export const MIN_SKILL_AGE_DAYS = 14; // "eligible" skill
export const MIN_ACTIVE_DAYS = 5; // contributor activity filter (aggregation)
export const MIN_OBSERVED_DAYS = 14; // aggregation filter
export const PUBLISH_MIN_N = 25; // per-skill stats published at n >= 25
export const PUBLISH_MIN_NETS = 10; // ... and >= 10 distinct network buckets
export const PROGRESS_MIN_N = 5; // "unlocking x/25" shown from n >= 5
export const DISTRIBUTION_MIN_TOTAL = 200; // percentiles published when >= 200 eligible installs
export const PROBATION_DAYS = 2; // installs first seen < 2 UTC days ago are excluded (24-48 h)
export const RETENTION_DAYS = 120; // snapshots not refreshed in 120d are deleted
export const MAX_PAYLOAD_BYTES = 32 * 1024;
export const MAX_SKILLS_IN_PAYLOAD = 400;
export const POW_DEFAULT_BITS = 22; // config may set 16..28
export const SUBMIT_THROTTLE_MINUTES = 10; // per install
export const RECEIPT_MAX_ITEMS = 60;
export const BADGE_MIN_N = 5; // a skill gets a badge file from n >= 5 contributors
export const FOUNDING_MAX = 1000; // contributors #1..#1000 are "founding contributors"
export const DESCRIPTION_CAP = 1536; // description + when_to_use cut in Claude Code's listing

// Format versions. Any change to a data contract bumps one of these.
export const SCHEMA_VERSION = 1; // `schema` field of manifest.json, catalog.json, config.json
export const PAYLOAD_VERSION = 1; // submission payload `v`
export const RECEIPT_VERSION = 1; // receipt fragment `v` and prefix

// Spec 4.2 (exact regex). Use isValidSkillId(), which also rejects ".." segments, leading "/" and "//".
export const SKILL_ID_REGEX = /^gh:[a-z0-9](?:[a-z0-9-]{0,38})\/[a-z0-9._-]{1,100}:[A-Za-z0-9._/-]{1,200}$/;

export const FRONTMATTER_MAX_CHARS = 64 * 1024;
export const NAME_MAX_CHARS = 64; // spec 6.6
export const MESSAGE_MAX_CHARS = 200; // config.message
export const MANIFEST_MAX_AGE_DAYS = 14;
export const MANIFEST_MAX_FUTURE_DAYS = 1;
