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
      skills: JSON.stringify(payload.skills.map(({ id, u, c, e }) => [id, u, c, e, 0])),
      // No signed catalog is configured here, so the IDs are unverified.
      ids_verified: 0,
    });
    expect(row?.net_bucket).toBeGreaterThanOrEqual(0);
    expect(row?.net_bucket).toBeLessThanOrEqual(65535);

    // New install: one SELECT and one batch of three, writing the hour's budget, the counter and the row.
    expect(executed).toHaveLength(4);
    expect(written(executed)).toBe(3);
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
    const { app, clock, submit, stored } = setup();
    const secret = newSecret();
    const first = (await (await submit(secret)).response.json()) as SubmitBody;
    const numbered = (await counter()) as number;

    // The second request ran its SELECT before the first one inserted.
    const h = harness();
    let selects = 0;
    const blind = {
      prepare: (sql: string) =>
        sql.startsWith('SELECT updated_minute') && selects++ === 0
          ? { bind: () => ({ all: async () => ({ results: [] }) }) }
          : h.env.DB.prepare(sql),
      batch: (statements: D1PreparedStatement[]) => h.env.DB.batch(statements),
    } as unknown as D1Database;
    const before = await stored(secret);
    const payload = makePayload({ totals: { installed: 99, eligible: 9, used: 4 } });
    const response = await app.fetch(await submitRequest({ secret, payload, nowMs: clock.now }), {
      ...h.env,
      DB: blind,
    });
    // The loser is throttled, like any second submission, and takes no number.
    expect(await errorOf(response)).toEqual([429, 'too_many_requests']);
    expect(response.headers.get('Retry-After')).toBe('600');
    expect(await stored(secret)).toEqual(before);
    expect(before.contributor_no).toBe(first.contributor);
    expect(await counter()).toBe(numbered);
    expect(written(h.executed)).toBe(0);
  });

  it('counts fifty concurrent identical submissions once', async () => {
    const { app, clock } = setup();
    const h = harness();
    const request = await submitRequest({ nowMs: clock.now });
    const numbered = (await counter()) as number;
    const count = (await rows('SELECT COUNT(*) AS n FROM snapshots'))[0]?.n as number;

    const replies = await Promise.all(Array.from({ length: 50 }, () => app.fetch(request.clone(), h.env)));

    expect(replies.map((r) => r.status).sort()).toEqual([200, ...Array<number>(49).fill(429)]);
    expect(await counter()).toBe(numbered + 1);
    expect((await rows('SELECT COUNT(*) AS n FROM snapshots'))[0]?.n).toBe(count + 1);
    expect(written(h.executed)).toBe(3);
  });

  it('keeps the throttle when two updates race', async () => {
    const { app, clock, submit, stored } = setup();
    const secret = newSecret();
    await submit(secret);
    const before = await stored(secret);

    // The SELECT returns a stale row; the guarded UPDATE must still refuse, and charge nothing.
    clock.now += MINUTE;
    for (const size of [0, 1_000_000]) {
      const h = harness();
      let selects = 0;
      const stale = {
        prepare: (sql: string) =>
          sql.startsWith('SELECT updated_minute') && selects++ === 0
            ? {
                bind: () => ({
                  all: async () => ({
                    results: [{ updated_minute: 0, contributor_no: before.contributor_no, size }],
                  }),
                }),
              }
            : h.env.DB.prepare(sql),
        batch: (statements: D1PreparedStatement[]) => h.env.DB.batch(statements),
      } as unknown as D1Database;
      const response = await app.fetch(await submitRequest({ secret, nowMs: clock.now }), {
        ...h.env,
        DB: stale,
      });
      expect(await errorOf(response)).toEqual([429, 'too_many_requests']);
      expect(await stored(secret)).toEqual(before);
      expect(written(h.executed)).toBe(0);
    }
  });

  it('replaces every column except the key, contributor_no and first_day', async () => {
    const columns = (await rows('PRAGMA table_info(snapshots)')).map((column) => column.name);
    expect([...MUTABLE_COLUMNS, 'install_hash', 'contributor_no', 'first_day'].sort()).toEqual(
      [...columns].sort(),
    );
  });
});

