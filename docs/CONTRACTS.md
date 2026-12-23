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
| `weekly-export` | D1 env | `data/aggregates/<ISO-week>.csv`, `data/moderation-log.md` |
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
- npm package: **`keeprate-cli`** (`keeprate` on npm belongs to an unrelated publisher). Binary name stays `keeprate`. User-facing command: `npx keeprate-cli`. Skill pins: `npx -y keeprate-cli@X.Y.Z --json`.
- Site: **`https://keeprate-app.pages.dev`** (`keeprate.pages.dev` is an unrelated site). Always read from `config/origins.json`; never hardcode.
- Pages project name: `keeprate-app`.

## Runtime
Run tools through pnpm (`pnpm exec`, `pnpm run`, `pnpm --filter … exec`): the root `devEngines.runtime` pins a project-local **Node 26** (wrangler needs ≥ 22.19; system Node is 22.16). Bare `node` is the system 22.16.
