# @keeprate/api

The KeepRate Worker (spec section 7): a plain `fetch` router on Cloudflare Workers with D1 and the Workers
Rate Limiting binding. It serves `share`, `whoami --remote` and `forget`; the site never calls it for page
views.

## Endpoints

| Method and path | Auth | Success | Notes |
|---|---|---|---|
| `POST /v1/snapshot` | secret + proof of work | `200 {"ok":true,"contributor":1,"day":"2026-12-30","refreshHours":2}` | Upserts this install's snapshot |
| `GET /v1/snapshot` | secret | `200 {"ok":true,"snapshot":{...}}` or `404` | Every stored column except `install_hash`; `skills` as the payload's objects |
| `DELETE /v1/snapshot` | secret | `204`, or `404` when nothing was stored | A client may treat both as success |
| `GET /v1/health` | none | `200 {"ok":true,"v":"<short sha>"}` | Never touches D1 |
| `OPTIONS /v1/*` | none | `204` | CORS preflight |

Errors are `{"ok":false,"error":"<code>","message":"<safe text>"}` with the codes of spec 7.1. Anything else is
`404` `not_found`. Messages name a field path, never a value. Every response has `Cache-Control: no-store`,
`nosniff`, a `default-src 'none'` CSP, `Referrer-Policy: no-referrer` and `Vary: Origin`. CORS echoes only the
exact `SITE_ORIGIN` (the staging Worker also accepts `STAGING_SITE_ORIGIN`, if set).

`GET`, `DELETE` and health keep working while submissions are paused.

## `POST /v1/snapshot` pipeline

In this order (spec 7.2; `src/submit.ts`, tested in `test/pipeline.test.ts`):

1. `KR_SUBMISSIONS_PAUSED` is `true`: `503 paused`, nothing else happens.
2. `Content-Type` is exactly `application/json`, else `415`.
3. `Content-Length` present and at most 32768, then a streamed read with the same hard cap, else `413`.
4. `Authorization: KeepRate kr1_...` format, else `401`.
5. `X-KeepRate-Client` version at least `KR_MIN_CLIENT`, else `426`.
6. Proof of work for this hour or the previous one, bound to the install and the body, else `403`.
7. Rate limit, key `HMAC(KR_RL_KEY, IPv4 address or IPv6 /64)`, else `429`.
8. JSON parse and strict schema (`client` equals the header), else `400`.
9. Every skill ID in the signed catalog bloom filter, else `400`. No filter available: accept with
   `ids_verified = 0`.
10. `install_hash`, `net_bucket`, `skills_sig`, `updated_minute`.
11. D1: an existing install is updated at most every 10 minutes (`429`), writing 1 row, or 2 when its row
    grows. A new one writes 3 rows in one transaction: the snapshot, the budget and the contributor number. A new
    install or a growing row over the storage budget gets `503 unavailable` and writes nothing. A request that
    loses a race with an identical one gets `429` and takes no number.

## Configuration

| Name | Kind | Value |
|---|---|---|
| `KR_PEPPER`, `KR_NET_MASTER`, `KR_RL_KEY` | secret | base64 of at least 32 random bytes; different per environment |
| `KR_ENV` | var | `staging` or `production`; picks the public key ring |
| `KR_POW_BITS` | var | `20` (ADR-018) |
| `KR_MIN_CLIENT` | var | `1.0.0` |
| `KR_SUBMISSIONS_PAUSED` | var | `false`; set `true` and deploy (or edit in the dashboard) to pause |
| `KR_NEW_INSTALL_BYTES_PER_HOUR` | var | `4000000`; bytes that new installs and growing rows may add per UTC hour, across everyone. `0` accepts none |
| `KR_NEW_INSTALL_BYTES_PER_DAY` | var | `60000000`; the same over a rolling 24 hours |
| `KR_NEW_INSTALL_MIN_CHARGE_BYTES` | var | `4096`; what a new install is charged at least |
| `SITE_ORIGIN` | var | must equal `config/origins.json` (a test checks) |
| `KR_VERSION` | var | empty; `/v1/health` then reports the commit SHA recorded by the build |
| `KR_PUBLIC_KEYS_JSON` | var, optional | overrides the embedded public keys (tests, local development) |
| `DB` | D1 | `keeprate-staging` / `keeprate-prod` |
| `RL`, `RL_READ` | rate limit | 10 per 60 s (submit), 20 per 60 s (read and delete) |

