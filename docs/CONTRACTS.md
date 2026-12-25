# Internal contracts between packages, jobs and workflows

Fixed by the lead agent so parallel workers agree. Change only with a note in this file.

## Origins
- `config/origins.json` → `{ production: {site, api}, staging: {site, api} }`. `CF_SUBDOMAIN` placeholder is replaced after H-03.
- Protocol exposes nothing about origins; CLI build, jobs and web build read `config/origins.json` (env `KR_ENV=production|staging`, default `production`).

## Public keys
- `jobs/keys/public-keys.json` (committed, public only):
  ```json
  { "production": { "current": {"keyId":"kr-prod-2026a","publicKey":"<base64 raw 32-byte Ed25519>"},
                    "next":    {"keyId":"kr-prod-2027a","publicKey":"..."},
                    "revoked": [] },
    "staging":    { "current": {"keyId":"kr-stg-2026a","publicKey":"..."} } }
  ```
- Private keys: PKCS#8 PEM in env `KR_SIGNING_KEY` at signing time (workflow maps `KR_SIGNING_KEY_CURRENT` / `KR_SIGNING_KEY_STAGING` into it). Never on disk in the repo.

## Workspace packages
| Package | Name | Notes |
|---|---|---|
| packages/protocol | `@keeprate/protocol` | pure TS, no Node/DOM APIs; consumed as TS source via `exports` → `./src/index.ts` |
| packages/core | `@keeprate/core` | pure TS; injected `FileSystem` |
| packages/testkit | `@keeprate/testkit` | Node; synthetic homes; dev-only |
| packages/cli | `keeprate` | bundles protocol+core into `dist/keeprate.mjs` via esbuild |
| apps/api | `@keeprate/api` | Worker; `wrangler.toml` with `[env.staging]` and `[env.production]` |
| apps/web | `@keeprate/web` | Astro static; reads generated data from `apps/web/public/data/v1/` and `apps/web/src/generated/` |
| jobs | `@keeprate/jobs` | Node scripts run with `tsx` |

## jobs scripts (`pnpm --filter @keeprate/jobs run <name>`), used by workflows
| Script | Inputs (env) | Output |
|---|---|---|
| `catalog` | `CATALOG_GITHUB_TOKEN` | `jobs/out/catalog/{catalog.json,catalog-ids.bloom,catalog-details.json,crawl-report.json}` |
| `catalog:fetch-live` | `KR_ENV` | same dir, from the live signed site data (verified) |
| `catalog:verify-artifact` | `KR_ENV` | `jobs/out/artifact-check.json`; exit≠0: the downloaded catalog must not be used (ADR-024) |
| `aggregate` | `CF_ACCOUNT_ID`, `CF_D1_DATABASE_ID`, `CF_TOKEN_D1_JOBS` (or `--fixture` for synthetic data) | `jobs/out/aggregate.json` |
| `sitedata` | `KR_ENV` | `apps/web/public/data/v1/**` (except manifest), `apps/web/public/badge/*.svg`, `apps/web/public/shields/*.json`, `apps/web/src/generated/*.json` |
| `og` | — | `apps/web/public/og/**.png` (skip unchanged by hash) |
| `headers` | `KR_ENV` | `apps/web/public/_headers` |
| `sign` | `KR_ENV`, `KR_SIGNING_KEY` | `apps/web/dist/data/v1/manifest.json` + `.sig`, self-verified |
| `check-dist` | — | exit≠0 on SR-31 / file-count / size budget violations |
| `verify-live` | `KR_ENV`, `EXPECT_GENERATED_AT` | exit≠0 on failure |
| `budget-guard` | `CF_ACCOUNT_ID`, `CF_TOKEN_PAGES` | writes `proceed=true|false` to `$GITHUB_OUTPUT` |
| `retention` | D1 env as `aggregate` | prints deleted count |
| `monitor` | `KR_ENV`, `GITHUB_TOKEN`, `GITHUB_REPOSITORY`, optional `CF_TOKEN_ANALYTICS` | opens/updates/closes `ops` issues |
| `surface` | `GITHUB_TOKEN`, `GITHUB_REPOSITORY` | `jobs/out/operator-review.json` (counts only, the sole uploaded file); opens/updates `ops` issues for canonical changes and publish warnings |
| `weekly-export` | D1 env | `data/aggregates/<ISO-week>.csv`, `data/moderation-log.md` |
| `weekly-report` | `KR_ENV` (or `--fixture`); no token | `reports/<ISO-week>.md`, `reports/<ISO-week>/*.png`, from the live signed data |
| `keys:generate` | — | `~/keeprate-secrets/` (0700) + prints public JSON |
| `admin:moderate`, `admin:pause` | local owner only | see spec 8.6 |

