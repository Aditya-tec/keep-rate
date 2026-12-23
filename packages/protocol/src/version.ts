/** `client` field of the payload and the X-KeepRate-Client header (spec 4.8). */
export const CLIENT_ID_REGEX = /^(cli|web)\/\d+\.\d+\.\d+$/;
export const CLIENT_ID_MAX_CHARS = 32;

export function isClientId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= CLIENT_ID_MAX_CHARS && CLIENT_ID_REGEX.test(value);
}

export function parseClientId(value: unknown): { kind: 'cli' | 'web'; version: string } | undefined {
  if (!isClientId(value)) return undefined;
  return { kind: value.slice(0, 3) as 'cli' | 'web', version: value.slice(4) };
}

/** Compares two "x.y.z" versions numerically. Returns undefined if either is not of that form. */
export function compareVersions(a: string, b: string): -1 | 0 | 1 | undefined {
  const shape = /^\d{1,9}\.\d{1,9}\.\d{1,9}$/;
  if (!shape.test(a) || !shape.test(b)) return undefined;
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (left[i] as number) - (right[i] as number);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}
