import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { d1Query, d1Raw, isReadOnlySql } from '../src/lib/d1';
import { fetchWithRetry, readCapped, retryAfterMs, sleep } from '../src/lib/fetch';
import { readJsonIfExists, setOutput, writeText } from '../src/lib/files';
import { createGitHub, findOpsIssue, GitHubError, GitHubRateLimitError } from '../src/lib/github';
import { limiter } from '../src/lib/limit';
import { isMain, runMain, scriptArgs } from '../src/lib/main';
import { krEnv, loadOrigins } from '../src/lib/origins';
import { fakeFetch, json, noSleep, tempDir } from './fixtures/a/helpers';

const env = { CF_ACCOUNT_ID: 'acc', CF_D1_DATABASE_ID: 'db', CF_TOKEN_D1_JOBS: 'cf-secret-token' };
const ok = (results: unknown[], meta = {}) =>
  json({ success: true, errors: [], result: [{ success: true, results, meta }] });

describe('d1 client', () => {
  it('posts sql and params with the token and returns rows', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ok([{ a: 1 }]));
    await expect(d1Query('SELECT ? AS a', [1], { env, retry: { fetchImpl } })).resolves.toEqual([{ a: 1 }]);
    expect(calls[0]?.url.href).toBe('https://api.cloudflare.com/client/v4/accounts/acc/d1/database/db/query');
    expect(calls[0]?.headers.get('authorization')).toBe('Bearer cf-secret-token');
    expect(calls[0]?.body).toEqual({ sql: 'SELECT ? AS a', params: [1] });
  });

  it('names the missing variables', async () => {
    await expect(d1Query('SELECT 1', [], { env: {} })).rejects.toThrow(
      'CF_ACCOUNT_ID, CF_D1_DATABASE_ID, CF_TOKEN_D1_JOBS',
    );
  });

  it('retries reads after 429, 5xx and network errors', async () => {
    let attempt = 0;
    const { fetchImpl } = fakeFetch(() => {
      attempt++;
      if (attempt === 1) return json({}, 429, { 'retry-after': '1' });
      if (attempt === 2) return new Response('oops', { status: 502 });
      if (attempt === 3) throw new TypeError('fetch failed');
      return ok([1]);
    });
    await expect(d1Query('SELECT 1', [], { env, retry: { fetchImpl, sleep: noSleep } })).resolves.toEqual([
      1,
    ]);
    expect(attempt).toBe(4);
  });

  it('does not repeat a write that may have been applied', async () => {
    const server = fakeFetch(() => json({ success: false, errors: [] }, 500));
    const write = d1Raw('INSERT INTO t VALUES (1)', [], {
      env,
      retry: { fetchImpl: server.fetchImpl, sleep: noSleep },
    });
    await expect(write).rejects.toThrow('D1 query failed (HTTP 500)');
    expect(server.calls).toHaveLength(1);
    const throttled = fakeFetch(() => json({}, 429));
    await expect(
      d1Raw('DELETE FROM t', [], {
        env,
        retry: { fetchImpl: throttled.fetchImpl, sleep: noSleep, retries: 2 },
      }),
    ).rejects.toThrow('429');
    expect(throttled.calls).toHaveLength(3);
  });

  it('reports API errors without the token', async () => {
    const { fetchImpl } = fakeFetch(() =>
      json({ success: false, errors: [{ code: 10000, message: 'bad token cf-secret-token' }] }, 401),
    );
    const error = await d1Query('SELECT 1', [], { env, retry: { fetchImpl } }).catch((e: Error) => e.message);
    expect(error).toContain('10000 bad token [redacted]');
    expect(error).not.toContain('cf-secret-token');
    const unsuccessful = fakeFetch(() => json({ success: true, result: [{ success: false }] }));
    await expect(
      d1Query('SELECT 1', [], { env, retry: { fetchImpl: unsuccessful.fetchImpl } }),
    ).rejects.toThrow();
  });

  it('paginates reads with LIMIT and OFFSET', async () => {
    const { fetchImpl, calls } = fakeFetch((c) => {
      const [, , offset] = (c.body as { params: number[] }).params;
      return ok(offset === 0 ? [1, 2] : [3]);
    });
    await expect(
      d1Query('SELECT x FROM t WHERE y > ?;', [0], { env, pageSize: 2, retry: { fetchImpl } }),
    ).resolves.toEqual([1, 2, 3]);
    expect((calls[1]?.body as { sql: string } | undefined)?.sql).toBe(
      'SELECT * FROM (\nSELECT x FROM t WHERE y > ?\n) LIMIT ? OFFSET ?',
    );
    await expect(d1Query('DELETE FROM t', [], { env, pageSize: 2 })).rejects.toThrow(TypeError);
    await expect(d1Query('SELECT 1', [], { env, pageSize: 0 })).rejects.toThrow(RangeError);
  });

  it('knows which statements only read', () => {
    expect(isReadOnlySql('-- note\n  SELECT 1')).toBe(true);
    expect(isReadOnlySql("WITH a AS (SELECT 'delete') SELECT * FROM a")).toBe(true);
    expect(isReadOnlySql('WITH a AS (SELECT 1) DELETE FROM t')).toBe(false);
    expect(isReadOnlySql('UPDATE t SET a = 1')).toBe(false);
  });
});

