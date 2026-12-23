// Spec 4.8: submission payload v1.
import { MAX_PAYLOAD_BYTES, MAX_SKILLS_IN_PAYLOAD, PAYLOAD_VERSION, WINDOW_DAYS } from './constants';
import { toHex, utf8Encode } from './encoding';
import { isValidSkillId } from './ids';
import { type HashFn, sha256, sha256Sync } from './sha256';
import { isClientId } from './version';

export const OBSERVED_BUCKETS = [0, 7, 14, 30] as const;
export const ACTIVE_BUCKETS = [0, 1, 5, 10, 20] as const;
export const UNMATCHED_BUCKETS = ACTIVE_BUCKETS;
export const USE_COUNT_BUCKETS = [0, 1, 2, 3, 4] as const;
export const MATCH_METHODS = ['plugin', 'lock', 'fp'] as const; // 'fuzzy' is reserved for P2
export const SOURCE_FLAGS = { skillUsage: 1, transcripts: 2, plugins: 4, lock: 8 } as const;
export const MAX_SOURCES = 15;
export const MAX_TOTAL = 999;

export type ObservedBucket = (typeof OBSERVED_BUCKETS)[number];
export type ActiveBucket = (typeof ACTIVE_BUCKETS)[number];
export type UnmatchedBucket = ActiveBucket;
export type UseCountBucket = (typeof USE_COUNT_BUCKETS)[number];
export type MatchMethod = (typeof MATCH_METHODS)[number];
export type Flag = 0 | 1;

export interface PayloadSkill {
  id: string;
  u: Flag;
  c: UseCountBucket;
  e: Flag;
  m: MatchMethod;
}

export interface PayloadTotals {
  installed: number;
  eligible: number;
  used: number;
}

export interface PayloadV1 {
  v: 1;
  client: string;
  window: 30;
  observed: ObservedBucket;
  active: ActiveBucket;
  sources: number;
  totals: PayloadTotals;
  unmatched: UnmatchedBucket;
  skills: PayloadSkill[];
}

// The buckets are monotonic. NaN and negative input fall in the lowest bucket.

export function bucketObserved(days: number): ObservedBucket {
  if (days >= 30) return 30;
  if (days >= 14) return 14;
  return days >= 7 ? 7 : 0;
}

export function bucketActive(days: number): ActiveBucket {
  if (days >= 20) return 20;
  if (days >= 10) return 10;
  if (days >= 5) return 5;
  return days >= 1 ? 1 : 0;
}

export function bucketUnmatched(n: number): UnmatchedBucket {
  return bucketActive(n);
}

/** 0 = 0, 1 = 1-2, 2 = 3-9, 3 = 10-29, 4 = 30+. */
export function bucketUseCount(n: number): UseCountBucket {
  if (n >= 30) return 4;
  if (n >= 10) return 3;
  if (n >= 3) return 2;
  return n >= 1 ? 1 : 0;
}

export type PayloadErrorCode =
  | 'client_mismatch'
  | 'duplicate'
  | 'invariant'
  | 'missing'
  | 'pattern'
  | 'range'
  | 'too_many'
  | 'type'
  | 'unknown_key'
  | 'value';

/** `path` is built from known key names and array indexes only; it never contains input values. */
export interface PayloadError {
  ok: false;
  path: string;
  code: PayloadErrorCode;
}

export type PayloadValidation = { ok: true; value: PayloadV1 } | PayloadError;

export interface ValidatePayloadOptions {
  /** The X-KeepRate-Client header. When given (even as null), `client` must equal it. */
  clientHeader?: string | null | undefined;
}

// Internal control flow: the checks below throw and validatePayload turns that into a result.
class Invalid {
  constructor(
    readonly path: string,
    readonly code: PayloadErrorCode,
  ) {}
}

function fail(path: string, code: PayloadErrorCode): never {
  throw new Invalid(path, code);
}

function record(value: unknown, path: string, keys: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(path || '$', 'type');
  const object = value as Record<string, unknown>;
  // The unknown key itself is input, so the error names the containing object only.
  if (Object.keys(object).some((key) => !keys.includes(key))) fail(path || '$', 'unknown_key');
  for (const key of keys) {
    if (!Object.hasOwn(object, key)) fail(path ? `${path}.${key}` : key, 'missing');
  }
  return object;
}

function integer(value: unknown, path: string, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) fail(path, 'type');
  if (value < 0 || value > max) fail(path, 'range');
  return value + 0; // normalise -0
}

