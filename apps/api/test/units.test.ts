// Small pure parts: the address prefix and quarter (spec 7.4), configuration parsing and log scrubbing.
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { isPaused, minClientVersion, powBits, storageCaps } from '../src/env';
import { UnavailableError } from '../src/errors';
import { logError, scrub } from '../src/log';
import { clientIp, ipPrefix, netBucket, quarterLabel, rateLimitKey, rateLimitSubject } from '../src/net';
import { storedClient } from '../src/submit';
import { consoleLines } from './registry';

describe('ipPrefix', () => {
  it.each([
    ['203.0.113.7', 'v4:203.0.113'],
    ['203.000.113.007', 'v4:203.0.113'],
    ['2001:db8:1234:5678:9abc:def0:1234:5678', 'v6:2001:db8:1234'],
    ['2001:0DB8:0000:0001::', 'v6:2001:db8:0'],
    ['2001:db8::1', 'v6:2001:db8:0'],
    ['::1', 'v6:0:0:0'],
    ['fe80::1%eth0', 'v6:fe80:0:0'],
    ['::ffff:192.0.2.55', 'v4:192.0.2'],
    ['::ffff:c000:237', 'v4:192.0.2'],
    ['64:ff9b::192.0.2.1', 'v6:64:ff9b:0'],
    ['', 'unknown'],
    ['unknown', 'unknown'],
    ['256.1.1.1', 'unknown'],
    ['1.2.3', 'unknown'],
    ['1:2:3', 'unknown'],
    ['1:2:3:4:5:6:7:8:9', 'unknown'],
    ['1::2::3', 'unknown'],
    ['12345::', 'unknown'],
    ['::ffff:999.0.0.1', 'unknown'],
    ['1:2:3:4:5:6:7::8', 'unknown'],
  ])('reduces %j to %s', (ip, prefix) => {
    expect(ipPrefix(ip)).toBe(prefix);
  });
});

