// `whoami` and `forget`, including SR-35: the local identity goes only after the server confirms.
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type ClaudeHome, makeClaudeHome } from '@keeprate/testkit';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createIdentity, readIdentity } from '../src/identity';
import { API, FakeWeb, identityFile, runCli, testBuild } from './helpers';

let home: ClaudeHome;
beforeAll(async () => {
  home = await makeClaudeHome('both-sources-merge');
});
afterAll(() => home.cleanup());

const SECRET = `kr1_${'C'.repeat(43)}`;
const STORED = JSON.stringify({
  v: 1,
  secret: SECRET,
  createdAt: '2026-12-01T00:00:00.000Z',
  contributor: 42,
});

async function store(content = STORED): Promise<string> {
  const file = identityFile(home);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
  return file;
}
beforeEach(async () => {
  await store();
});

const web = () => new FakeWeb({ now: home.now });
const answer =
  (status: number, body = '') =>
  () =>
    new Response(body || null, { status });
const apiError = (code: string) => JSON.stringify({ ok: false, error: code, message: 'x' });

describe('whoami', () => {
  it('describes the local identity without the secret or any request', async () => {
    const result = await runCli(home, ['whoami']);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('KeepRate identity created 2026-12-01.\nContributor #42.\n');
    expect(result.stdout).toMatch(/Stored in ~\/\S*keeprate\/identity\.json\. Nothing was contacted\./);
    expect(result.stdout).not.toContain(SECRET);
  });

  it('prints exactly what the server stores', async () => {
    const server = web();
    const snapshot = { contributor_no: 42, first_day: '2026-12-01', skills: [{ id: 'gh:a/b:c', u: 1 }] };
    server.apiOverride = () => new Response(JSON.stringify({ ok: true, snapshot }));
    const result = await runCli(home, ['whoami', '--remote'], { web: server });
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout.slice(result.stdout.indexOf('{')))).toEqual(snapshot);
    expect(server.requests).toMatchObject([
      { method: 'GET', url: `${API}/v1/snapshot`, headers: { Authorization: `KeepRate ${SECRET}` } },
    ]);
    expect(result.stdout).not.toContain(SECRET);
  });

  it('says so when nothing is stored', async () => {
    const result = await runCli(home, ['whoami', '--remote'], { web: web() });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe('The server has nothing stored for this identity.\n');
  });

  it.each([
    [503, apiError('unavailable'), 7],
    [429, apiError('too_many_requests'), 7],
    [200, '{"ok":true}', 7],
    [401, apiError('unauthorized'), 6],
  ])('exits %s -> %s', async (status, body, code) => {
    const server = web();
    server.apiOverride = answer(status, body);
    expect((await runCli(home, ['whoami', '--remote'], { web: server })).code).toBe(code);
  });

  it('copes with no identity and a damaged one', async () => {
    await store('{}');
    expect((await runCli(home, ['whoami'])).code).toBe(1);
    await store('x'.repeat(5000));
    expect((await runCli(home, ['whoami'])).stderr).toContain('identity file is damaged');
    await import('node:fs/promises').then((fs) => fs.rm(identityFile(home)));
    const none = await runCli(home, ['whoami', '--remote']);
    expect(none.code).toBe(0);
    expect(none.stdout).toContain('No KeepRate identity on this machine');
    expect(none.stdout).toContain('nothing was sent');
  });
});

describe('forget', () => {
  it('SR-35: keeps the identity when the server is down', async () => {
    const server = web();
    server.down = true;
    const result = await runCli(home, ['forget'], { web: server });
    expect(result.code).toBe(7);
    expect(result.stderr).toContain('Your local identity was kept');
    expect(await readFile(identityFile(home), 'utf8')).toBe(STORED);
  });

  it.each([
    ['500', 500, apiError('internal'), 7],
    ['503', 503, apiError('unavailable'), 7],
    ['429', 429, apiError('too_many_requests'), 7],
    ['401', 401, apiError('unauthorized'), 6],
    ['a 404 that is not from the API', 404, '<html>There is nothing here yet</html>', 6],
    ['403', 403, 'blocked', 6],
    ['a 200 block page from a proxy', 200, '<html>Access blocked by your proxy</html>', 7],
    ['a 200 that claims success', 200, '{"ok":true}', 7],
    ['a 202', 202, '', 7],
    ['a redirect', 302, '', 7],
    ["a 404 whose JSON is not the API's", 404, '{"error":"nope"}', 6],
  ])('SR-35: keeps the identity on %s', async (_name, status, body, code) => {
    const server = web();
    server.apiOverride = answer(status, body);
    const result = await runCli(home, ['forget'], { web: server });
    expect(result.code).toBe(code);
    expect(result.stderr).toContain('Your local identity was kept');
    expect(existsSync(identityFile(home))).toBe(true);
  });

  it.each([
    [204, '', 'Deleted: your snapshot on the server and the local identity.'],
    [404, apiError('not_found'), 'The server had nothing stored for you. The local identity was deleted.'],
  ])('deletes it after %s', async (status, body, message) => {
    const server = web();
    server.apiOverride = answer(status, body);
    const result = await runCli(home, ['forget'], { web: server });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(`${message}\n`);
    expect(server.requests).toMatchObject([{ method: 'DELETE', url: `${API}/v1/snapshot` }]);
    expect(existsSync(identityFile(home))).toBe(false);
  });

  it('--local-only deletes without a request and warns', async () => {
    const result = await runCli(home, ['forget', '--local-only']);
    expect(result.code).toBe(0);
    expect(result.stderr).toContain('nothing was deleted on the server');
    expect(result.stderr).toContain('expires after 120 days');
    expect(existsSync(identityFile(home))).toBe(false);
    expect((await runCli(home, ['forget'])).stdout).toContain('Nothing to forget');
  });

  it('handles a damaged identity', async () => {
    await store('broken');
    const result = await runCli(home, ['forget']);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('--local-only');
    expect((await runCli(home, ['forget', '--local-only'])).code).toBe(0);
  });

  it('keeps the identity when the build has no API origin', async () => {
    const build = testBuild();
    build.origins.production.api = 'https://keeprate-api.CF_SUBDOMAIN.workers.dev';
    for (const argv of [['forget'], ['whoami', '--remote']]) {
      const result = await runCli(home, argv, { build });
      expect(result.code).toBe(7);
      expect(result.stderr).toContain('API origin not configured in this build');
    }
    expect(existsSync(identityFile(home))).toBe(true);
  });
});

describe('the identity file', () => {
  it('is never overwritten when it is created', async () => {
    await expect(createIdentity(identityFile(home), home.now)).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await readFile(identityFile(home), 'utf8')).toBe(STORED);
  });

  it('is rejected unless every field is valid', async () => {
    const good = JSON.parse(STORED);
    for (const bad of [
      { ...good, v: 2 },
      { ...good, secret: 'kr1_short' },
      { ...good, createdAt: 'yesterday' },
      null,
      [],
    ]) {
      expect(await readIdentity(await store(JSON.stringify(bad)))).toEqual({ kind: 'damaged' });
    }
    const odd = await readIdentity(await store(JSON.stringify({ ...good, contributor: -1 })));
    expect(odd).toMatchObject({ kind: 'ok', identity: { secret: SECRET } });
    expect(odd.kind === 'ok' && 'contributor' in odd.identity).toBe(false);
  });
});