function oneOf<T>(value: unknown, path: string, allowed: readonly T[]): T {
  if (typeof value !== typeof allowed[0]) fail(path, 'type');
  if (!(allowed as readonly unknown[]).includes(value)) fail(path, 'value');
  return value as T;
}

const TOP_KEYS = [
  'v',
  'client',
  'window',
  'observed',
  'active',
  'sources',
  'totals',
  'unmatched',
  'skills',
] as const;
const TOTAL_KEYS = ['installed', 'eligible', 'used'] as const;
const SKILL_KEYS = ['id', 'u', 'c', 'e', 'm'] as const;

function checkPayload(input: unknown, options: ValidatePayloadOptions): PayloadV1 {
  const top = record(input, '', TOP_KEYS);
  const v = oneOf(top.v, 'v', [PAYLOAD_VERSION as 1]);
  if (typeof top.client !== 'string') fail('client', 'type');
  if (!isClientId(top.client)) fail('client', 'pattern');
  if (options.clientHeader !== undefined && options.clientHeader !== top.client) {
    fail('client', 'client_mismatch');
  }
  const window = oneOf(top.window, 'window', [WINDOW_DAYS as 30]);
  const observed = oneOf(top.observed, 'observed', OBSERVED_BUCKETS);
  const active = oneOf(top.active, 'active', ACTIVE_BUCKETS);
  const sources = integer(top.sources, 'sources', MAX_SOURCES);

  const rawTotals = record(top.totals, 'totals', TOTAL_KEYS);
  const totals: PayloadTotals = {
    installed: integer(rawTotals.installed, 'totals.installed', MAX_TOTAL),
    eligible: integer(rawTotals.eligible, 'totals.eligible', MAX_TOTAL),
    used: integer(rawTotals.used, 'totals.used', MAX_TOTAL),
  };
  if (totals.eligible > totals.installed) fail('totals.eligible', 'invariant');
  if (totals.used > totals.eligible) fail('totals.used', 'invariant');

  const unmatched = oneOf(top.unmatched, 'unmatched', UNMATCHED_BUCKETS);

  if (!Array.isArray(top.skills)) fail('skills', 'type');
  if (top.skills.length > MAX_SKILLS_IN_PAYLOAD) fail('skills', 'too_many');
  const seen = new Set<string>();
  let usedEligible = 0;
  const skills = Array.from(top.skills as unknown[], (item, index): PayloadSkill => {
    const path = `skills[${index}]`;
    const raw = record(item, path, SKILL_KEYS);
    if (typeof raw.id !== 'string') fail(`${path}.id`, 'type');
    if (!isValidSkillId(raw.id)) fail(`${path}.id`, 'pattern');
    if (seen.has(raw.id)) fail(`${path}.id`, 'duplicate');
    seen.add(raw.id);
    const skill: PayloadSkill = {
      id: raw.id,
      u: oneOf<Flag>(raw.u, `${path}.u`, [0, 1]),
      c: oneOf(raw.c, `${path}.c`, USE_COUNT_BUCKETS),
      e: oneOf<Flag>(raw.e, `${path}.e`, [0, 1]),
      m: oneOf(raw.m, `${path}.m`, MATCH_METHODS),
    };
    if (skill.u === 1 && skill.e === 1) usedEligible++;
    return skill;
  });
  if (usedEligible > totals.used) fail('totals.used', 'invariant');

  return { v, client: top.client, window, observed, active, sources, totals, unmatched, skills };
}

/** Strict validation. Returns a fresh object with canonical key order, or the first error. */
export function validatePayload(input: unknown, options: ValidatePayloadOptions = {}): PayloadValidation {
  try {
    return { ok: true, value: checkPayload(input, options) };
  } catch (error) {
    // Anything else (for example a throwing getter on a hand-built object) is reported as a type error.
    const invalid = error instanceof Invalid ? error : new Invalid('$', 'type');
    return { ok: false, path: invalid.path, code: invalid.code };
  }
}

/**
 * Compact JSON with a fixed key order. Send exactly these bytes, so that the hash shown to the user,
 * the proof-of-work body hash and the request body all agree.
 */
export function canonicalPayloadJson(payload: PayloadV1): string {
  const { v, client, window, observed, active, sources, totals, unmatched, skills } = payload;
  return JSON.stringify({
    v,
    client,
    window,
    observed,
    active,
    sources,
    totals: { installed: totals.installed, eligible: totals.eligible, used: totals.used },
    unmatched,
    skills: skills.map(({ id, u, c, e, m }) => ({ id, u, c, e, m })),
  });
}

/** hex SHA-256 of the canonical bytes. */
export async function payloadHash(payload: PayloadV1): Promise<string> {
  return toHex(await sha256(utf8Encode(canonicalPayloadJson(payload))));
}

