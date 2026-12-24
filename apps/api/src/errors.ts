/** A dependency (D1, the rate limiter) failed. Answered with 503 "unavailable". */
export class UnavailableError extends Error {
  override name = 'UnavailableError';

  constructor(message: string, cause?: unknown) {
    const detail = cause instanceof Error ? `: ${cause.message}` : '';
    super(`${message}${detail}`);
  }
}
