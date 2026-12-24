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
  /** Bytes that new installs and growing rows may add per UTC hour (ADR-023). Default 4000000. */
  KR_NEW_INSTALL_BYTES_PER_HOUR?: string;
  /** The same over a rolling 24 hours. Default 60000000. */
  KR_NEW_INSTALL_BYTES_PER_DAY?: string;
  /** What a new install is charged at least. Default 4096. */
  KR_NEW_INSTALL_MIN_CHARGE_BYTES?: string;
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

/** A missing or unreadable value falls back to the default; "0" stores nothing new. */
export function storageCaps(env: Env): { perHour: number; perDay: number; minCharge: number } {
  const read = (text: string | undefined, fallback: number) =>
    /^\d{1,9}$/.test(text ?? '') ? Number(text) : fallback;
  return {
    perHour: read(env.KR_NEW_INSTALL_BYTES_PER_HOUR, 4_000_000),
    perDay: read(env.KR_NEW_INSTALL_BYTES_PER_DAY, 60_000_000),
    minCharge: read(env.KR_NEW_INSTALL_MIN_CHARGE_BYTES, 4096),
  };
}

export function minClientVersion(env: Env): string {
  return env.KR_MIN_CLIENT?.trim() || '1.0.0';
}