export function payloadHashSync(payload: PayloadV1, hash: HashFn = sha256Sync): string {
  return toHex(hash(utf8Encode(canonicalPayloadJson(payload))));
}

/** First 16 hex of SHA-256 over the sorted IDs joined by "\n" (spec 7.2 step 10). */
export async function skillsSignature(ids: Iterable<string>): Promise<string> {
  return toHex(await sha256(utf8Encode([...ids].sort().join('\n')))).slice(0, 16);
}

export interface PayloadSkillInput {
  id: string;
  used: boolean;
  /** Uses in the window; bucketed here. */
  uses: number;
  eligible: boolean;
  method: MatchMethod;
}

export interface PayloadInput {
  client: string;
  /** Raw day counts; bucketed here. */
  observedDays: number;
  activeDays: number;
  /** OR of SOURCE_FLAGS. */
  sources: number;
  totals: PayloadTotals;
  /** Raw count of private/unknown skills; bucketed here. */
  unmatched: number;
  skills: Iterable<PayloadSkillInput>;
}

function clamp(value: number, max: number): number {
  return value > 0 ? Math.min(Math.floor(value), max) : 0;
}

/**
 * Turns local analysis results into a payload that always passes validatePayload():
 * - invalid IDs are dropped; duplicate IDs are merged (used/eligible OR-ed, highest use count);
 * - skills are sorted by ID, so the same machine state gives the same bytes;
 * - totals are clamped to 0..999 and raised if needed to stay consistent with the skill list;
 * - over 400 skills or 32 KiB, ineligible skills are dropped first, then from the end of the ID order.
 *   The choice never depends on usage, so it cannot bias keep rates.
 * Throws TypeError only when `client` is not a valid client ID.
 */
export function buildPayload(input: PayloadInput): PayloadV1 {
  if (!isClientId(input.client)) throw new TypeError('invalid client id');

  const merged = new Map<string, PayloadSkill>();
  for (const skill of input.skills) {
    if (!isValidSkillId(skill.id)) continue;
    const next: PayloadSkill = {
      id: skill.id,
      u: skill.used ? 1 : 0,
      c: bucketUseCount(skill.uses),
      e: skill.eligible ? 1 : 0,
      m: skill.method,
    };
    const previous = merged.get(skill.id);
    if (previous) {
      next.u = next.u || previous.u;
      next.e = next.e || previous.e;
      next.c = Math.max(next.c, previous.c) as UseCountBucket;
      next.m = MATCH_METHODS[
        Math.min(MATCH_METHODS.indexOf(next.m), MATCH_METHODS.indexOf(previous.m))
      ] as MatchMethod;
    }
    merged.set(skill.id, next);
  }
  // Map keys are unique, so the comparison never sees two equal ids.
  const sorted = [...merged.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
  const byPriority = [...sorted.filter((s) => s.e === 1), ...sorted.filter((s) => s.e === 0)];

  const payload: PayloadV1 = {
    v: 1,
    client: input.client,
    window: 30,
    observed: bucketObserved(input.observedDays),
    active: bucketActive(input.activeDays),
    sources: clamp(input.sources, MAX_SOURCES),
    totals: { installed: MAX_TOTAL, eligible: MAX_TOTAL, used: MAX_TOTAL },
    unmatched: bucketUnmatched(input.unmatched),
    skills: [],
  };

  // Totals are written afterwards and never longer than the 999 placeholders, so the size stays in bounds.
  let size = utf8Encode(canonicalPayloadJson(payload)).length;
  const kept = new Set<PayloadSkill>();
  for (const skill of byPriority.slice(0, MAX_SKILLS_IN_PAYLOAD)) {
    const added = utf8Encode(JSON.stringify(skill)).length + (kept.size > 0 ? 1 : 0);
    if (size + added > MAX_PAYLOAD_BYTES) break;
    size += added;
    kept.add(skill);
  }
  payload.skills = sorted.filter((s) => kept.has(s));

  const usedEligible = payload.skills.filter((s) => s.u === 1 && s.e === 1).length;
  const installed = clamp(input.totals.installed, MAX_TOTAL);
  const eligible = Math.min(clamp(input.totals.eligible, MAX_TOTAL), installed);
  const used = Math.min(clamp(input.totals.used, MAX_TOTAL), eligible);
  payload.totals.used = Math.max(used, usedEligible);
  payload.totals.eligible = Math.max(eligible, payload.totals.used);
  payload.totals.installed = Math.max(installed, payload.totals.eligible);
  return payload;
}