describe('rate-limit subject', () => {
  it.each([
    ['203.0.113.7', 'v4:203.0.113.7'],
    ['203.000.113.007', 'v4:203.0.113.7'],
    // IPv4-mapped IPv6, dotted and hexadecimal, compressed and written out.
    ['::ffff:1.2.3.4', 'v4:1.2.3.4'],
    ['::FFFF:1.2.3.4', 'v4:1.2.3.4'],
    ['::ffff:102:304', 'v4:1.2.3.4'],
    ['0:0:0:0:0:ffff:1.2.3.4', 'v4:1.2.3.4'],
    ['0000:0000:0000:0000:0000:ffff:0102:0304', 'v4:1.2.3.4'],
    // IPv6: the first four groups, however the address is written.
    ['2001:db8:1:2:aaaa:bbbb:cccc:dddd', 'v6:2001:db8:1:2'],
    ['2001:0DB8:0001:0002::1', 'v6:2001:db8:1:2'],
    ['2001:db8:1:2::', 'v6:2001:db8:1:2'],
    ['2001:db8::1', 'v6:2001:db8:0:0'],
    ['2001:db8:0:0:0:0:0:1', 'v6:2001:db8:0:0'],
    ['2001:db8::5:0:0:1', 'v6:2001:db8:0:0'],
    ['::1', 'v6:0:0:0:0'],
    ['::', 'v6:0:0:0:0'],
    ['fe80::1%eth0', 'v6:fe80:0:0:0'],
    ['', 'unknown'],
    ['not an address', 'unknown'],
  ])('reduces %j to %s', (ip, subject) => {
    expect(rateLimitSubject(ip)).toBe(subject);
  });

  it('gives equal keys to one subject and different keys to different ones', async () => {
    const key = (ip: string) => rateLimitKey(env, ip);
    expect(await key('::ffff:203.0.113.7')).toBe(await key('203.0.113.7'));
    expect(await key('2001:db8:1:2::1')).toBe(await key('2001:0db8:0001:0002:ffff:ffff:ffff:ffff'));
    expect(await key('2001:db8:1:2::1')).not.toBe(await key('2001:db8:1:3::1'));
    expect(await key('203.0.113.7')).not.toBe(await key('203.0.113.8'));
    expect(await key('2001:db8:1:2::1')).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('net bucket', () => {
  it('rotates with the UTC quarter', async () => {
    expect(quarterLabel(Date.UTC(2026, 0, 1))).toBe('2026-Q1');
    expect(quarterLabel(Date.UTC(2026, 11, 31, 23, 59, 59))).toBe('2026-Q4');
    expect(quarterLabel(Date.UTC(2027, 3, 1))).toBe('2027-Q2');
    const q4 = await netBucket(env, '203.0.113.7', Date.UTC(2026, 11, 31));
    expect(await netBucket(env, '203.0.113.99', Date.UTC(2026, 9, 1))).toBe(q4);
    // Over a few quarters a 16-bit value cannot keep repeating by chance.
    const later = [];
    for (const month of [12, 15, 18, 21])
      later.push(await netBucket(env, '203.0.113.7', Date.UTC(2026, month, 1)));
    expect(new Set([q4, ...later]).size).toBeGreaterThan(1);
  });

  it('copes with a missing address', async () => {
    expect(clientIp(new Request('https://api.test/'))).toBe('');
    expect(await netBucket(env, '', 0)).toBeLessThanOrEqual(65535);
  });
});

describe('configuration', () => {
  it('reads the plain variables with safe fallbacks', () => {
    expect(powBits({ ...env, KR_POW_BITS: '20' })).toBe(20);
    expect(powBits({ ...env, KR_POW_BITS: '0' })).toBe(0);
    for (const value of ['', '41', '-1', '1e1', 'x'])
      expect(powBits({ ...env, KR_POW_BITS: value })).toBe(22);
    expect(powBits({ ...env, KR_POW_BITS: undefined as unknown as string })).toBe(22);
    // The test Worker has wrangler.toml's staging values.
    expect(env.KR_NEW_INSTALL_BYTES_PER_HOUR).toBe('4000000');
    expect(env.KR_NEW_INSTALL_BYTES_PER_DAY).toBe('60000000');
    expect(env.KR_NEW_INSTALL_MIN_CHARGE_BYTES).toBe('4096');
    const caps = (hour: string, day: string, min: string) =>
      storageCaps({
        ...env,
        KR_NEW_INSTALL_BYTES_PER_HOUR: hour,
        KR_NEW_INSTALL_BYTES_PER_DAY: day,
        KR_NEW_INSTALL_MIN_CHARGE_BYTES: min,
      });
    expect(caps('0', '999999999', '0')).toEqual({ perHour: 0, perDay: 999_999_999, minCharge: 0 });
    for (const value of ['', '-1', '1e3', '1000000000', undefined as unknown as string])
      expect(caps(value, value, value)).toEqual({ perHour: 4_000_000, perDay: 60_000_000, minCharge: 4096 });
    expect(minClientVersion({ ...env, KR_MIN_CLIENT: ' 2.0.0 ' })).toBe('2.0.0');
    expect(minClientVersion({ ...env, KR_MIN_CLIENT: '' })).toBe('1.0.0');
    expect(isPaused({ ...env, KR_SUBMISSIONS_PAUSED: 'false' })).toBe(false);
    expect(isPaused({ ...env, KR_SUBMISSIONS_PAUSED: undefined as unknown as string })).toBe(false);
    expect(isPaused({ ...env, KR_SUBMISSIONS_PAUSED: 'True' })).toBe(true);
    expect(storedClient('web/10.2.33')).toBe('web/10.2');
  });
});

describe('logging', () => {
  it('scrubs addresses, secrets, quoted values and long tokens', () => {
    expect(scrub(`bad kr1_${'a'.repeat(43)}`)).toBe('bad [redacted]');
    expect(scrub('peer 10.1.2.3 and 2001:db8::7 closed')).toBe('peer [redacted] and [redacted] closed');
    expect(scrub('value "private name" at `x`')).toBe('value [redacted] at [redacted]');
    expect(scrub(`hash ${'0f'.repeat(20)}`)).toBe('hash [redacted]');
    expect(scrub('D1_ERROR: no such table: snapshots: SQLITE_ERROR')).toBe(
      'D1_ERROR: no such table: snapshots: SQLITE_ERROR',
    );
    expect(scrub('word '.repeat(60))).toHaveLength(120);
  });

  it('logs non-errors without their value', () => {
    const before = consoleLines.length;
    logError('r', 'health', 'a thrown string 10.0.0.1');
    expect(JSON.parse(consoleLines[before] as string)).toEqual({
      level: 'error',
      requestId: 'r',
      route: 'health',
      error: 'string',
      message: '',
    });
    expect(new UnavailableError('x', 'not an error').message).toBe('x');
  });
});