## apps/api scripts
`test`, `migrate:staging`, `migrate:production`, `deploy:staging`, `deploy:production` (wrangler with `--env`).

## CLI
`pnpm --filter keeprate-cli build` → `packages/cli/dist/keeprate.mjs` (shebang, ESM, zero deps). Embeds production origins + public keys at build time.

## Root
`scripts/sr-checks.mjs` — repository-level SR grep checks (SR-20/21/22/23/24/26/32/33), run in CI as `pnpm check:sr`.

## Commits
Worker agents do NOT run `git commit`; the lead commits after each wave.

## Names (ADR-015/016, verified 2026-12-24)
- npm package: **`keeprate-cli`** (`keeprate` on npm belongs to an unrelated publisher). Binary name stays `keeprate`. User-facing command: `npx keeprate-cli`. Skills never use `npx`: they install the pinned `keeprate-cli@X.Y.Z` into `$HOME/.keeprate/npx` and run it with `node` (ADR-024; exact strings in `skillCommands`, `scripts/sr-checks.mjs`).
- Site: **`https://keeprate-app.pages.dev`** (`keeprate.pages.dev` is an unrelated site). Always read from `config/origins.json`; never hardcode.
- Pages project name: `keeprate-app`.

## Runtime
Run tools through pnpm (`pnpm exec`, `pnpm run`, `pnpm --filter … exec`): the root `devEngines.runtime` pins a project-local **Node 26** (wrangler needs ≥ 22.19; system Node is 22.16). Bare `node` is the system 22.16.

## Testing gotchas
- fast-check 5: `fc.assert(...)` returns a Promise. ALWAYS `await fc.assert(...)`, otherwise the property silently passes.
- Run Vitest via pnpm so the project-local Node 26 is used.

## Decisions after wave 1
- ADR-018 PoW: launch with server `KR_POW_BITS=20` and `config.json powBits: 20` (range 16..28 per spec). The CLI solves with the protocol's pure-JS `solvePowChunk` (precomputed midstate) across `worker_threads` (min(4, cpus−1), at least 1), falling back to single-thread; the worker source is `src/pow-worker.ts` bundled into a static string (amendment of 2026-12-25). 20 bits ≈ 0.6 s on 4 threads on the owner's laptop.
- Sanitiser: allow Unicode combining marks (`\p{M}`) so Devanagari etc. render, capped at 2 consecutive marks per base character (anti-"Zalgo").
- Site data shapes: `packages/protocol/src/sitedata.ts` (SiteStats, SiteDistribution, SkillPublicStats, SkillsShard, BadgesIndex, ShieldsEndpoint, LeaderboardData, SkillPageData).
- Manifest `generatedAt` is ISO-8601 UTC.

## Generated web assets (written by jobs, read by apps/web; all gitignored)
- `apps/web/public/data/v1/` — catalog.json, catalog-ids.bloom, config.json, distribution.json, stats.json, skills/<2hex>.json, names/<2hex>.json, badges-index.json (manifest + sig are written into `apps/web/dist/data/v1/` by `sign` after the Astro build).
- `apps/web/public/badge/<slug>.svg`, `apps/web/public/shields/<slug>.json` (slug contains `/` → nested dirs).
- `apps/web/public/og/landing.png`, `og/leaderboard.png`, `og/c/<archetype>/<band>.png`, `og/s/<slug>.png` (1200×630).
- `apps/web/src/generated/leaderboard.json` (LeaderboardData), `skill-pages.json` (SkillPageData[]), `site.json` ({ env, site, api, generatedAt }).
- `apps/web/public/_headers` from `headers`.
- `--fixture` mode (`sitedata --fixture`, `aggregate --fixture`) produces deterministic SYNTHETIC data (fixture catalog of ~300 fictional skills incl. XSS/ANSI hostile names, some published/unlocking/under_review), used by CI and web e2e.

## Decisions after wave 2
- ADR-019: core MAY also extract `enabledPlugins` (strictly validated `Record<string, boolean>`) from the same settings files via `extractTopLevelKey`, only to exclude disabled plugins' skills from "installed". It is never printed, stored or sent. SR-03 still holds (no settings value appears in any output).
- API rate-limit key: IPv4 full address, IPv6 /64 prefix (net_bucket stays /24 and /48 per §7.4).
- Receipt: skills used only per `skillUsage` (no transcripts) have `uses` 0 but flag bit0 set — renderers MUST use the used flag, not uses > 0.
- API GET /v1/snapshot → `{ok:true, snapshot:{...}}`; DELETE → 204, or 404 if nothing stored (CLI forget treats both as success). POST needs exact `Content-Type: application/json` and `Content-Length`.
- GitHub repository: **`Aditya-tec/keep-rate`** (ADR-020). Deploys gated by repo variable `DEPLOYS_ENABLED` (ADR-021).
