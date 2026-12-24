import { expect, test } from './helpers';

const deployed = !!process.env.E2E_BASE_URL;

test('security headers and CSP', async ({ request }) => {
  const headers = (await request.get('/')).headers();
  const csp = headers['content-security-policy'];
  test.skip(!csp && !deployed, 'no _headers in dist (run `jobs headers` before building)');

  for (const directive of [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ]) {
    expect(csp).toContain(directive);
  }
  expect(csp).not.toContain('unsafe-');
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
  expect(headers['permissions-policy']).toContain('geolocation=()');
  expect(headers['cross-origin-opener-policy']).toBe('same-origin');
  if (deployed) {
    expect(csp).toContain('upgrade-insecure-requests');
    expect(headers['strict-transport-security']).toContain('max-age=');
  }

  for (const path of ['/r/', '/c/fresh/na/', '/s/', '/badges/']) {
    expect((await request.get(path)).headers()['content-security-policy']).toBe(csp);
  }
});

test('badges and data can be used from other sites', async ({ request }) => {
  const index = (await (await request.get('/data/v1/badges-index.json')).json()) as { slug: string }[];
  const headers = (await request.get('/data/v1/stats.json')).headers();
  test.skip(!headers['access-control-allow-origin'] && !deployed, 'no _headers in dist');
  expect(headers['access-control-allow-origin']).toBe('*');
  if (index[0]) {
    const badge = (await request.get(`/badge/${index[0].slug}.svg`)).headers();
    expect(badge['cross-origin-resource-policy']).toBe('cross-origin');
    expect(badge['access-control-allow-origin']).toBe('*');
  }
});

test('security.txt, robots.txt and the sitemap', async ({ request }) => {
  const security = await (await request.get('/.well-known/security.txt')).text();
  expect(security).toContain('Contact: https://github.com/Aditya-tec/keep-rate/security/advisories/new');
  expect(security).toContain('Preferred-Languages: en');
  const expires = Date.parse(security.match(/^Expires: (.+)$/m)?.[1] ?? '');
  expect(expires - Date.now()).toBeGreaterThan(30 * 86_400_000);

  const robots = await (await request.get('/robots.txt')).text();
  expect(robots).toMatch(/User-agent: \*/);
  const sitemap = await (await request.get('/sitemap.xml')).text();
  for (const path of ['/leaderboard/', '/c/hoarder/r2/', '/privacy/'])
    expect(sitemap).toContain(`${path}</loc>`);
});
