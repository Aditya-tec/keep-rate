// Everything derived from the client address. The address itself is never stored, logged or returned:
// only an HMAC (rate-limit key) and a 16-bit bucket of its prefix (spec 7.4) leave this module.
import { toHex } from '@keeprate/protocol';
import type { Env } from './env';
import { hmac, importHmacKey, secretKey } from './secrets';

export function clientIp(request: Request): string {
  return request.headers.get('CF-Connecting-IP')?.trim() ?? '';
}

function ipv4Octets(text: string): number[] | undefined {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (!match) return undefined;
  const octets = match.slice(1).map(Number);
  return octets.every((n) => n <= 255) ? octets : undefined;
}

/** The eight 16-bit groups of an IPv6 address, including the "::" and trailing dotted-quad forms. */
function ipv6Groups(text: string): number[] | undefined {
  let address = text.split('%')[0] as string;
  const tail = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(address);
  if (tail) {
    const octets = ipv4Octets(tail[2] as string);
    if (!octets) return undefined;
    const [a, b, c, d] = octets as [number, number, number, number];
    address = `${tail[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = address.split('::');
  if (halves.length > 2) return undefined;
  const parse = (part: string) => (part === '' ? [] : part.split(':'));
  const head = parse(halves[0] as string);
  const rest = halves.length === 2 ? parse(halves[1] as string) : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return undefined;
  const groups = [...head, ...Array<string>(missing).fill('0'), ...rest];
  if (!groups.every((group) => /^[0-9a-f]{1,4}$/i.test(group))) return undefined;
  return groups.map((group) => Number.parseInt(group, 16));
}

type Address = { v4: number[] } | { v6: number[] };

/** IPv4-mapped IPv6 addresses (::ffff:a.b.c.d) count as IPv4. */
function parseAddress(ip: string): Address | undefined {
  const v4 = ipv4Octets(ip);
  if (v4) return { v4 };
  const groups = ipv6Groups(ip);
  if (!groups) return undefined;
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return { v4: groups.slice(6).flatMap((g) => [g >> 8, g & 0xff]) };
  }
  return { v6: groups };
}

const v6Prefix = (groups: number[], count: number) =>
  `v6:${groups
    .slice(0, count)
    .map((g) => g.toString(16))
    .join(':')}`;

/**
 * IPv4 /24 or IPv6 /48 in one canonical spelling, for net_bucket (spec 7.4).
 * A missing or unreadable address (local development) gives "unknown".
 */
export function ipPrefix(ip: string): string {
  const address = parseAddress(ip);
  if (!address) return 'unknown';
  return 'v4' in address ? `v4:${address.v4.slice(0, 3).join('.')}` : v6Prefix(address.v6, 3);
}

/**
 * What one rate-limit counter covers: a whole IPv4 address, or an IPv6 /64. A subscriber normally holds
 * at least a /64, so keying on the full IPv6 address would hand out a fresh counter per address.
 */
export function rateLimitSubject(ip: string): string {
  const address = parseAddress(ip);
  if (!address) return 'unknown';
  return 'v4' in address ? `v4:${address.v4.join('.')}` : v6Prefix(address.v6, 4);
}

/** "YYYY-Qn" of the UTC quarter. */
export function quarterLabel(ms: number): string {
  const date = new Date(ms);
  return `${date.getUTCFullYear()}-Q${Math.floor(date.getUTCMonth() / 3) + 1}`;
}

/** First two bytes of HMAC(HMAC(KR_NET_MASTER, quarter), ip_prefix): 0..65535. */
export async function netBucket(env: Env, ip: string, nowMs: number): Promise<number> {
  const master = await secretKey('KR_NET_MASTER', env.KR_NET_MASTER);
  const quarterKey = await importHmacKey(await hmac(master, quarterLabel(nowMs)));
  const digest = await hmac(quarterKey, ipPrefix(ip));
  return ((digest[0] as number) << 8) | (digest[1] as number);
}

/** The rate-limiter key: an HMAC with KR_RL_KEY, never the address itself (SR-29). */
export async function rateLimitKey(env: Env, ip: string): Promise<string> {
  return toHex(await hmac(await secretKey('KR_RL_KEY', env.KR_RL_KEY), rateLimitSubject(ip)));
}
