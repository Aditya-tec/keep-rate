import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ISSUE_TITLE, main as monitor } from '../src/ops/monitor';
import { RETENTION_SQL, main as retention, runRetention } from '../src/ops/retention';
import { overThresholds, THRESHOLDS, type Usage } from '../src/ops/usage';
import {
  catalogFiles,
  fakeFetch,
  type Handler,
  json,
  noSleep,
  originsFile,
  publicKeysFile,
  signedData,
  siteHandler,
} from './fixtures/a/helpers';

const SITE = 'https://site.example';
const d1Env = { CF_ACCOUNT_ID: 'a', CF_D1_DATABASE_ID: 'd', CF_TOKEN_D1_JOBS: 't' };

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('retention', () => {
  it('deletes snapshots older than 120 days and prints only the count', async () => {
    const server = fakeFetch(() =>
      json({ success: true, result: [{ success: true, results: [], meta: { changes: 3 } }] }),
    );
    await expect(retention({ env: d1Env, retry: { fetchImpl: server.fetchImpl } })).resolves.toBe(0);
    expect(server.calls[0]?.body).toEqual({ sql: RETENTION_SQL, params: [] });
    expect(RETENTION_SQL).toContain("date('now','-120 days')");
    expect(vi.mocked(console.log).mock.calls).toEqual([['deleted 3 snapshots']]);
  });

  it('fails when the count is missing', async () => {
    const server = fakeFetch(() => json({ success: true, result: [{ success: true, results: [] }] }));
    await expect(runRetention({ env: d1Env, retry: { fetchImpl: server.fetchImpl } })).rejects.toThrow(
      /how many/,
    );
  });
});

interface Site {
  headers?: Record<string, string>;
  apiStatus?: number;
  age?: number;
  issue?: { number: number; title: string; body: string };
  analytics?: Handler;
  env?: Record<string, string>;
  /** UTC hour of the run; usage is only checked in hour 0. */
  hour?: number;
}

const SECURE = { 'content-security-policy': "default-src 'none'", 'strict-transport-security': 'max-age=1' };

async function run(site: Site = {}) {
  const now = new Date(Date.UTC(2026, 11, 24, site.hour ?? 0, 15));
  const dir = await signedData(catalogFiles(['gh:a/b:s']), {
    generatedAt: new Date(now.getTime() - (site.age ?? 3_600_000)).toISOString(),
  });
  const server = fakeFetch(
    (c) =>
      c.url.href === `${SITE}/` ? new Response('<html>', { headers: site.headers ?? SECURE }) : undefined,
    siteHandler(SITE, dir),
    (c) => (c.url.href === 'https://api.example/v1/health' ? json({}, site.apiStatus ?? 200) : undefined),
    (c) => (c.url.pathname.endsWith('/graphql') ? site.analytics?.(c) : undefined),
    (c) => {
      if (c.url.hostname !== 'api.github.com') return undefined;
      return c.method === 'GET' ? json(site.issue ? [site.issue] : []) : json({});
    },
  );
  const code = await monitor(
    { GITHUB_TOKEN: 'gh-secret', GITHUB_REPOSITORY: 'o/r', ...site.env },
    {
      now,
      fetchImpl: server.fetchImpl,
      sleep: noSleep,
      originsFile: originsFile(),
      publicKeysFile: publicKeysFile(),
    },
  );
  const writes = server.calls.filter((c) => c.url.hostname === 'api.github.com' && c.method !== 'GET');
  const output = vi.mocked(console.log).mock.calls.flat().join('\n');
  return {
    code,
    output,
    writes: writes.map((c) => `${c.method} ${c.url.pathname.replace('/repos/o/r', '')}`),
    bodies: writes.map((c) => c.body as { title?: string; body?: string; state?: string }),
    queries: server.calls
      .filter((c) => c.url.pathname.endsWith('/graphql'))
      .map((c) => (c.body as { variables: Record<string, string> }).variables),
  };
}

const usage =
  (requests: number): Handler =>
  (call) => {
    const query = (call.body as { query: string }).query;
    const account = query.includes('workersInvocationsAdaptive')
      ? { workersInvocationsAdaptive: [{ sum: { requests }, quantiles: { cpuTimeP99: 900 } }] }
      : {
          d1AnalyticsAdaptiveGroups: [{ sum: { rowsRead: 10, rowsWritten: 2 } }],
          d1StorageAdaptiveGroups: [{ max: { databaseSizeBytes: 1000 } }],
        };
    return json({ data: { viewer: { accounts: [account] } } });
  };

const ANALYTICS = { CF_ACCOUNT_ID: 'a', CF_TOKEN_ANALYTICS: 'analytics-secret' };

