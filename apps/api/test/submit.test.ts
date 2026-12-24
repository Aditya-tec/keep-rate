// Spec 7.2 steps 10 to 12: what is stored, contributor numbers, the per-install throttle, upserts and
// the D1 budget. Also how the Worker degrades when D1 or a secret is broken.
import { env } from 'cloudflare:workers';
import { canonicalPayloadJson, skillsSignature } from '@keeprate/protocol';
import { describe, expect, it } from 'vitest';
import { findInstall, insertInstall, MUTABLE_COLUMNS, updateInstall } from '../src/db';
import {
  clockedApp,
  type Executed,
  errorOf,
  harness,
  IDS,
  makePayload,
  newSecret,
  START,
  type SubmitBody,
  snapshotRequest,
  spyDb,
  submitRequest,
} from './helpers';
import { consoleLines } from './registry';

const MINUTE = 60_000;
const rows = async (sql: string) => (await env.DB.prepare(sql).all<Record<string, unknown>>()).results;
const counter = async () =>
  (await rows("SELECT value FROM counters WHERE name = 'contributor_no'"))[0]?.value;
const written = (executed: Executed[]) => executed.reduce((sum, q) => sum + q.rowsWritten, 0);

function setup() {
  const { app, clock } = clockedApp();
  /** Submits with a fresh harness, so the recorded queries are this request's only. */
  const submit = async (secret: string, options: Parameters<typeof submitRequest>[0] = {}) => {
    const h = harness();
    const request = await submitRequest({ secret, nowMs: clock.now, ...options });
    const response = await app.fetch(request, h.env);
    return { response, executed: h.executed };
  };
  const stored = async (secret: string) => {
    const response = await app.fetch(snapshotRequest('GET', secret), harness().env);
    return ((await response.json()) as { snapshot: Record<string, unknown> }).snapshot;
  };
  return { app, clock, submit, stored };
}

