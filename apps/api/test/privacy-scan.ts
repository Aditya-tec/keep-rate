// SR-12 and SR-13: what must never appear in a stored row, a response or a log line.
import { base64Encode, base64UrlEncode, parseSecret, publicInstallIdSync, toHex } from '@keeprate/protocol';

export const IPV4 = /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/;
export const IPV6 = /(?<![\w:])(?:[0-9a-f]{0,4}:){3,7}[0-9a-f]{0,4}(?![\w:])|(?<![\w:])[0-9a-f]{1,4}::/i;

/** Every spelling of a secret or of the public id derived from it. */
export function secretForms(secret: string): string[] {
  const bytes = parseSecret(secret);
  if (!bytes) throw new Error('not a secret');
  return [
    secret,
    secret.slice(4),
    toHex(bytes),
    base64Encode(bytes),
    base64UrlEncode(bytes),
    publicInstallIdSync(bytes),
  ];
}

export function findLeaks(text: string, secrets: Iterable<string>): string[] {
  const leaks: string[] = [];
  if (IPV4.test(text)) leaks.push(`IPv4-like string: ${IPV4.exec(text)?.[0]}`);
  if (IPV6.test(text)) leaks.push(`IPv6-like string: ${IPV6.exec(text)?.[0]}`);
  if (text.includes('kr1_')) leaks.push('secret prefix kr1_');
  for (const secret of secrets) {
    if (secretForms(secret).some((form) => text.includes(form))) leaks.push('a secret or public install id');
  }
  return leaks;
}

export const TABLES = ['snapshots', 'counters', 'moderation', 'aggregates_weekly', 'badges_ever'] as const;

export async function dumpDatabase(db: D1Database): Promise<string> {
  const dump: Record<string, unknown[]> = {};
  for (const table of TABLES) {
    dump[table] = (await db.prepare(`SELECT * FROM ${table}`).all()).results;
  }
  return JSON.stringify(dump);
}

/** Payload keys and catalog IDs, which log lines must not contain. */
export const PAYLOAD_WORDS =
  /\b(window|observed|active|sources|totals|installed|eligible|unmatched|skills)\b|gh:/;
