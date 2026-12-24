// Cloudflare D1 over the HTTP API (spec 8.2 step 4). Used by aggregate, retention, weekly export and admin.
//
// VERIFY: POST /accounts/{account}/d1/database/{id}/query, body {sql, params}, response
// {success, errors, result: [{results, success, meta}]}. The endpoint has no cursor of its own, so
// `pageSize` paginates with LIMIT/OFFSET.
import { fetchWithRetry, isTransientStatus, type RetryOptions } from './fetch';

export type D1Param = string | number | null;

export interface D1Meta {
  changes?: number;
  rows_read?: number;
  rows_written?: number;
  duration?: number;
}

export interface D1Result<T> {
  results: T[];
  meta: D1Meta;
}

export interface D1Options {
  /** Defaults to process.env. Needs CF_ACCOUNT_ID, CF_D1_DATABASE_ID and CF_TOKEN_D1_JOBS. */
  env?: Record<string, string | undefined> | undefined;
  /** Read a SELECT/WITH query in pages of this many rows (give it an ORDER BY for stable pages). */
  pageSize?: number | undefined;
  /** Safe to repeat? Default: true for reads. Writes are only retried on 429 (not executed). */
  idempotent?: boolean | undefined;
  retry?: Pick<RetryOptions, 'retries' | 'baseDelayMs' | 'fetchImpl' | 'sleep' | 'timeoutMs'> | undefined;
}

export class D1Error extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'D1Error';
    this.status = status;
  }
}

const REQUIRED = ['CF_ACCOUNT_ID', 'CF_D1_DATABASE_ID', 'CF_TOKEN_D1_JOBS'] as const;

function settings(env: Record<string, string | undefined>): { url: string; token: string } {
  const missing = REQUIRED.filter((name) => !env[name]);
  if (missing.length > 0) throw new Error(`missing environment variables: ${missing.join(', ')}`);
  const account = encodeURIComponent(env.CF_ACCOUNT_ID as string);
  const database = encodeURIComponent(env.CF_D1_DATABASE_ID as string);
  return {
    url: `https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/${database}/query`,
    token: env.CF_TOKEN_D1_JOBS as string,
  };
}

/** True when the statement only reads. */
export function isReadOnlySql(sql: string): boolean {
  const code = sql.replace(/--[^\n]*/g, ' ').replace(/'(?:[^']|'')*'/g, "''");
  return /^\s*(?:select|with)\b/i.test(code) && !/\b(?:insert|update|delete)\b/i.test(code);
}

interface ApiResponse {
  success?: boolean;
  errors?: { code?: number; message?: string }[];
  result?: { results?: unknown[]; success?: boolean; meta?: D1Meta }[];
}

/** One request. `sql` should be a single statement. */
export async function d1Raw<T = Record<string, unknown>>(
  sql: string,
  params: readonly D1Param[] = [],
  options: D1Options = {},
): Promise<D1Result<T>> {
  const { url, token } = settings(options.env ?? process.env);
  const safe = options.idempotent ?? isReadOnlySql(sql);
  const response = await fetchWithRetry(
    url,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ sql, params }),
    },
    {
      ...options.retry,
      timeoutMs: options.retry?.timeoutMs ?? 60_000,
      retryNetworkErrors: safe,
      shouldRetry: (r) => (safe ? isTransientStatus(r.status) : r.status === 429),
    },
  );
  let body: ApiResponse = {};
  try {
    body = (await response.json()) as ApiResponse;
  } catch {
    // Non-JSON error page: reported below with the status only.
  }
  const last = body.result?.[body.result.length - 1];
  if (!response.ok || body.success !== true || !last || last.success === false) {
    const detail = (body.errors ?? [])
      .map((e) => `${e.code ?? '?'} ${e.message ?? ''}`)
      .join('; ')
      .split(token)
      .join('[redacted]')
      .slice(0, 500);
    throw new D1Error(
      `D1 query failed (HTTP ${response.status})${detail ? `: ${detail}` : ''}`,
      response.status,
    );
  }
  return { results: (last.results ?? []) as T[], meta: last.meta ?? {} };
}

/** Runs one statement and returns its rows (all pages when `pageSize` is set). */
export async function d1Query<T = Record<string, unknown>>(
  sql: string,
  params: readonly D1Param[] = [],
  options: D1Options = {},
): Promise<T[]> {
  const { pageSize } = options;
  if (pageSize === undefined) return (await d1Raw<T>(sql, params, options)).results;
  if (!Number.isInteger(pageSize) || pageSize < 1)
    throw new RangeError('pageSize must be a positive integer');
  if (!isReadOnlySql(sql)) throw new TypeError('pageSize only applies to read-only statements');
  const paged = `SELECT * FROM (\n${sql.replace(/;\s*$/, '')}\n) LIMIT ? OFFSET ?`;
  const rows: T[] = [];
  for (let offset = 0; ; offset += pageSize) {
    const page = await d1Raw<T>(paged, [...params, pageSize, offset], options);
    rows.push(...page.results);
    if (page.results.length < pageSize) return rows;
  }
}
