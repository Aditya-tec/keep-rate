// GET and DELETE /v1/snapshot (right of access and erasure), and /v1/health.
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import buildInfo from '../dist/build-info.json';
import {
  clockedApp,
  errorOf,
  harness,
  makePayload,
  newSecret,
  snapshotRequest,
  submitRequest,
} from './helpers';

describe('GET /v1/snapshot', () => {
  it('returns every stored column except the install hash, with skills as JSON', async () => {
    const { app } = clockedApp();
    const secret = newSecret();
    const payload = makePayload();
    await app.fetch(await submitRequest({ secret, payload }), harness().env);

    const h = harness();
    const response = await app.fetch(snapshotRequest('GET', secret), h.env);
    expect(response.status).toBe(200);
    const { ok, snapshot } = (await response.json()) as { ok: boolean; snapshot: Record<string, unknown> };
    expect(ok).toBe(true);
    const row = await env.DB.prepare('SELECT * FROM snapshots WHERE contributor_no = ?1')
      .bind(snapshot.contributor_no)
      .first<Record<string, unknown>>();
    const { install_hash: hash, skills, ...rest } = row as Record<string, unknown>;
    expect(hash).toBeDefined();
    expect(snapshot).toEqual({ ...rest, skills: payload.skills });
    // Stored as arrays (ADR-023), returned as the public objects.
    expect(skills).toBe(JSON.stringify(payload.skills.map(({ id, u, c, e }) => [id, u, c, e, 0])));
    expect(h.rlRead.keys).toHaveLength(1);
    expect(h.rl.keys).toEqual([]);
    expect(h.executed).toHaveLength(1);
  });

  it('answers 404 for an unknown install', async () => {
    const { app } = clockedApp();
    const response = await app.fetch(snapshotRequest('GET', newSecret()), harness().env);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ ok: false, error: 'not_found', message: '' });
  });
});

describe('DELETE /v1/snapshot', () => {
  it('deletes at once, after which GET and DELETE answer 404', async () => {
    const { app } = clockedApp();
    const secret = newSecret();
    const other = newSecret();
    await app.fetch(await submitRequest({ secret }), harness().env);
    await app.fetch(await submitRequest({ secret: other }), harness().env);

    const deleted = await app.fetch(snapshotRequest('DELETE', secret), harness().env);
    expect(deleted.status).toBe(204);
    expect(await deleted.text()).toBe('');
    expect((await app.fetch(snapshotRequest('GET', secret), harness().env)).status).toBe(404);
    expect((await app.fetch(snapshotRequest('DELETE', secret), harness().env)).status).toBe(404);
    // Only the caller's row went.
    expect((await app.fetch(snapshotRequest('GET', other), harness().env)).status).toBe(200);
  });
});

describe.each(['GET', 'DELETE'] as const)('%s protection', (method) => {
  it('checks the header format before the limiter and D1', async () => {
    const { app } = clockedApp();
    const h = harness();
    expect(await errorOf(await app.fetch(snapshotRequest(method, null), h.env))).toEqual([
      401,
      'unauthorized',
    ]);
    const bad = snapshotRequest(method, null, { Authorization: 'KeepRate kr1_short' });
    expect((await app.fetch(bad, h.env)).status).toBe(401);
    expect(h.rlRead.keys).toEqual([]);
    expect(h.executed).toEqual([]);
  });

  it('is rate limited before D1', async () => {
    const { app } = clockedApp();
    const h = harness();
    h.rlRead.allow = false;
    const response = await app.fetch(snapshotRequest(method, newSecret()), h.env);
    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('60');
    expect(h.executed).toEqual([]);
  });
});

describe('GET /v1/health', () => {
  const unusable = new Proxy({} as D1Database, {
    get() {
      throw new Error('health must not touch D1');
    },
  });
  const health = () => new Request('https://api.test/v1/health');

  it('reports the build SHA without touching D1', async () => {
    const { app } = clockedApp();
    const response = await app.fetch(health(), { ...harness().env, DB: unusable });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, v: buildInfo.sha });
    expect(buildInfo.sha).toMatch(/^([0-9a-f]{7}|dev)$/);
  });

  it('prefers KR_VERSION', async () => {
    const { app } = clockedApp();
    const response = await app.fetch(health(), { ...harness().env, KR_VERSION: 'abc1234' });
    expect(await response.json()).toEqual({ ok: true, v: 'abc1234' });
  });
});
