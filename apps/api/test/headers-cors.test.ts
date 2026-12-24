// SR-14 (exact-origin CORS) and SR-15 (headers on every route, spec 7.5).
import { describe, expect, it } from 'vitest';
import origins from '../../../config/origins.json';
import { clockedApp, harness, newSecret, SITE, snapshotRequest, submitRequest } from './helpers';

const PRODUCTION = origins.production.site;
const STAGING = origins.staging.site;

function expectHeaders(response: Response, label: string): void {
  expect(response.headers.get('Cache-Control'), label).toBe('no-store');
  expect(response.headers.get('X-Content-Type-Options'), label).toBe('nosniff');
  expect(response.headers.get('Content-Security-Policy'), label).toBe(
    "default-src 'none'; frame-ancestors 'none'",
  );
  expect(response.headers.get('Referrer-Policy'), label).toBe('no-referrer');
  expect(response.headers.get('Vary'), label).toBe('Origin');
  expect(response.headers.has('Access-Control-Allow-Credentials'), label).toBe(false);
}

const preflight = (origin: string) =>
  new Request('https://api.test/v1/snapshot', {
    method: 'OPTIONS',
    headers: { Origin: origin, 'Access-Control-Request-Method': 'DELETE' },
  });

describe('response headers (SR-15)', () => {
  it('are on every route and every status', async () => {
    const { app, clock } = clockedApp();
    const secret = newSecret();
    const origin = { Origin: SITE };
    const get = (path: string) => new Request(`https://api.test${path}`, { headers: origin });
    const limited = harness();
    limited.rl.allow = false;

    const cases: [string, number, () => Promise<Response>][] = [
      ['health', 200, () => app.fetch(get('/v1/health'), harness().env)],
      ['submit', 200, async () => app.fetch(await submitRequest({ secret, headers: origin }), harness().env)],
      [
        'throttled',
        429,
        async () => app.fetch(await submitRequest({ secret, headers: origin }), harness().env),
      ],
      ['rate limited', 429, async () => app.fetch(await submitRequest({ headers: origin }), limited.env)],
      ['read', 200, () => app.fetch(snapshotRequest('GET', secret, origin), harness().env)],
      ['delete', 204, () => app.fetch(snapshotRequest('DELETE', secret, origin), harness().env)],
      ['missing', 404, () => app.fetch(snapshotRequest('GET', secret, origin), harness().env)],
      [
        'bad request',
        400,
        async () => app.fetch(await submitRequest({ body: '{', headers: origin }), harness().env),
      ],
      ['unauthorized', 401, () => app.fetch(snapshotRequest('GET', null, origin), harness().env)],
      [
        'pow',
        403,
        async () =>
          app.fetch(await submitRequest({ nowMs: clock.now - 7_200_000, headers: origin }), harness().env),
      ],
      [
        'too large',
        413,
        async () =>
          app.fetch(
            await submitRequest({ headers: { ...origin, 'Content-Length': '40000' } }),
            harness().env,
          ),
      ],
      [
        'type',
        415,
        async () =>
          app.fetch(
            await submitRequest({ headers: { ...origin, 'Content-Type': 'text/plain' } }),
            harness().env,
          ),
      ],
      [
        'old',
        426,
        async () =>
          app.fetch(
            await submitRequest({ headers: { ...origin, 'X-KeepRate-Client': 'cli/0.0.1' } }),
            harness().env,
          ),
      ],
      [
        'paused',
        503,
        async () =>
          app.fetch(await submitRequest({ headers: origin }), harness({ KR_SUBMISSIONS_PAUSED: 'true' }).env),
      ],
      [
        'internal',
        500,
        async () => app.fetch(await submitRequest({ headers: origin }), harness({ KR_PEPPER: '' }).env),
      ],
      ['preflight', 204, () => app.fetch(preflight(SITE), harness().env)],
      ['unknown route', 404, () => app.fetch(get('/nope'), harness().env)],
    ];
    for (const [label, status, send] of cases) {
      const response = await send();
      expect(response.status, label).toBe(status);
      expectHeaders(response, label);
      expect(response.headers.get('Access-Control-Allow-Origin'), label).toBe(SITE);
      const type = response.headers.get('Content-Type');
      if (status === 204) expect(type, label).toBeNull();
      else expect(type, label).toBe('application/json; charset=utf-8');
    }
  });

  it('describe what a preflight may ask for', async () => {
    const { app } = clockedApp();
    const response = await app.fetch(preflight(SITE), harness().env);
    expect(response.headers.get('Access-Control-Allow-Methods')).toBe('GET, POST, DELETE, OPTIONS');
    expect(response.headers.get('Access-Control-Allow-Headers')).toBe(
      'Authorization, Content-Type, X-KeepRate-PoW, X-KeepRate-Client, X-Turnstile-Token',
    );
    expect(response.headers.get('Access-Control-Max-Age')).toBe('600');
  });

  it('are sent to clients without an Origin, without CORS headers', async () => {
    const { app } = clockedApp();
    const response = await app.fetch(snapshotRequest('GET', newSecret()), harness().env);
    expectHeaders(response, 'no origin');
    expect(response.headers.has('Access-Control-Allow-Origin')).toBe(false);
  });
});

describe('CORS (SR-14)', () => {
  const lookAlikes = (site: string) => {
    const host = new URL(site).host;
    return [
      `${site}.evil.com`,
      `http://${host}`,
      `${site}/`,
      `${site}:443`,
      `${site}:8443`,
      `https://evil-${host}`,
      `https://evil.${host}`,
      `https://${host.toUpperCase()}`,
      `https://${host.slice(0, -1)}`,
      host,
      'null',
      '*',
      '',
    ];
  };

  it.each([
    ['production', PRODUCTION, [STAGING]],
    ['staging', STAGING, [PRODUCTION]],
  ])('echoes only the %s site', async (environment, site, others) => {
    const { app } = clockedApp();
    const h = harness({ KR_ENV: environment, SITE_ORIGIN: site });
    const allowed = await app.fetch(preflight(site), h.env);
    expect(allowed.headers.get('Access-Control-Allow-Origin')).toBe(site);
    for (const origin of [...lookAlikes(site), ...others, 'http://localhost:4321']) {
      const response = await app.fetch(preflight(origin), h.env);
      expect(response.status, origin).toBe(204);
      expect(response.headers.get('Access-Control-Allow-Origin'), origin).toBeNull();
      expect(response.headers.get('Access-Control-Allow-Methods'), origin).toBeNull();
      expect(response.headers.get('Access-Control-Allow-Headers'), origin).toBeNull();
    }
  });

  it('honours STAGING_SITE_ORIGIN in the staging environment only', async () => {
    const { app } = clockedApp();
    const extra = 'https://preview.keeprate-app.pages.dev';
    const allowOrigin = async (environment: string) => {
      const h = harness({ KR_ENV: environment, SITE_ORIGIN: PRODUCTION, STAGING_SITE_ORIGIN: extra });
      return (await app.fetch(preflight(extra), h.env)).headers.get('Access-Control-Allow-Origin');
    };
    expect(await allowOrigin('staging')).toBe(extra);
    expect(await allowOrigin('production')).toBeNull();
  });
});