describe('fetch helpers', () => {
  it('reads Retry-After as seconds or a date', () => {
    const response = (value?: string) => new Response('', value ? { headers: { 'retry-after': value } } : {});
    expect(retryAfterMs(response('3'))).toBe(3000);
    expect(retryAfterMs(response('Thu, 01 Jan 1970 00:00:05 GMT'), 1000)).toBe(4000);
    expect(retryAfterMs(response('soon'))).toBeUndefined();
    expect(retryAfterMs(response())).toBeUndefined();
  });

  it('gives up with the last response or error, backing off exponentially', async () => {
    const waits: number[] = [];
    const wait = async (ms: number) => {
      waits.push(ms);
    };
    const failing = fakeFetch(() => new Response('', { status: 503 }));
    const response = await fetchWithRetry(
      'https://x.example',
      {},
      { fetchImpl: failing.fetchImpl, sleep: wait, retries: 3 },
    );
    expect(response.status).toBe(503);
    expect(waits).toEqual([500, 1000, 2000]);
    const broken = fakeFetch(() => {
      throw new TypeError('fetch failed');
    });
    await expect(
      fetchWithRetry('https://x.example', {}, { fetchImpl: broken.fetchImpl, sleep: wait, retries: 1 }),
    ).rejects.toThrow('fetch failed');
    await expect(
      fetchWithRetry('https://x.example', {}, { fetchImpl: broken.fetchImpl, retryNetworkErrors: false }),
    ).rejects.toThrow('fetch failed');
    await sleep(1);
  });

  it('caps body sizes, declared or streamed', async () => {
    await expect(readCapped(new Response('abc'), 3)).resolves.toHaveLength(3);
    await expect(readCapped(new Response('abcd'), 3)).resolves.toBeUndefined();
    await expect(
      readCapped(new Response('abcd', { headers: { 'content-length': '4' } }), 3),
    ).resolves.toBeUndefined();
    await expect(readCapped(new Response(null), 3)).resolves.toHaveLength(0);
  });
});