describe('storage limits (ADR-023)', () => {
  const HOUR = 60 * MINUTE;
  /** Bytes charged to the clock's hour. */
  const charged = async (nowMs: number) => {
    const hour = Math.floor(nowMs / HOUR);
    const name = `stored_bytes:${String(hour % 24).padStart(2, '0')}`;
    const [row] = await rows(`SELECT value FROM counters WHERE name = '${name}'`);
    const value = Number(row?.value ?? 0);
    return Math.floor(value / 1_000_000_000) === hour ? value % 1_000_000_000 : 0;
  };
  /** A payload with `n` skills, and the bytes its column takes. */
  const sized = (n: number) => {
    const payload = makePayload({
      totals: { installed: 500, eligible: 500, used: 500 },
      skills: Array.from({ length: n }, (_, i) => ({
        id: `gh:acme/skills:skills/s${String(i).padStart(3, '0')}`,
        used: true,
        uses: 1,
        eligible: true,
        method: 'fp' as const,
      })),
    });
    const column = JSON.stringify(payload.skills.map(({ id, u, c, e }) => [id, u, c, e, 0]));
    return { payload, bytes: column.length };
  };
  /** Each test starts in hours of its own, later than the ones before. */
  function scene(hoursFromStart: number) {
    const { app, clock } = clockedApp();
    clock.now = START + hoursFromStart * HOUR;
    const send = async (secret: string, caps: { hour?: number; day?: number }, n = 3) => {
      const h = harness({
        KR_NEW_INSTALL_BYTES_PER_HOUR: String(caps.hour ?? 4_000_000),
        KR_NEW_INSTALL_BYTES_PER_DAY: String(caps.day ?? 60_000_000),
      });
      const request = await submitRequest({ secret, payload: sized(n).payload, nowMs: clock.now });
      const response = await app.fetch(request, h.env);
      // The spec's bound holds on every path.
      expect(written(h.executed)).toBeLessThanOrEqual(3);
      return { status: response.status, written: written(h.executed), response };
    };
    const remove = (secret: string) => app.fetch(snapshotRequest('DELETE', secret), harness().env);
    const column = async (secret: string) => {
      const response = await app.fetch(snapshotRequest('GET', secret), harness().env);
      return ((await response.json()) as { snapshot: { skills: unknown[] } }).snapshot.skills.length;
    };
    return { app, clock, send, remove, column };
  }

  it('charges a new install at least 4096 bytes and refuses one that does not fit the hour', async () => {
    const { clock, send, remove } = scene(48);
    const [first, second, third] = [newSecret(), newSecret(), newSecret()];
    const numbered = (await counter()) as number;
    const caps = { hour: 9000 };

    for (const secret of [first, second]) {
      expect(await send(secret, caps)).toMatchObject({ status: 200, written: 3 });
    }
    expect(await charged(clock.now)).toBe(2 * 4096);

    const refused = await send(third, caps);
    expect(await errorOf(refused.response)).toEqual([503, 'unavailable']);
    expect(refused.written).toBe(0);
    expect(await counter()).toBe(numbered + 2);
    expect(await charged(clock.now)).toBe(2 * 4096);

    // Updates that do not grow the row, and deletes, go on even with nothing left.
    clock.now += 11 * MINUTE;
    expect(await send(first, { hour: 0, day: 0 })).toMatchObject({ status: 200, written: 1 });
    clock.now += 11 * MINUTE;
    expect(await send(first, { hour: 0, day: 0 }, 1)).toMatchObject({ status: 200, written: 1 });
    expect((await remove(second)).status).toBe(204);

    clock.now = START + 49 * HOUR;
    expect(await send(third, caps)).toMatchObject({ status: 200, written: 3 });
  });

  it('charges growth in whole pages, and refuses only a growing update while over budget', async () => {
    const { clock, send, column } = scene(72);
    const secret = newSecret();
    await send(secret, {});
    // A few hundred bytes of growth are one page.
    expect(sized(20).bytes - sized(3).bytes).toBeLessThan(4096);
    const growth = 4096;

    clock.now += 11 * MINUTE;
    const used = await charged(clock.now);
    for (const caps of [{ hour: used + growth - 1 }, { day: 100 }]) {
      const refused = await send(secret, caps, 20);
      expect(await errorOf(refused.response)).toEqual([503, 'unavailable']);
      expect(refused.written).toBe(0);
      expect(await column(secret)).toBe(3);
      expect(await charged(clock.now)).toBe(used);
    }
    // Exactly enough room: the row and the hour's counter are written.
    expect(await send(secret, { hour: used + growth }, 20)).toMatchObject({ status: 200, written: 2 });
    expect(await column(secret)).toBe(20);
    expect(await charged(clock.now)).toBe(used + growth);

    // Just over one page of growth is two.
    const more = sized(180).bytes - sized(20).bytes;
    expect(more).toBeGreaterThan(4096);
    expect(more).toBeLessThan(8192);
    clock.now += 11 * MINUTE;
    const before = await charged(clock.now);
    expect(await send(secret, {}, 180)).toMatchObject({ status: 200, written: 2 });
    expect(await charged(clock.now)).toBe(before + 8192);
  });

  it('charges concurrent copies of a growing update once', async () => {
    const { app, clock, send } = scene(96);
    const secret = newSecret();
    await send(secret, {});
    clock.now += 11 * MINUTE;
    const used = await charged(clock.now);
    const h = harness();
    const request = await submitRequest({ secret, payload: sized(20).payload, nowMs: clock.now });

    const replies = await Promise.all(Array.from({ length: 20 }, () => app.fetch(request.clone(), h.env)));

    expect(replies.map((r) => r.status).sort()).toEqual([200, ...Array<number>(19).fill(429)]);
    expect(written(h.executed)).toBe(2);
    expect(await charged(clock.now)).toBe(used + 4096);
  });

  it('caps a rolling 24 hours, and reuses the ring without any cleanup', async () => {
    const { clock, send } = scene(200);
    const caps = { day: 9000 };
    const at = async (hour: number) => {
      clock.now = START + hour * HOUR;
      return (await send(newSecret(), caps)).status;
    };
    expect(await at(200)).toBe(200);
    expect(await at(201)).toBe(200);
    expect(await at(202)).toBe(503);
    expect(await at(223)).toBe(503);
    // Hour 200 has left the window, and its row starts again from zero.
    expect(await at(224)).toBe(200);
    expect(await charged(clock.now)).toBe(4096);
    expect(await at(224)).toBe(503);
  });

  it('stores nothing new with a budget of zero', async () => {
    const { send } = scene(300);
    for (const caps of [{ hour: 0 }, { day: 0 }]) {
      expect(await send(newSecret(), caps)).toMatchObject({ status: 503, written: 0 });
    }
  });

  it('stores a maximum payload compactly and returns it in the public shape', async () => {
    const { app, clock } = clockedApp();
    clock.now = START + 400 * HOUR;
    const secret = newSecret();
    const methods = ['fp', 'lock', 'plugin'] as const;
    const payload = makePayload({
      totals: { installed: 400, eligible: 400, used: 400 },
      skills: Array.from({ length: 400 }, (_, i) => ({
        id: `gh:some-owner/some-repo:skills/skill-${String(i).padStart(4, '0')}`,
        used: true,
        uses: 50,
        eligible: true,
        method: methods[i % 3] as (typeof methods)[number],
      })),
    });
    const body = canonicalPayloadJson(payload);
    expect(body.length).toBeGreaterThan(31_000);
    const request = await submitRequest({ secret, body, nowMs: clock.now });
    expect((await app.fetch(request, harness().env)).status).toBe(200);

    const response = await app.fetch(snapshotRequest('GET', secret), harness().env);
    const { snapshot } = (await response.json()) as { snapshot: { contributor_no: number; skills: unknown } };
    expect(snapshot.skills).toEqual(payload.skills);
    const [row] = await rows(
      `SELECT length(skills) AS size, skills FROM snapshots WHERE contributor_no = ${snapshot.contributor_no}`,
    );
    // The bound that keeps the free database usable: well under the size of the request.
    expect(row?.size).toBeLessThan(22_000);
    expect(row?.size as number).toBeLessThan(body.length * 0.7);
    // Charged at its stored size in whole pages (21.6 KB is six), not the size of the request.
    expect(await charged(clock.now)).toBe(6 * 4096);
    expect((JSON.parse(row?.skills as string) as unknown[][]).slice(0, 3).map((s) => s[4])).toEqual([
      0, 1, 2,
    ]);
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
    // Hours of its own, far from the other tests'. Room for one install.
    const budget = { epochHour: 900_000, perHour: 5000, perDay: 5000, minCharge: 4096 };
    const number = await insertInstall(spy.db, hash, '2026-12-24', values as never, budget);
    // Stored already, then over budget.
    expect(await insertInstall(spy.db, hash, '2026-12-24', values as never, budget)).toBeUndefined();
    expect(
      await insertInstall(spy.db, 'cd'.repeat(32), '2026-12-24', values as never, budget),
    ).toBeUndefined();
    expect(await findInstall(spy.db, hash)).toEqual({ updated_minute: 1, contributor_no: number, size: 1 });
    expect(await updateInstall(spy.db, hash, values as never, 0, 1, budget)).toBe(false);
    expect(await updateInstall(spy.db, hash, values as never, 1, 1, budget)).toBe(true);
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
