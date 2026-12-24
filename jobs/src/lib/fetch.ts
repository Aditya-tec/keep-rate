// fetch with timeouts and exponential backoff, plus a size-capped body reader.

export interface RetryOptions {
  /** Retries after the first attempt. Default 4. */
  retries?: number | undefined;
  /** Delay before the first retry; doubles each time. Default 500 ms. */
  baseDelayMs?: number | undefined;
  /** Upper bound of one delay, also applied to Retry-After. Default 30 s. */
  maxDelayMs?: number | undefined;
  /** Per-attempt timeout. Default 30 s. */
  timeoutMs?: number | undefined;
  /** Which responses to retry. Default: 429 and 5xx. */
  shouldRetry?: ((response: Response) => boolean) | undefined;
  /** Retry when fetch itself throws (network error, timeout). Default true. */
  retryNetworkErrors?: boolean | undefined;
  fetchImpl?: typeof fetch | undefined;
  sleep?: ((ms: number) => Promise<void>) | undefined;
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export const isTransientStatus = (status: number): boolean =>
  status === 429 || (status >= 500 && status < 600);

/** Seconds or an HTTP date from Retry-After, in milliseconds. */
export function retryAfterMs(response: Response, now: number = Date.now()): number | undefined {
  const value = response.headers.get('retry-after');
  if (value === null) return undefined;
  if (/^\d+$/.test(value.trim())) return Number(value) * 1000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

/**
 * Returns the last response (whatever its status) once no more retries apply; throws the last network
 * error when every attempt failed to get a response.
 */
export async function fetchWithRetry(
  url: string,
  init: RequestInit = {},
  options: RetryOptions = {},
): Promise<Response> {
  const retries = options.retries ?? 4;
  const base = options.baseDelayMs ?? 500;
  const max = options.maxDelayMs ?? 30_000;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const shouldRetry = options.shouldRetry ?? ((r: Response) => isTransientStatus(r.status));
  const doFetch = options.fetchImpl ?? fetch;
  const wait = options.sleep ?? sleep;

  for (let attempt = 0; ; attempt++) {
    const backoff = Math.min(max, base * 2 ** attempt);
    let response: Response;
    try {
      response = await doFetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      if (attempt >= retries || options.retryNetworkErrors === false) throw error;
      await wait(backoff);
      continue;
    }
    if (attempt >= retries || !shouldRetry(response)) return response;
    const delay = Math.min(max, retryAfterMs(response) ?? backoff);
    await response.body?.cancel();
    await wait(delay);
  }
}

/** Reads a body up to `cap` bytes. Returns undefined (and stops downloading) when it is larger. */
export async function readCapped(response: Response, cap: number): Promise<Uint8Array | undefined> {
  const declared = Number(response.headers.get('content-length') ?? Number.NaN);
  // Content-Length is the encoded size; a larger declared size is over the cap either way.
  if (declared > cap) {
    await response.body?.cancel();
    return undefined;
  }
  if (!response.body) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > cap) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}
