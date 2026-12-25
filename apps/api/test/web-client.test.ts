// Spec 9.6: what the browser page /try/ needs from the API. The preflight allows its headers, a `web/x.y.z`
// client is accepted and stored like a `cli/` one, and every answer carries CORS for exactly the site.
import { describe, expect, it } from 'vitest';
import {
  clockedApp,
  errorOf,
  harness,
  makePayload,
  newSecret,
  SITE,
  snapshotRequest,
  submitRequest,
} from './helpers';

const origin = { Origin: SITE };
const from = (client: string) => ({
  payload: makePayload({ client }),
  headers: { ...origin, 'X-KeepRate-Client': client },
});

describe('the browser client', () => {
  it('passes the preflight for its POST', async () => {
    const { app } = clockedApp();
    const wanted = ['authorization', 'content-type', 'x-keeprate-client', 'x-keeprate-pow'];
    const response = await app.fetch(
      new Request('https://api.test/v1/snapshot', {
        method: 'OPTIONS',
        headers: {
          ...origin,
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': wanted.join(','),
        },
      }),
      harness().env,
    );
    expect(response.status).toBe(204);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(SITE);
    expect(response.headers.get('Access-Control-Allow-Methods')).toContain('POST');
    const allowed = response.headers.get('Access-Control-Allow-Headers')?.toLowerCase().split(/,\s*/) ?? [];
    for (const header of wanted) expect(allowed).toContain(header);
  });

  it('can share, read back and delete as web/x.y.z', async () => {
    const { app } = clockedApp();
    const secret = newSecret();
    const shared = await app.fetch(await submitRequest({ secret, ...from('web/1.0.0') }), harness().env);
    expect(shared.status).toBe(200);
    expect(shared.headers.get('Access-Control-Allow-Origin')).toBe(SITE);

    const read = await app.fetch(snapshotRequest('GET', secret, origin), harness().env);
    expect(read.headers.get('Access-Control-Allow-Origin')).toBe(SITE);
    expect(await read.json()).toMatchObject({ ok: true, snapshot: { client: 'web/1.0' } });

    const deleted = await app.fetch(snapshotRequest('DELETE', secret, origin), harness().env);
    expect(deleted.status).toBe(204);
    expect(deleted.headers.get('Access-Control-Allow-Origin')).toBe(SITE);
  });

  it('is told when it is too old, in a way the page can read', async () => {
    const { app } = clockedApp();
    const response = await app.fetch(await submitRequest(from('web/0.9.0')), harness().env);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(SITE);
    expect(await errorOf(response)).toEqual([426, 'client_outdated']);
  });
});
