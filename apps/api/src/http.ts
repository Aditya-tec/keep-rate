// Replies, error codes (spec 7.1) and the headers every response carries (spec 7.5).
import { type Env, isStaging } from './env';

export const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
} as const;

export const CORS_ALLOW_METHODS = 'GET, POST, DELETE, OPTIONS';
export const CORS_ALLOW_HEADERS =
  'Authorization, Content-Type, X-KeepRate-PoW, X-KeepRate-Client, X-Turnstile-Token';
export const CORS_MAX_AGE = '600';

const ERRORS = {
  bad_request: [400, 'the request is not valid'],
  unauthorized: [401, 'a valid KeepRate authorization header is required'],
  pow_invalid: [403, 'the proof of work is missing, stale or too weak'],
  not_found: [404, ''],
  payload_too_large: [413, 'the body needs a Content-Length and at most 32768 bytes'],
  unsupported_media_type: [415, 'Content-Type must be application/json'],
  client_outdated: [426, 'this version is too old; update to the latest release'],
  too_many_requests: [429, 'too many requests; try again later'],
  internal: [500, 'internal error'],
  paused: [503, 'submissions are paused; try again later'],
  unavailable: [503, 'temporarily unavailable; try again later'],
} as const satisfies Record<string, readonly [number, string]>;

export type ErrorCode = keyof typeof ERRORS;

/** What a handler returns. respond() turns it into a Response with the common headers. */
export interface Reply {
  status: number;
  body?: Record<string, unknown>;
  headers?: Record<string, string>;
}

export function ok(body: Record<string, unknown>): Reply {
  return { status: 200, body: { ok: true, ...body } };
}

/** `message` must be built from constants and known field paths, never from request values. */
export function fail(code: ErrorCode, message?: string): Reply {
  const [status, fallback] = ERRORS[code];
  return { status, body: { ok: false, error: code, message: message ?? fallback } };
}

export function tooManyRequests(retryAfterSeconds: number): Reply {
  return {
    ...fail('too_many_requests'),
    headers: { 'Retry-After': String(Math.max(1, Math.ceil(retryAfterSeconds))) },
  };
}

/** The request's origin when it is exactly one we allow, otherwise undefined. */
export function allowedOrigin(origin: string | null, env: Env): string | undefined {
  if (!origin) return undefined;
  if (origin === env.SITE_ORIGIN) return origin;
  if (isStaging(env) && origin === env.STAGING_SITE_ORIGIN) return origin;
  return undefined;
}

export function respond(reply: Reply, request: Request, env: Env): Response {
  const headers = new Headers(SECURITY_HEADERS);
  headers.set('Vary', 'Origin');
  const origin = allowedOrigin(request.headers.get('Origin'), env);
  if (origin) {
    headers.set('Access-Control-Allow-Origin', origin);
    if (request.method === 'OPTIONS') {
      headers.set('Access-Control-Allow-Methods', CORS_ALLOW_METHODS);
      headers.set('Access-Control-Allow-Headers', CORS_ALLOW_HEADERS);
      headers.set('Access-Control-Max-Age', CORS_MAX_AGE);
    }
  }
  for (const [name, value] of Object.entries(reply.headers ?? {})) headers.set(name, value);
  if (!reply.body) return new Response(null, { status: reply.status, headers });
  headers.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(reply.body), { status: reply.status, headers });
}
