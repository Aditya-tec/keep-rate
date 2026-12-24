// Bindings and variables of the Worker (spec 7.7) and the parsing of the plain-text ones.
import { POW_DEFAULT_BITS } from '@keeprate/protocol';

/** The part of the Workers Rate Limiting binding we use. Kept small so tests can stub it. */
export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  DB: D1Database;
  /** POST /v1/snapshot: 10 requests / 60 s per IP. */
  RL: RateLimiter;
  /** GET and DELETE /v1/snapshot: 20 requests / 60 s per IP. */
  RL_READ: RateLimiter;

  // Secrets (`wrangler secret put`), each base64 of at least 32 random bytes.
  KR_PEPPER: string;
  KR_NET_MASTER: string;
  KR_RL_KEY: string;

  // Plain variables (wrangler.toml).
  /** "staging" or "production" (default). Selects the key ring, and allows STAGING_SITE_ORIGIN. */
  KR_ENV?: string;
  KR_POW_BITS?: string;
  KR_MIN_CLIENT?: string;
  KR_SUBMISSIONS_PAUSED?: string;
  /** Short commit SHA reported by /v1/health. Empty means "use the SHA recorded by the build". */
  KR_VERSION?: string;
  /** Overrides the public keys embedded at build time (tests and local development). */
  KR_PUBLIC_KEYS_JSON?: string;
  SITE_ORIGIN: string;
  /** Honoured only when KR_ENV is "staging". */
  STAGING_SITE_ORIGIN?: string;
}

export function isStaging(env: Env): boolean {
  return env.KR_ENV === 'staging';
}

export function isPaused(env: Env): boolean {
  return env.KR_SUBMISSIONS_PAUSED?.trim().toLowerCase() === 'true';
}

/** Required proof-of-work bits. A missing or unreadable value falls back to the protocol default. */
export function powBits(env: Env): number {
  const text = env.KR_POW_BITS ?? '';
  if (!/^\d{1,2}$/.test(text) || Number(text) > 40) return POW_DEFAULT_BITS;
  return Number(text);
}

export function minClientVersion(env: Env): string {
  return env.KR_MIN_CLIENT?.trim() || '1.0.0';
}