describe('storing a submission', () => {
  it('stores exactly the derived columns', async () => {
    const { submit } = setup();
    const before = (await counter()) as number;
    const payload = makePayload({ client: 'cli/1.4.2' });
    const { response, executed } = await submit(newSecret(), {
      payload,
      headers: { 'X-KeepRate-Client': 'cli/1.4.2' },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      contributor: before + 1,
      day: '2026-12-24',
      refreshHours: 2,
    });

    const [row] = await rows(`SELECT * FROM snapshots WHERE contributor_no = ${before + 1}`);
    expect(row).toEqual({
      install_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
      contributor_no: before + 1,
      first_day: '2026-12-24',
      updated_day: '2026-12-24',
      updated_minute: Math.floor(START / MINUTE),
      client: 'cli/1.4',
      sources: 3,
      observed_days: 30,
      active_days: 10,
      net_bucket: expect.any(Number),
      n_installed: 10,
      n_eligible: 8,
      n_used: 3,
      n_unmatched: 1,
      skills_sig: await skillsSignature(IDS),
      skills: JSON.stringify(payload.skills),
      // No signed catalog is configured here, so the IDs are unverified.
      ids_verified: 0,
    });
    expect(row?.net_bucket).toBeGreaterThanOrEqual(0);
    expect(row?.net_bucket).toBeLessThanOrEqual(65535);

    // New install: one SELECT and one batch of two, writing the counter and the row.
    expect(executed).toHaveLength(3);
    expect(written(executed)).toBe(2);
  });

  it('gives each new install the next contributor number', async () => {
    const { submit } = setup();
    const numbers: number[] = [];
    for (let i = 0; i < 3; i++) {
      const { response } = await submit(newSecret());
      numbers.push(((await response.json()) as SubmitBody).contributor);
    }
    const [first] = numbers as [number];
    expect(numbers).toEqual([first, first + 1, first + 2]);
  });

  it('throttles an install for ten minutes, then updates the same row', async () => {
    const { clock, submit, stored } = setup();
    const secret = newSecret();
    const first = (await (await submit(secret)).response.json()) as SubmitBody;
    const count = (await rows('SELECT COUNT(*) AS n FROM snapshots'))[0]?.n;
    const numbered = await counter();

    clock.now += 9 * MINUTE;
    const early = await submit(secret);
    expect(early.response.status).toBe(429);
    expect(early.response.headers.get('Retry-After')).toBe('60');
    expect(early.executed).toHaveLength(1);
    expect(written(early.executed)).toBe(0);

    clock.now = START + 24 * 60 * MINUTE;
    const payload = makePayload({ totals: { installed: 20, eligible: 9, used: 4 } });
    const later = await submit(secret, { payload });
    expect(later.response.status).toBe(200);
    expect(await later.response.json()).toMatchObject({ contributor: first.contributor, day: '2026-12-25' });
    // Existing install: one SELECT and one guarded UPDATE, one row written.
    expect(later.executed).toHaveLength(2);
    expect(written(later.executed)).toBe(1);

    expect(await stored(secret)).toMatchObject({
      contributor_no: first.contributor,
      first_day: '2026-12-24',
      updated_day: '2026-12-25',
      n_installed: 20,
    });
    expect((await rows('SELECT COUNT(*) AS n FROM snapshots'))[0]?.n).toBe(count);
    expect(await counter()).toBe(numbered);
  });

  it('allows the next submission at exactly ten minutes', async () => {
    const { clock, submit } = setup();
    const secret = newSecret();
    await submit(secret);
    clock.now += 10 * MINUTE;
    expect((await submit(secret)).response.status).toBe(200);
  });

  it('is idempotent for a replayed body', async () => {
    const { clock, submit, stored } = setup();
    const secret = newSecret();
    const body = canonicalPayloadJson(makePayload());
    await submit(secret, { body });
    const first = await stored(secret);
    clock.now += 10 * MINUTE;
    expect((await submit(secret, { body })).response.status).toBe(200);
    expect(await stored(secret)).toEqual({ ...first, updated_minute: Math.floor(clock.now / MINUTE) });
  });

  it('keeps one row and one number when two first submissions race', async () => {
    const { app, clock, submit } = setup();
    const secret = newSecret();
    const first = (await (await submit(secret)).response.json()) as SubmitBody;
    const numbered = (await counter()) as number;

    // The second request ran its SELECT before the first one inserted.
    const h = harness();
    const blind = {
      prepare: (sql: string) =>
        sql.startsWith('SELECT updated_minute')
          ? { bind: () => ({ all: async () => ({ results: [] }) }) }
          : h.env.DB.prepare(sql),
      batch: (statements: D1PreparedStatement[]) => h.env.DB.batch(statements),
    } as unknown as D1Database;
    const response = await app.fetch(await submitRequest({ secret, nowMs: clock.now }), {
      ...h.env,
      DB: blind,
    });
    expect(await response.json()).toMatchObject({ contributor: first.contributor });
    // The number taken by the loser is skipped, which spec 7.2 accepts.
    expect(await counter()).toBe(numbered + 1);
    expect(h.executed.reduce((sum, q) => sum + q.rowsWritten, 0)).toBeLessThanOrEqual(3);
  });

  it('keeps the throttle when two updates race', async () => {
    const { app, clock, submit, stored } = setup();
    const secret = newSecret();
    await submit(secret);
    const before = await stored(secret);

    // The SELECT returns a stale minute; the guarded UPDATE must still refuse.
    const h = harness();
    const stale = {
      prepare: (sql: string) =>
        sql.startsWith('SELECT updated_minute')
          ? {
              bind: () => ({
                all: async () => ({
                  results: [{ updated_minute: 0, contributor_no: before.contributor_no }],
                }),
              }),
            }
          : h.env.DB.prepare(sql),
    } as unknown as D1Database;
    clock.now += MINUTE;
    const response = await app.fetch(await submitRequest({ secret, nowMs: clock.now }), {
      ...h.env,
      DB: stale,
    });
    expect(await errorOf(response)).toEqual([429, 'too_many_requests']);
    expect(await stored(secret)).toEqual(before);
    expect(written(h.executed)).toBe(0);
  });

  it('replaces every column except the key, contributor_no and first_day', async () => {
    const columns = (await rows('PRAGMA table_info(snapshots)')).map((column) => column.name);
    expect([...MUTABLE_COLUMNS, 'install_hash', 'contributor_no', 'first_day'].sort()).toEqual(
      [...columns].sort(),
    );
  });
});

