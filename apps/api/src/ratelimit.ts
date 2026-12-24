// The per-IP limiter step shared by both routes. The key is an HMAC, so the binding never sees an IP.
import type { Env, RateLimiter } from './env';
import { UnavailableError } from './errors';
import { rateLimitKey } from './net';

export const RATE_LIMIT_PERIOD_SECONDS = 60;

/** True when the request may continue. A broken binding fails closed (503). */
export async function underRateLimit(limiter: RateLimiter, env: Env, ip: string): Promise<boolean> {
  const key = await rateLimitKey(env, ip);
  try {
    return (await limiter.limit({ key })).success;
  } catch (error) {
    throw new UnavailableError('rate limiter failed', error);
  }
}
