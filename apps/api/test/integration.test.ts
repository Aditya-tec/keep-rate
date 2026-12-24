// The deployed default export with the real (simulated) bindings of wrangler.toml, and checks that the
// configuration agrees with config/origins.json.
import { env, exports } from 'cloudflare:workers';
import { canonicalPayloadJson } from '@keeprate/protocol';
import { describe, expect, it } from 'vitest';
import origins from '../../../config/origins.json';
import toml from '../wrangler.toml?raw';
import { makePayload, newSecret, snapshotRequest, submitRequest } from './helpers';

const call = (request: Request) => (exports as { default: Fetcher }).default.fetch(request);

describe('default export', () => {
  it('runs share, whoami --remote and forget', async () => {
    const secret = newSecret();
    const ip = { 'CF-Connecting-IP': '192.0.2.10' };
    const body = canonicalPayloadJson(makePayload());
    // Real clock: the default app is not injected with one.
    const submitted = await call(
      await submitRequest({ secret, body, nowMs: Date.now(), ip: ip['CF-Connecting-IP'] }),
    );
    expect(submitted.status).toBe(200);
    expect(await submitted.json()).toMatchObject({ ok: true, refreshHours: 2 });

    const read = await call(snapshotRequest('GET', secret, ip));
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ ok: true, snapshot: { client: 'cli/1.0', ids_verified: 0 } });

    expect((await call(snapshotRequest('DELETE', secret, ip))).status).toBe(204);
    expect((await call(snapshotRequest('GET', secret, ip))).status).toBe(404);
  });

  it('enforces the configured limit on reads (20 a minute per address)', async () => {
    const statuses: number[] = [];
    const secret = newSecret();
    // Two windows allow at most 40, so 41 requests must meet the limit even across a window edge.
    for (let i = 0; i < 41; i++) {
      statuses.push(
        (await call(snapshotRequest('GET', secret, { 'CF-Connecting-IP': '192.0.2.20' }))).status,
      );
    }
    expect(statuses.slice(0, 20)).toEqual(Array(20).fill(404));
    expect(statuses).toContain(429);
  });

  it('enforces the configured limit on submissions (10 a minute per address)', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 21; i++) {
      // A body that fails validation: it passes the limiter step and writes nothing.
      const request = await submitRequest({ body: '{}', nowMs: Date.now(), ip: '192.0.2.30' });
      statuses.push((await call(request)).status);
    }
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(400));
    expect(statuses).toContain(429);
  });

  it('does not give a fresh counter to each address of one IPv6 /64', async () => {
    const statuses: number[] = [];
    const secret = newSecret();
    for (let i = 1; i <= 41; i++) {
      const ip = { 'CF-Connecting-IP': `2001:db8:9:9::${i.toString(16)}` };
      statuses.push((await call(snapshotRequest('GET', secret, ip))).status);
    }
    expect(statuses).toContain(429);
  });

  it('has the migrated schema', async () => {
    const tables = await env.DB.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all<{
      name: string;
    }>();
    expect(tables.results.map((t) => t.name)).toEqual(
      expect.arrayContaining(['snapshots', 'counters', 'moderation', 'aggregates_weekly', 'badges_ever']),
    );
    const indexes = await env.DB.prepare(
      "SELECT name FROM sqlite_schema WHERE type = 'index' AND sql IS NOT NULL",
    ).all();
    expect(indexes.results).toEqual([]);
  });
});

describe('wrangler.toml', () => {
  const sections = (name: string) => toml.split(`[env.${name}.vars]`)[1]?.split('[')[0] ?? '';

  it.each(['staging', 'production'] as const)('uses the %s origin from config/origins.json', (name) => {
    expect(sections(name)).toContain(`SITE_ORIGIN = "${origins[name].site}"`);
    expect(sections(name)).toContain(`KR_ENV = "${name}"`);
    expect(sections(name)).toContain('KR_POW_BITS = "20"');
    expect(sections(name)).toContain('KR_MIN_CLIENT = "1.0.0"');
    expect(sections(name)).toContain('KR_SUBMISSIONS_PAUSED = "false"');
    expect(toml).toContain(`[env.${name}.observability.logs]\ninvocation_logs = false`);
  });
});
