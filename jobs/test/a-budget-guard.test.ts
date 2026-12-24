import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUDGET_ISSUE_TITLE, decide, main, readDeployments } from '../src/publish/budget-guard';
import { fakeFetch, type Handler, json, noSleep, tempDir } from './fixtures/a/helpers';

interface Deployment {
  created_on: string;
  environment?: string;
}

const today = (time: string, environment = 'production'): Deployment => ({
  created_on: `2026-12-24T${time}:00Z`,
  environment,
});

/** `count` deployments this month (`latest` first), then 30 from the month before; 25 per page. */
function pages(count: number, totalPages = true, latest: Deployment[] = []): Handler {
  const all = [
    ...latest,
    ...Array.from({ length: count - latest.length }, () => ({ created_on: '2026-12-02T00:00:00Z' })),
    ...Array.from({ length: 30 }, () => ({ created_on: '2026-11-30T23:59:59Z' })),
  ];
  return (call) => {
    if (!call.url.pathname.endsWith('/pages/projects/keeprate-app/deployments')) return undefined;
    const page = Number(call.url.searchParams.get('page'));
    const result = all.slice((page - 1) * 25, page * 25);
    const info = totalPages ? { result_info: { total_pages: Math.ceil(all.length / 25) } } : {};
    return json({ success: true, result, ...info });
  };
}

const issues =
  (open: object[]): Handler =>
  (call) => {
    if (call.url.hostname !== 'api.github.com') return undefined;
    if (call.method === 'GET') return json(open);
    if (call.url.pathname.endsWith('/labels')) return json({ message: 'exists' }, 422);
    return json({});
  };

const now = (hour: number) => new Date(Date.UTC(2026, 11, 24, hour, 17));

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

function run(
  count: number,
  hour: number,
  env: Record<string, string> = {},
  open: object[] = [],
  latest: Deployment[] = [],
) {
  const output = join(tempDir(), 'out');
  const server = fakeFetch(pages(count, true, latest), issues(open));
  const code = main(
    { CF_ACCOUNT_ID: 'acc', CF_TOKEN_PAGES: 'tok', GITHUB_OUTPUT: output, ...env },
    { now: now(hour), fetchImpl: server.fetchImpl, sleep: noSleep },
  );
  return { code, calls: server.calls, output: () => readFileSync(output, 'utf8') };
}

describe('deploy budget', () => {
  it('slows above 400 and stops above 480', () => {
    expect(decide(400, 14, true).proceed).toBe(true);
    for (let hour = 0; hour < 24; hour++) {
      expect(decide(401, hour, true).proceed).toBe(hour % 6 === 0);
      expect(decide(480, hour, true).proceed).toBe(hour % 6 === 0);
      expect(decide(480, hour, false).proceed).toBe(true);
      expect(decide(481, hour, false).proceed).toBe(false);
    }
  });

  it('refreshes late in a slot when the cron fired late and nothing was deployed in it yet', async () => {
    // The 06:00 slot, seen from 07:17.
    for (const [latest, proceed] of [
      [[today('00:20')], true],
      [[today('05:59')], true],
      [[today('06:00')], false],
      [[today('06:40')], false],
      // A staging preview does not refresh production.
      [[today('06:40', 'preview')], true],
      [[today('06:50', 'preview'), today('06:40')], false],
    ] as [Deployment[], boolean][]) {
      const r = run(420, 7, {}, [], latest);
      await r.code;
      expect(r.output(), JSON.stringify(latest)).toBe(`proceed=${proceed}\n`);
    }
  });

  it('counts only this month, page by page, and stops at older pages', async () => {
    for (const totalPages of [true, false]) {
      const server = fakeFetch(pages(60, totalPages));
      const { count } = await readDeployments({
        accountId: 'acc',
        token: 'tok',
        project: 'keeprate-app',
        now: now(0),
        fetchImpl: server.fetchImpl,
      });
      expect(count).toBe(60);
      expect(server.calls.length).toBeLessThanOrEqual(4);
      expect(server.calls[0]?.headers.get('authorization')).toBe('Bearer tok');
    }
  });

  it('lets code changes and manual runs through without any request', async () => {
    for (const env of [{ TRIGGER: 'push' }, { GITHUB_EVENT_NAME: 'workflow_dispatch' }]) {
      const r = run(499, 3, env);
      await r.code;
      expect(r.output()).toBe('proceed=true\n');
      expect(r.calls).toHaveLength(0);
    }
  });

  it('writes the decision for scheduled runs', async () => {
    const early = run(10, 2, { GITHUB_EVENT_NAME: 'schedule' });
    await early.code;
    expect(early.output()).toBe('proceed=true\n');
    const slowed = run(420, 2, {}, [], [today('00:20')]);
    await slowed.code;
    expect(slowed.output()).toBe('proceed=false\n');
    expect(slowed.calls.every((c) => c.url.hostname === 'api.cloudflare.com')).toBe(true);
  });

  it('opens one issue above 480 and then only edits it', async () => {
    const github = { GITHUB_TOKEN: 'gh', GITHUB_REPOSITORY: 'o/r' };
    const first = run(481, 6, github);
    await first.code;
    expect(first.output()).toBe('proceed=false\n');
    const created = first.calls.find((c) => c.method === 'POST' && c.url.pathname === '/repos/o/r/issues');
    expect(created?.body).toMatchObject({ title: BUDGET_ISSUE_TITLE, labels: ['ops'] });

    const again = run(481, 8, github, [{ number: 4, title: BUDGET_ISSUE_TITLE, body: '' }]);
    await again.code;
    const writes = again.calls.filter((c) => c.url.hostname === 'api.github.com' && c.method !== 'GET');
    expect(writes.map((c) => `${c.method} ${c.url.pathname}`)).toEqual(['PATCH /repos/o/r/issues/4']);

    const silent = run(481, 8);
    await expect(silent.code).resolves.toBe(0);
    expect(console.warn).toHaveBeenCalled();
  });

  it('fails loudly when it cannot count', async () => {
    await expect(main({})).rejects.toThrow(/CF_TOKEN_PAGES/);
    const server = fakeFetch(() => json({ success: false }, 403));
    await expect(
      main({ CF_ACCOUNT_ID: 'a', CF_TOKEN_PAGES: 't' }, { fetchImpl: server.fetchImpl }),
    ).rejects.toThrow(/HTTP 403/);
  });
});
