# Architecture

Overview of the parts and how data moves. `docs/SPEC.md` is the source of truth; section numbers below refer to
it. Internal interfaces are fixed in `docs/CONTRACTS.md`.

## Overview (spec 3.1)

```mermaid
flowchart LR
  subgraph user["User machine"]
    CLI["npx keeprate-cli<br/>zero dependencies, read only"]
  end
  subgraph cf["Cloudflare free plan"]
    PAGES["Pages: static site, badges, signed data/v1"]
    API["API Worker /v1/*"]
    D1[("D1")]
  end
  subgraph gh["GitHub Actions"]
    PUB["publish every 2 h"]
    CAT["catalog daily"]
    OPS["retention, monitor, deploy-api"]
    REL["release-cli"]
  end
  CLI -.->|receipt link, data in fragment| PAGES
  CLI -->|share: fetch signed catalog| PAGES
  CLI -->|share: PoW + snapshot| API
  API --> D1
  CAT -->|catalog artifact| PUB
  PUB -->|aggregate| D1
  PUB -->|build, sign, deploy| PAGES
  OPS --> D1
  REL --> NPM[("npm")]
```

Two properties shape everything:

- **Static first.** Page views never invoke a Worker, so a viral spike cannot exhaust the dynamic quota.
- **The only dynamic surface is the API**, used by `share`, `whoami --remote` and `forget`.

## Components

| Path | Role | Spec |
|---|---|---|
| `packages/protocol` | Pure TypeScript shared by everything: constants, IDs, fingerprint, frontmatter, payload schema, receipt fragment, PoW, bloom filter, manifest verification, Wilson interval, archetypes | 4 |
| `packages/core` | Analysis engine over an injected `FileSystem`; no Node APIs | 5 |
| `packages/cli` | npm package `keeprate-cli`, binary `keeprate`: Node adapter, commands, output, bundled to one file | 6 |
| `packages/testkit` | Synthetic Claude homes, scenarios and privacy canaries | 13 |
| `apps/api` | Cloudflare Worker and D1 migrations | 7 |
| `apps/web` | Astro static site | 9 |
| `jobs` | Catalog crawler, aggregation, site data, OG images, signing, checks, monitor, admin, keys | 8 |
| `catalog` | Human-curated crawl sources and blocklist | 8.1 |
| `plugin`, `skills`, `.claude-plugin` | Claude Code plugin, marketplace and standalone skill | 10 |
| `config/origins.json` | The only place site and API origins are set (ADR-014) | 3.4 |
| `scripts` | Repository security checks, release helpers, post-deploy smoke test | 11, 14 |
| `.github` | Workflows and shared composite actions | 14 |

## Data flows

**Local report (no network).** The CLI discovers skill folders, reads `skillUsage` and `skillOverrides` with a
key-only JSON scanner, streams recent transcripts for skill invocations, computes eligibility, keep rate, token
estimate and archetype, and prints the result with a receipt link (spec 5, 6.2).

**Receipt.** The link's fragment holds compressed counts and 16-hex fingerprints. The `/r/` page decodes it in
the browser and fetches only the `names/<2-hex>.json` shards it needs. Unmatched items show as "PRIVATE SKILL"
(spec 4.9).

**Share.** Fetch and verify the signed manifest, config and catalog; match locally; print the payload and its
hash; get consent; solve the proof of work; `POST /v1/snapshot`. The Worker validates cheapest-first and upserts
one row per install (spec 6.3, 7.2).

**Catalog.** Daily: crawl public repositories from `catalog/sources.yaml` and discovery, parse frontmatter,
fingerprint, canonicalise, apply sanity gates, and upload `catalog.json` and the bloom filter as an artifact
(spec 8.1).

**Publish.** Every 2 hours, and on code changes with approval: take the newest catalog, aggregate D1, generate
data files, badges and OG images, build the site, sign the manifest, check file budgets, Direct Upload, then
verify what is live (spec 8.2, 8.3).

**Release.** A `cli-v*` tag on `main` builds, tests, packs and publishes over OIDC with provenance after a
reviewer approves (spec 14.3).

## Environments (spec 3.4)

| Env | Site | API | Database | Signing key |
|---|---|---|---|---|
| local | `astro dev`, `wrangler pages dev` | `wrangler dev` | local SQLite | test keys |
| staging | `staging.keeprate-app.pages.dev` | `keeprate-api-staging.<CF_SUBDOMAIN>.workers.dev` | `keeprate-staging` | staging |
| production | `keeprate-app.pages.dev` | `keeprate-api.<CF_SUBDOMAIN>.workers.dev` | `keeprate-prod` | production |

## GitHub environments

| Environment | Used by | Reviewer |
|---|---|---|
| `staging` | staging deploys and tests | no |
| `production` | API production deploy, code-change publish | yes |
| `data-publish` | data refresh, catalog, retention, weekly export | no |
| `monitor` | monitor | no |
| `npm-release` | npm publish | yes |

## Free-tier budget (spec 3.3)

| Resource | Limit | Guard |
|---|---|---|
| Pages requests and bandwidth | unlimited | none needed |
| Pages deployments | 500 a month | deploy-budget guard in `publish` |
| Pages files | 20,000, 25 MiB each | `check-dist` fails at 19,000 |
| Worker requests | 100,000 a day | monitor, pause switch |
| D1 writes and reads | 100,000 and 5,000,000 a day | at most 3 rows written per submission; monitor |
| GitHub Actions, npm | free for public projects | none |

## Related documents

[Decisions](DECISIONS.md) · [Threat model](THREAT_MODEL.md) · [Privacy](PRIVACY.md) ·
[Methodology](METHODOLOGY.md) · [Runbook](RUNBOOK.md) · [Recon](RECON.md) · [Human tasks](HUMAN_TASKS.md)