describe('github client', () => {
  const at = () => 1_000_000;

  it('sends the ETag and reports 304', async () => {
    const { fetchImpl, calls } = fakeFetch(() => new Response(null, { status: 304 }));
    const github = createGitHub({ token: 't', fetchImpl });
    await expect(github.request('/repos/a/b', { etag: '"e"' })).resolves.toEqual({
      notModified: true,
      status: 304,
      etag: '"e"',
    });
    expect(calls[0]?.headers.get('if-none-match')).toBe('"e"');
    expect(github.authenticated).toBe(true);
  });

  it('waits for a rate limit reset or Retry-After, then repeats', async () => {
    const answers = [
      json({}, 403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1003' }),
      json({ message: 'You have exceeded a secondary rate limit' }, 403),
      json({}, 429, { 'retry-after': '2' }),
      json({ ok: 1 }),
    ];
    const waits: number[] = [];
    const { fetchImpl } = fakeFetch(() => answers.shift());
    const github = createGitHub({
      fetchImpl,
      now: at,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    await expect(github.request('/x')).resolves.toMatchObject({ data: { ok: 1 } });
    expect(waits).toEqual([4000, 60_000, 2000]);
  });

  it('gives up on a distant reset or repeated throttling', async () => {
    const far = fakeFetch(() => json({}, 429, { 'retry-after': '7200' }));
    await expect(createGitHub({ fetchImpl: far.fetchImpl }).request('/x')).rejects.toThrow(
      GitHubRateLimitError,
    );
    const again = fakeFetch(() => json({}, 429));
    await expect(createGitHub({ fetchImpl: again.fetchImpl, sleep: noSleep }).request('/x')).rejects.toThrow(
      GitHubRateLimitError,
    );
    expect(again.calls).toHaveLength(4);
  });

  it('reports other errors and never repeats a failed write', async () => {
    const { fetchImpl, calls } = fakeFetch((c) =>
      c.method === 'POST' ? new Response('down', { status: 500 }) : json({ message: 'Forbidden' }, 403),
    );
    const github = createGitHub({ fetchImpl, sleep: noSleep });
    await expect(github.request('/x')).rejects.toThrow('GitHub GET /x failed (HTTP 403) Forbidden');
    await expect(github.request('/x', { method: 'POST', body: {} })).rejects.toThrow(GitHubError);
    expect(calls).toHaveLength(2);
  });

  it('finds an open ops issue by exact title, ignoring pull requests', async () => {
    const { fetchImpl } = fakeFetch(() =>
      json([
        { number: 1, title: 'T', body: '', pull_request: {} },
        { number: 2, title: 'T', body: '' },
      ]),
    );
    const github = createGitHub({ fetchImpl });
    await expect(findOpsIssue(github, 'o/r', 'T')).resolves.toMatchObject({ number: 2 });
    await expect(findOpsIssue(github, 'o/r', 'U')).resolves.toBeUndefined();
  });
});

describe('small helpers', () => {
  it('loads origins and validates the environment', () => {
    expect(loadOrigins('production').site).toBe('https://keeprate-app.pages.dev');
    expect(loadOrigins('staging').api).toContain('keeprate-api-staging');
    expect(krEnv(undefined)).toBe('production');
    expect(krEnv('')).toBe('production');
    expect(krEnv('staging')).toBe('staging');
    expect(() => krEnv('dev')).toThrow();
    const file = join(tempDir(), 'o.json');
    writeText(file, '{"production":{"site":"https://a.example/","api":"nope"}}');
    expect(() => loadOrigins('production', file)).toThrow('production.api');
    expect(() => loadOrigins('staging', file)).toThrow('no "staging"');
  });

  it('writes outputs only inside Actions and rejects multi-line values', () => {
    const file = join(tempDir(), 'out');
    setOutput('a', '1', {});
    setOutput('a', '1', { GITHUB_OUTPUT: file });
    expect(readFileSync(file, 'utf8')).toBe('a=1\n');
    expect(() => setOutput('a', '1\nb=2', { GITHUB_OUTPUT: file })).toThrow();
    expect(readJsonIfExists(file)).toBeUndefined();
    expect(readJsonIfExists(join(tempDir(), 'none'))).toBeUndefined();
  });

  it('detects the entry script, drops "--" and sets the exit code', async () => {
    const file = join(tempDir(), 's.ts');
    expect(isMain(pathToFileURL(file).href, file)).toBe(true);
    expect(isMain(pathToFileURL(file).href, `${file}x`)).toBe(false);
    expect(isMain(pathToFileURL(file).href, undefined)).toBe(false);
    expect(scriptArgs(['--', 'a', '--b'])).toEqual(['a', '--b']);
    const previous = process.exitCode;
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    runMain(async () => {
      throw new Error('boom');
    });
    await vi.waitFor(() => expect(process.exitCode).toBe(1));
    runMain(async () => {
      throw 'text';
    });
    runMain(async () => undefined);
    await vi.waitFor(() => expect(process.exitCode).toBe(0));
    expect(errors.mock.calls.flat()).toEqual(['boom', 'text']);
    errors.mockRestore();
    process.exitCode = previous;
  });

  it('runs at most N tasks at once', async () => {
    const limit = limiter(2);
    let active = 0;
    let peak = 0;
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map((n) =>
        limit(async () => {
          peak = Math.max(peak, ++active);
          await sleep(5);
          active--;
          return n;
        }),
      ),
    );
    expect(results).toEqual([1, 2, 3, 4, 5]);
    expect(peak).toBe(2);
  });
});
