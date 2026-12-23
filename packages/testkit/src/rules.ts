/**
 * Independent reference implementation of the spec rules (4.3, 4.11, 4.12, 5.3, 5.4) used to derive
 * `expected`. Deliberately NOT imported from @keeprate/protocol, so tests compare two implementations.
 */
import { createHash } from 'node:crypto';
import type { Archetype, SkillOverride } from './types';

export const DAY_MS = 86_400_000;
export const WINDOW_DAYS = 30;
export const MIN_SKILL_AGE_DAYS = 14;
/** Transcript files whose mtime is older than now - (window + 5) days are skipped (spec 5.1.7). */
export const TRANSCRIPT_SKIP_DAYS = WINDOW_DAYS + 5;
export const DESCRIPTION_CAP = 1536;
export const MAX_LINE_BYTES = 16 * 1024 * 1024;

/** Default "now" of every generated home. */
export const DEFAULT_NOW_ISO = '2026-12-20T12:00:00.000Z';

export function startOfUtcDay(ms: number): number {
  return ms - (((ms % DAY_MS) + DAY_MS) % DAY_MS);
}

/**
 * Timestamp "n UTC calendar days ago", at `hour` o'clock UTC (so dates stay stable for any `now`).
 * n = 0 means one minute before now.
 */
export function timeAt(now: number, daysAgo: number, hour = 10): number {
  const today = startOfUtcDay(now);
  if (daysAgo <= 0) return Math.max(today, now - 60_000);
  return today - daysAgo * DAY_MS + hour * 3_600_000;
}

export function norm(s: string): string {
  return s
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/^\uFEFF/, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export function fingerprint(name: string, description: string): string {
  return createHash('sha256')
    .update(`kr-fp-v1\n${norm(name)}\n${norm(description)}`, 'utf8')
    .digest('hex')
    .slice(0, 32);
}

export interface TokenInput {
  name: string;
  description: string;
  whenToUse: string | null;
  override: SkillOverride;
  disableModelInvocation: boolean;
}

/** Spec 4.12. `len(name)` is the skill name, not the `plugin:skill` invoke name. */
export function estimateTokens(input: TokenInput): number {
  if (input.disableModelInvocation || input.override === 'off' || input.override === 'user-invocable-only') {
    return 0;
  }
  if (input.override === 'name-only') return Math.ceil((input.name.length + 24) / 4);
  const listing = input.whenToUse ? `${input.description} ${input.whenToUse}` : input.description;
  return Math.ceil((input.name.length + Math.min(listing.length, DESCRIPTION_CAP) + 24) / 4);
}

/** Spec 4.11, rules in order. */
export function archetypeFor(installed: number, eligible: number, used: number): Archetype {
  if (eligible < 3) return 'fresh';
  if (used === 0) return 'ghost';
  const keep = used / eligible;
  if (installed <= 5 && keep >= 0.6) return 'minimalist';
  if (installed >= 20 && keep >= 0.5) return 'power';
  if (keep >= 0.6) return 'curator';
  if (installed >= 15 && keep < 0.25) return 'hoarder';
  return 'collector';
}

export function bandFor(eligible: number, used: number): string {
  if (eligible < 3) return 'na';
  return `r${Math.min(9, Math.floor((used / eligible) * 10))}`;
}

export function observedBucket(days: number): 0 | 7 | 14 | 30 {
  if (days >= 30) return 30;
  if (days >= 14) return 14;
  if (days >= 7) return 7;
  return 0;
}

export function activeBucket(days: number): 0 | 1 | 5 | 10 | 20 {
  if (days >= 20) return 20;
  if (days >= 10) return 10;
  if (days >= 5) return 5;
  if (days >= 1) return 1;
  return 0;
}