describe('database helpers', () => {
  it('report what they did', async () => {
    const spy = spyDb(env.DB);
    const values = Object.fromEntries(
      MUTABLE_COLUMNS.map((c) => [
        c,
        c.endsWith('day') || c === 'client' || c.startsWith('skills') ? 'x' : 1,
      ]),
    );
    const hash = 'ab'.repeat(32);
    expect(await findInstall(spy.db, hash)).toBeUndefined();
    const number = await insertInstall(spy.db, hash, '2026-12-24', values as never);
    expect(await findInstall(spy.db, hash)).toEqual({ updated_minute: 1, contributor_no: number });
    expect(await updateInstall(spy.db, hash, values as never, 0)).toBe(false);
    expect(await updateInstall(spy.db, hash, values as never, 1)).toBe(true);
  });
});

describe('failures', () => {
  const broken = {
    prepare: () => ({
      bind: () => ({
        all: async () => {
          throw new Error(`D1_ERROR: quota exceeded for 203.0.113.7 'secret value' ${'f'.repeat(64)}`);
        },
      }),
    }),
  } as unknown as D1Database;

  it('answers 503 when D1 fails, logging one scrubbed line', async () => {
    const { app } = clockedApp();
    const before = consoleLines.length;
    const request = await submitRequest({ headers: { 'CF-Ray': '203.0.113.7' } });
    const response = await app.fetch(request, { ...harness().env, DB: broken });
    expect(await errorOf(response)).toEqual([503, 'unavailable']);
    expect(consoleLines).toHaveLength(before + 1);
    const line = JSON.parse(consoleLines[before] as string) as Record<string, string>;
    expect(line).toEqual({
      level: 'error',
      // Never taken from a request header.
      requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      route: 'submit',
      error: 'UnavailableError',
      message: 'database query failed: D1_ERROR: quota exceeded for [redacted] [redacted] [redacted]',
    });
  });

  it('answers 503 for GET and DELETE too', async () => {
    const { app } = clockedApp();
    for (const method of ['GET', 'DELETE'] as const) {
      const env_ = {
        ...harness().env,
        DB: {
          prepare: () => ({
            bind: () => ({
              all: () => Promise.reject(new Error('down')),
              run: () => Promise.reject(new Error('down')),
            }),
          }),
        } as unknown as D1Database,
      };
      expect(await errorOf(await app.fetch(snapshotRequest(method, newSecret()), env_))).toEqual([
        503,
        'unavailable',
      ]);
    }
  });

  it.each(['KR_PEPPER', 'KR_NET_MASTER', 'KR_RL_KEY'] as const)(
    'answers a generic 500 when %s is missing or short',
    async (name) => {
      const { app } = clockedApp();
      for (const value of ['', 'c2hvcnQ=', 'not base64 !']) {
        const before = consoleLines.length;
        const h = harness({ [name]: value });
        const response = await app.fetch(await submitRequest(), h.env);
        expect(response.status).toBe(500);
        expect(await response.json()).toEqual({ ok: false, error: 'internal', message: 'internal error' });
        expect(consoleLines[before]).toContain(`"error":"ConfigError"`);
        expect(consoleLines[before]).toContain(name);
        expect(h.executed.filter((q) => q.rowsWritten > 0)).toEqual([]);
      }
    },
  );
});
