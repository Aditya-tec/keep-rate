// SR-09: the steps of spec 7.2 run in order, and a request that fails an early one never reaches the
// rate limiter or D1. SR-28: the server kill switch.
import { canonicalPayloadJson, MAX_PAYLOAD_BYTES, powHour } from '@keeprate/protocol';
import { describe, expect, it } from 'vitest';
import {
  clockedApp,
  errorOf,
  harness,
  makePayload,
  makeSite,
  newSecret,
  powFor,
  START,
  type SubmitBody,
  type SubmitOptions,
  snapshotRequest,
  submitRequest,
} from './helpers';

const unknownSkill = makePayload({
  skills: [{ id: 'gh:nobody/nothing:skills/x', used: false, uses: 0, eligible: true, method: 'fp' }],
});

describe('pipeline order (spec 7.2)', () => {
  it('fails at the earliest broken step, repaired one step at a time', async () => {
    const site = await makeSite();
    const { app, requested } = clockedApp(site.fetcher);
    const h = harness({ KR_PUBLIC_KEYS_JSON: site.publicKeys, KR_SUBMISSIONS_PAUSED: 'true' });
    h.rl.allow = false;
    const secret = newSecret();

    // Every step is broken at the start.
    const broken: Record<string, string | null> = {
      'Content-Type': 'text/plain',
      'Content-Length': String(MAX_PAYLOAD_BYTES + 1),
      Authorization: 'Bearer nope',
      'X-KeepRate-Client': 'cli/0.9.9',
      'X-KeepRate-PoW': `v1.${powHour(START / 1000)}.0`,
    };
    let body = '{not json';
    const send = async () => {
      const headers = { ...broken };
      // A repaired header is absent from `broken`, so the valid one from submitRequest stays.
      return app.fetch(await submitRequest({ secret, body, headers }), h.env);
    };
    const untouched = (limiterCalls: number) => {
      expect(h.rl.keys).toHaveLength(limiterCalls);
      expect(h.executed).toEqual([]);
      expect(requested).toEqual([]);
    };
    const step = async (status: number, error: string, limiterCalls = 0) => {
      expect(await errorOf(await send())).toEqual([status, error]);
      untouched(limiterCalls);
    };

    await step(503, 'paused');
    h.env.KR_SUBMISSIONS_PAUSED = 'false';
    await step(415, 'unsupported_media_type');
    delete broken['Content-Type'];
    await step(413, 'payload_too_large');
    delete broken['Content-Length'];
    await step(401, 'unauthorized');
    delete broken.Authorization;
    await step(426, 'client_outdated');
    delete broken['X-KeepRate-Client'];
    h.env.KR_POW_BITS = '30';
    delete broken['X-KeepRate-PoW'];
    await step(403, 'pow_invalid');
    h.env.KR_POW_BITS = '8';
    await step(429, 'too_many_requests', 1);
    h.rl.allow = true;
    await step(400, 'bad_request', 2); // not JSON
    body = canonicalPayloadJson(unknownSkill).replace('"window":30', '"window":7');
    await step(400, 'bad_request', 3); // schema
    body = canonicalPayloadJson(unknownSkill);
    expect(await errorOf(await send())).toEqual([400, 'bad_request']); // catalog membership
    expect(h.executed).toEqual([]);
    expect(requested.length).toBeGreaterThan(0);
    body = canonicalPayloadJson(makePayload());
    const response = await send();
    expect(response.status).toBe(200);
    expect(h.executed.length).toBeGreaterThan(0);
  });

  it('does nothing at all while paused (SR-28)', async () => {
    const { app, requested } = clockedApp();
    const h = harness({ KR_SUBMISSIONS_PAUSED: 'TRUE ' });
    let pulls = 0;
    const stream = new ReadableStream<Uint8Array>(
      {
        pull() {
          pulls++;
        },
      },
      { highWaterMark: 0 },
    );
    const response = await app.fetch(await submitRequest({ stream }), h.env);
    expect(await errorOf(response)).toEqual([503, 'paused']);
    expect(pulls).toBe(0);
    expect(h.rl.keys).toEqual([]);
    expect(h.rlRead.keys).toEqual([]);
    expect(h.executed).toEqual([]);
    expect(requested).toEqual([]);
  });

  it('keeps access and erasure working while paused', async () => {
    const { app } = clockedApp();
    const h = harness({ KR_SUBMISSIONS_PAUSED: 'true' });
    const secret = newSecret();
    expect((await app.fetch(snapshotRequest('GET', secret), h.env)).status).toBe(404);
    expect((await app.fetch(snapshotRequest('DELETE', secret), h.env)).status).toBe(404);
  });

  it.each<[string, SubmitOptions, number, string]>([
    [
      'charset parameter',
      { headers: { 'Content-Type': 'application/json; charset=utf-8' } },
      415,
      'unsupported_media_type',
    ],
    ['no content type', { headers: { 'Content-Type': null } }, 415, 'unsupported_media_type'],
    ['no authorization', { headers: { Authorization: null } }, 401, 'unauthorized'],
    ['wrong scheme', { headers: { Authorization: `Bearer kr1_${'a'.repeat(43)}` } }, 401, 'unauthorized'],
    ['short secret', { headers: { Authorization: 'KeepRate kr1_abc' } }, 401, 'unauthorized'],
    ['no client header', { headers: { 'X-KeepRate-Client': null } }, 426, 'client_outdated'],
    ['garbage client header', { headers: { 'X-KeepRate-Client': 'cli/1' } }, 426, 'client_outdated'],
    ['old client', { headers: { 'X-KeepRate-Client': 'cli/0.99.99' } }, 426, 'client_outdated'],
  ])('rejects %s before the limiter and D1', async (_name, options, status, error) => {
    const { app } = clockedApp();
    const h = harness();
    expect(await errorOf(await app.fetch(await submitRequest(options), h.env))).toEqual([status, error]);
    expect(h.rl.keys).toEqual([]);
    expect(h.executed).toEqual([]);
  });

  it('compares client versions numerically and fails closed on a bad KR_MIN_CLIENT', async () => {
    const { app } = clockedApp();
    const payload = makePayload({ client: 'cli/1.10.0' });
    const send = async (min: string) => {
      const h = harness({ KR_MIN_CLIENT: min });
      const request = await submitRequest({ payload, headers: { 'X-KeepRate-Client': 'cli/1.10.0' } });
      return app.fetch(request, h.env);
    };
    expect((await send('1.9.0')).status).toBe(200);
    expect((await send('1.11.0')).status).toBe(426);
    expect((await send('soon')).status).toBe(426);
  });

  it('answers a rate-limited request with Retry-After', async () => {
    const { app } = clockedApp();
    const h = harness();
    h.rl.allow = false;
    const response = await app.fetch(await submitRequest(), h.env);
    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('60');
    expect(h.executed).toEqual([]);
  });

  it('fails closed with 503 when the limiter throws', async () => {
    const { app } = clockedApp();
    const h = harness({
      RL: {
        limit: async () => {
          throw new Error('binding exploded');
        },
      },
    });
    expect(await errorOf(await app.fetch(await submitRequest(), h.env))).toEqual([503, 'unavailable']);
    expect(h.executed).toEqual([]);
  });

  it('uses the protocol default when KR_POW_BITS is unreadable', async () => {
    const { app } = clockedApp();
    const h = harness({ KR_POW_BITS: 'none' });
    // 8 bits are far too few for the default of 22.
    expect(await errorOf(await app.fetch(await submitRequest(), h.env))).toEqual([403, 'pow_invalid']);
  });

  it('routes anything else to 404', async () => {
    const { app } = clockedApp();
    const h = harness();
    const paths: [string, string][] = [
      ['GET', '/'],
      ['GET', '/v1'],
      ['GET', '/v1/health/'],
      ['POST', '/v1/health'],
      ['PUT', '/v1/snapshot'],
      ['HEAD', '/v1/snapshot'],
      ['GET', '/v1/snapshots'],
      ['OPTIONS', '/other'],
    ];
    for (const [method, path] of paths) {
      const response = await app.fetch(new Request(`https://api.test${path}`, { method }), h.env);
      expect(response.status, `${method} ${path}`).toBe(404);
      if (method !== 'HEAD') {
        expect(await response.json()).toEqual({ ok: false, error: 'not_found', message: '' });
      }
    }
    expect(h.executed).toEqual([]);
  });

  it('accepts the previous hour so a slow client is not rejected', async () => {
    const { app, clock } = clockedApp();
    const h = harness();
    const secret = newSecret();
    const payload = makePayload();
    const body = canonicalPayloadJson(payload);
    const pow = await powFor(secret, new TextEncoder().encode(body), { nowMs: START });
    clock.now = START + 60 * 60_000;
    const response = await app.fetch(
      await submitRequest({ secret, body, headers: { 'X-KeepRate-PoW': pow } }),
      h.env,
    );
    expect(response.status).toBe(200);
    expect(((await response.json()) as SubmitBody).day).toBe('2026-12-24');
  });
});
