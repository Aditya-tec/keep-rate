// SR-12 and SR-13: addresses, secrets and public ids are never stored, logged or returned.
// SR-29: the limiter only ever sees an HMAC. setup.ts repeats the D1 and console scan after every file.
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { clockedApp, harness, newSecret, snapshotRequest, submitRequest } from './helpers';
import { dumpDatabase, findLeaks, secretForms } from './privacy-scan';
import { consoleLines, usedSecrets } from './registry';

const ADDRESSES = [
  '203.0.113.7',
  '203.0.113.200',
  '198.51.100.23',
  '2001:db8:1234:5678::1',
  '2001:db8:1234:ffff:ffff:ffff:ffff:ffff',
  '::ffff:192.0.2.55',
];
const FRAGMENTS = [...ADDRESSES, '203.0.113', '198.51.100', '2001:db8', '192.0.2'];

async function submitFrom(ip: string) {
  const { app } = clockedApp();
  const h = harness();
  const secret = newSecret();
  const response = await app.fetch(await submitRequest({ secret, ip }), h.env);
  expect(response.status).toBe(200);
  const read = await app.fetch(snapshotRequest('GET', secret, { 'CF-Connecting-IP': ip }), h.env);
  const text = await read.text();
  const bucket = (JSON.parse(text) as { snapshot: { net_bucket: number } }).snapshot.net_bucket;
  return { secret, bucket, limiterKey: h.rl.keys[0] as string, readKey: h.rlRead.keys[0] as string, text };
}

describe('privacy', () => {
  it('stores, logs and returns no address, secret or public id', async () => {
    const results = [];
    for (const ip of ADDRESSES) results.push(await submitFrom(ip));
    const secrets = results.map((r) => r.secret);
    const places = [
      await dumpDatabase(env.DB),
      consoleLines.join('\n'),
      ...results.map((r) => r.text),
      ...results.flatMap((r) => [r.limiterKey, r.readKey]),
    ];
    for (const text of places) {
      expect(findLeaks(text, usedSecrets)).toEqual([]);
      for (const fragment of FRAGMENTS) expect(text).not.toContain(fragment);
    }
    expect(secrets.every((s) => usedSecrets.has(s))).toBe(true);
  });

  it('keys the limiters with an HMAC of the address (SR-29)', async () => {
    const [a, again, b] = [
      await submitFrom('203.0.113.7'),
      await submitFrom('203.0.113.7'),
      await submitFrom('203.0.113.8'),
    ];
    for (const key of [a.limiterKey, a.readKey, b.limiterKey]) expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(again.limiterKey).toBe(a.limiterKey);
    expect(a.readKey).toBe(a.limiterKey);
    expect(b.limiterKey).not.toBe(a.limiterKey);
  });

  it('keys IPv6 by /64 and IPv4-mapped addresses as IPv4, leaving net_bucket at /48', async () => {
    const host = await submitFrom('2001:db8:1234:5678::1');
    const neighbour = await submitFrom('2001:db8:1234:5678:ffff:ffff:ffff:ffff');
    const otherSubnet = await submitFrom('2001:db8:1234:5679::1');
    expect(neighbour.limiterKey).toBe(host.limiterKey);
    expect(neighbour.readKey).toBe(host.readKey);
    expect(otherSubnet.limiterKey).not.toBe(host.limiterKey);
    expect(otherSubnet.bucket).toBe(host.bucket);

    const plain = await submitFrom('192.0.2.55');
    const mapped = await submitFrom('::ffff:192.0.2.55');
    expect(mapped.limiterKey).toBe(plain.limiterKey);
    expect(mapped.bucket).toBe(plain.bucket);
  });

  it('buckets by /24 and /48 only', async () => {
    const bucket = async (ip: string) => (await submitFrom(ip)).bucket;
    expect(await bucket('203.0.113.7')).toBe(await bucket('203.0.113.200'));
    expect(await bucket('2001:db8:1234:5678::1')).toBe(await bucket('2001:DB8:1234::9'));
  });

  it('would notice a leak', () => {
    const secret = newSecret();
    expect(findLeaks('from 10.0.0.1', [])).toHaveLength(1);
    expect(findLeaks('from 2001:db8:0:0::1', [])).toHaveLength(1);
    expect(findLeaks('from 2001:db8::', [])).toHaveLength(1);
    for (const form of secretForms(secret)) expect(findLeaks(`x ${form} y`, [secret])).not.toEqual([]);
    usedSecrets.delete(secret);
  });
});