describe('monitor', () => {
  it('touches no issue while everything passes', async () => {
    const r = await run();
    expect(r.code).toBe(0);
    expect(r.writes).toEqual([]);
    expect(r.output).toContain('issue: none');
    expect(r.output).toContain('skipped usage');
  });

  it('opens one issue naming the failing checks, without secrets', async () => {
    const r = await run({
      headers: {},
      apiStatus: 503,
      age: 8 * 3_600_000,
      env: ANALYTICS,
      analytics: usage(80_000),
    });
    expect(r.code).toBe(0);
    expect(r.writes).toEqual(['POST /labels', 'POST /issues']);
    const body = r.bodies[1]?.body ?? '';
    expect(r.bodies[1]?.title).toBe(ISSUE_TITLE);
    expect(body).toContain('missing headers: content-security-policy, strict-transport-security');
    expect(body).toContain('data is stale');
    expect(body).toContain('HTTP 503');
    expect(body).toContain('- **usage**: on 2026-12-23: Workers requests in the day: 80000');
    expect(body).toContain('<!-- failing:site,data,api,usage -->');
    expect(body + r.output).not.toMatch(/secret/);
  });

  it('comments only when the set of failing checks changes', async () => {
    const issue = { number: 9, title: ISSUE_TITLE, body: '<!-- failing:api -->' };
    const same = await run({ apiStatus: 500, issue });
    expect(same.writes).toEqual(['PATCH /issues/9']);
    const changed = await run({ apiStatus: 500, headers: {}, issue });
    expect(changed.writes).toEqual(['POST /issues/9/comments', 'PATCH /issues/9']);
  });

  it('closes the issue once checks pass again', async () => {
    const r = await run({
      issue: { number: 9, title: ISSUE_TITLE, body: '' },
      env: ANALYTICS,
      analytics: usage(1),
    });
    expect(r.writes).toEqual(['POST /issues/9/comments', 'PATCH /issues/9']);
    expect(r.bodies[1]).toEqual({ state: 'closed' });
    expect(r.output).toContain('below the alarm thresholds');
  });

  it('checks usage once a day, over the whole previous day', async () => {
    for (const hour of [1, 12, 23]) {
      const other = await run({ hour, env: ANALYTICS, analytics: usage(80_000) });
      expect(other.queries).toEqual([]);
      expect(other.writes).toEqual([]);
    }
    const due = await run({ env: ANALYTICS, analytics: usage(1) });
    expect(due.queries).toEqual([
      { account: 'a', start: '2026-12-23T00:00:00Z', end: '2026-12-23T23:59:59.999Z' },
      { account: 'a', date: '2026-12-23' },
    ]);
  });

  it('keeps a usage alarm open until a later daily check passes', async () => {
    const body = '- **usage**: on 2026-12-23: Workers requests in the day: 80000\n\n<!-- failing:usage -->';
    const issue = { number: 9, title: ISSUE_TITLE, body };
    // Other hours, and a daily check that cannot be run, change nothing but the time.
    for (const site of [
      { hour: 7, env: ANALYTICS },
      { env: ANALYTICS, analytics: () => json({ errors: [{ message: 'unknown field' }] }) },
    ]) {
      const r = await run({ ...site, issue });
      expect(r.writes).toEqual(['PATCH /issues/9']);
      expect(r.bodies[0]?.body).toContain('Workers requests in the day: 80000');
      expect(r.bodies[0]?.body).toContain('<!-- failing:usage -->');
    }
    // Another check failing is added to it.
    const api = await run({ hour: 7, env: ANALYTICS, apiStatus: 500, issue });
    expect(api.bodies.at(-1)?.body).toContain('<!-- failing:api,usage -->');
    const passed = await run({ env: ANALYTICS, analytics: usage(1), issue });
    expect(passed.bodies.at(-1)).toEqual({ state: 'closed' });
  });

  it('skips usage when the analytics API cannot be queried', async () => {
    const r = await run({
      env: ANALYTICS,
      analytics: () => json({ errors: [{ message: 'unknown field' }] }),
    });
    expect(r.writes).toEqual([]);
    expect(r.output).toContain('unknown field');
  });

  it('exits 1 on a failure it cannot report', async () => {
    const r = await run({ apiStatus: 500, env: { GITHUB_TOKEN: '' } });
    expect(r.code).toBe(1);
    expect(r.writes).toEqual([]);
    expect((await run({ env: { GITHUB_TOKEN: '' } })).code).toBe(0);
  });

  it('reports an unreachable site and a missing key file', async () => {
    const server = fakeFetch(() => {
      throw new TypeError('fetch failed');
    });
    const code = await monitor(
      {},
      {
        fetchImpl: server.fetchImpl,
        sleep: noSleep,
        originsFile: originsFile(),
        publicKeysFile: 'none.json',
      },
    );
    expect(code).toBe(1);
    const output = vi.mocked(console.log).mock.calls.flat().join('\n');
    expect(output).toContain('is unreachable');
    expect(output).toContain('none.json is missing');
  });

  it('lists every threshold that was passed', () => {
    const none: Usage = {
      workerRequests: 0,
      workerCpuP99Us: 0,
      d1RowsRead: 0,
      d1RowsWritten: 0,
      d1LargestDatabaseBytes: 0,
      d1TotalBytes: 0,
    };
    expect(overThresholds(none)).toEqual([]);
    const all: Usage = {
      workerRequests: THRESHOLDS.workerRequests + 1,
      workerCpuP99Us: THRESHOLDS.workerCpuP99Us + 1,
      d1RowsRead: THRESHOLDS.d1RowsRead + 1,
      d1RowsWritten: THRESHOLDS.d1RowsWritten + 1,
      d1LargestDatabaseBytes: THRESHOLDS.d1DatabaseBytes + 1,
      d1TotalBytes: THRESHOLDS.d1TotalBytes + 1,
    };
    expect(overThresholds(all)).toHaveLength(6);
  });
});