`wrangler.toml` holds no secrets, and sets `invocation_logs = false` for every environment (SR-20, SR-33;
`pnpm check:sr`).

### Public keys

`scripts/build-info.mjs` (wrangler's `[build]` command) embeds `jobs/keys/public-keys.json` into the bundle,
together with the commit SHA. Redeploy after rotating keys. A Worker built without that file stores every
submission with `ids_verified = 0` (aggregation still filters against the exact catalog).
Do not put `KR_PUBLIC_KEYS_JSON` in `wrangler.toml`: the SR-20 check rejects a variable named `*KEY*`.

## First deployment (owner, per environment)

Run from the repository root; replace `staging` with `production` and `keeprate-staging` with `keeprate-prod`
for production.

1. `pnpm --filter @keeprate/api exec wrangler d1 create keeprate-staging`, then replace
   `REPLACE_AFTER_H04` in `wrangler.toml` with the printed database ID.
2. `pnpm --filter @keeprate/api run migrate:staging`
3. `pnpm --filter @keeprate/api run deploy:staging`
4. Set the three secrets, pasting each value at wrangler's prompt (never into chat or a file in the repo):

   ```
   pnpm --filter @keeprate/api exec wrangler secret put KR_PEPPER --env staging
   pnpm --filter @keeprate/api exec wrangler secret put KR_NET_MASTER --env staging
   pnpm --filter @keeprate/api exec wrangler secret put KR_RL_KEY --env staging
   ```

   A value can be made with `openssl rand -base64 32`. Keep a copy of `KR_PEPPER` in a password manager:
   **never rotate it**, or every existing identity is orphaned. Until the secrets are set the API answers 500.

Later deployments: **migrations first, then the Worker** (`deploy-api.yml` does this). Migrations are
forward-only. Always pass `--env`; the top level of `wrangler.toml` has no bindings.

## Local development

```
pnpm --filter @keeprate/api exec wrangler d1 migrations apply keeprate-staging --local --env staging
pnpm --filter @keeprate/api run dev
```

Create `apps/api/.dev.vars` (gitignored) with the three secrets. It can also override variables, for example
`KR_POW_BITS="8"` or `SITE_ORIGIN="http://localhost:4321"`.

## Tests

`pnpm --filter @keeprate/api test` (or `test:coverage`, thresholds: lines 90, branches 85) runs inside workerd
with a local D1 through `@cloudflare/vitest-plugin`, with random secrets per run. After every test file, all
stored rows and all console output are scanned for addresses, secrets, public install IDs and payload content.

## Logging

One `console.error` line per unexpected failure: random request ID, route name, error class and a scrubbed
message of at most 120 characters. Also one when the signed catalog data fails verification (`BloomRejected`).
Nothing else. `wrangler tail` shows request headers live, so never paste its output anywhere.

## Storage and abuse (ADR-023)

**The `skills` column** is a JSON array with one array per skill, `[id, u, c, e, m]`: the payload's fields in
that order, with `m` stored as a number (`0` = `fp`, `1` = `lock`, `2` = `plugin`; `src/skills-column.ts`).
`GET /v1/snapshot` turns it back into objects. The jobs' aggregation SQL reads `$[0]` to `$[3]`, so both change
together.

**Storage budget.** Bytes, capped per UTC hour and over a rolling 24 hours, across everyone:

- a new install is charged the size of its row (`skills` plus 256 bytes) rounded up to whole 4096-byte pages,
  and at least `KR_NEW_INSTALL_MIN_CHARGE_BYTES`;
- an update is charged only what its row grows by, rounded up to whole 4096-byte pages;
- updates that do not grow the row, and all deletes, are never held back.

The count lives in one row per hour of the day in `counters`, `stored_bytes:00` to `stored_bytes:23`, holding
`epochHour * 1000000000 + bytes`; an old row starts again from zero, so nothing needs cleaning up.

**How fast it can still be filled.** At 60 MB a day, 500 MB takes 8.3 days if disk use matched the charge.
Measured with `node:sqlite` (4 KB pages, not on D1), the worst case is a row with 0.9 to 3.8 KB of skills,
which takes 4.7 KB for a 4096-byte charge: 14,600 rows and 69 MB a day, so **full in about 7 days**, and past
the monitor's 350 MB alarm after about 5. Maximum-size rows take about 8 days. Whoever spends the budget also
keeps new installs and growing updates out until hours leave the window, up to a day. The response is that
alarm (it needs `CF_TOKEN_ANALYTICS`), moderation and the cleanup below.

**Emergency cleanup** after a flood. Set `KR_NEW_INSTALL_BYTES_PER_HOUR` to `0` (or pause submissions) first, then
run these with `pnpm --filter @keeprate/api exec wrangler d1 execute keeprate-prod --remote --env production
--command "..."`:

```sql
-- When the rows came, how large they are and from how few networks.
SELECT first_day, COUNT(*) AS installs, COUNT(DISTINCT net_bucket) AS nets, SUM(length(skills)) AS bytes
FROM snapshots GROUP BY first_day ORDER BY first_day DESC LIMIT 14;
SELECT first_day, net_bucket, COUNT(*) AS installs
FROM snapshots GROUP BY first_day, net_bucket ORDER BY installs DESC LIMIT 20;
-- Delete what matches the flood. Narrow it as far as you can: real users match broad conditions too.
DELETE FROM snapshots WHERE first_day = '2027-01-01' AND net_bucket = 12345;
```

A wrong delete can be undone for 7 days with D1 Time Travel (`wrangler d1 time-travel`).

## Rate limiting

The binding (`[[ratelimits]]`) counts per Cloudflare location and is approximate. It is one layer next to the
proof of work and the per-install throttle, not a strict quota. The key is an HMAC of the IPv4 address, or of
the IPv6 /64 prefix (IPv4-mapped addresses count as IPv4). Someone holding a shorter prefix, such as a /48,
still gets one counter per /64. `net_bucket` is separate and stays at /24 and /48 (spec 7.4).

**VERIFY** that the binding is available on the Workers Free plan (its documentation page does not say).
If it is not, the fallback is a SQLite-backed Durable Object (free plan): one object per limiter key
(`idFromName(key)`), a fixed-window counter in its SQLite storage and an alarm that deletes it after the
window. It implements the same `RateLimiter` interface (`limit({ key })`, `src/env.ts`), so only the wiring
and a `new_sqlite_classes` migration change. It costs Durable Object requests and row writes. Not built.

## CPU

The free plan allows 10 ms per request; the target is p99 under 5 ms. Nothing large is parsed, and the bloom
filter is loaded once per isolate and cached for an hour.

Micro-benchmark (local workerd, developer laptop, warm, largest payload: 400 skills, 28 KB):

| Step | Time |
|---|---|
| 400 bloom lookups, pure-JS SHA-256 (used) | 2.7 ms |
| 400 bloom lookups, WebCrypto | 6.4 ms |
| 400 bloom lookups, `node:crypto` | 7.0 ms |
| `JSON.parse` + `validatePayload` | 1.1 ms |

A typical payload (a few dozen skills) costs a small fraction of this. Confirm CPU p99 on staging.

## To verify on staging

- The rate limiting binding works on the free plan (above).
- A submission is stored with `ids_verified = 1`, which shows the Worker can fetch and verify the site data:
  `wrangler d1 execute keeprate-staging --remote --env staging --command "SELECT ids_verified, COUNT(*) FROM snapshots GROUP BY 1"`
- In Workers Logs, a `console.error` event carries no request headers or client address. If it does, set
  `[observability] enabled = false` (spec 7.6).
- CPU time p99 under 5 ms.
- A growing update is charged: `changes()` inside a D1 batch is tested on local D1 only. Share, share again 10
  minutes later with more skills, and check that the hour's `stored_bytes` row went up.
