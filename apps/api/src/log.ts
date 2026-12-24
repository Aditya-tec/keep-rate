// Spec 7.6: the only log line this Worker writes is a scrubbed error event. No headers, bodies,
// addresses, secrets or payloads.

/** Removes anything that could identify a caller from an exception message, and shortens it. */
export function scrub(text: string): string {
  return text
    .replace(/kr1_[A-Za-z0-9_-]*/g, '[redacted]')
    .replace(/(["'`])(?:(?!\1).)*\1/g, '[redacted]')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[redacted]')
    .replace(/(?<![\w:])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?![\w:])/gi, '[redacted]')
    .replace(/[A-Za-z0-9+/_=-]{24,}/g, '[redacted]')
    .slice(0, 120);
}

export function logError(requestId: string, route: string, error: unknown): void {
  const name = error instanceof Error ? error.name : typeof error;
  const message = error instanceof Error ? scrub(error.message) : '';
  console.error(JSON.stringify({ level: 'error', requestId, route, error: name, message }));
}
