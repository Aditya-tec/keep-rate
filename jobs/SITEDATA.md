# Generated site data (written by `jobs`, read by `apps/web`)

Types are in `packages/protocol/src/sitedata.ts` and `data.ts`. All paths are gitignored. All JSON is compact.

Produce locally (no network): `pnpm --filter @keeprate/jobs run sitedata --fixture`, then `... run og`, `... run headers`.
`--fixture` output is deterministic and SYNTHETIC; every `generatedAt` is `2026-12-24T12:00:00.000Z`. It always uses the
fictional `fx-*` catalog, even when a real crawl is in `jobs/out/catalog/` (which it leaves in place).

## `apps/web/public/data/v1/` (served under `/data/v1/`)

| File | Type | Notes |
|---|---|---|
| `catalog.json` | `Catalog` | served copy, names re-sanitised |
| `catalog-ids.bloom` | binary | |
| `config.json` | `RemoteConfig` | `KR_CONFIG_JSON` env overrides single fields |
| `distribution.json` | `SiteDistribution` | check `ready` first |
| `stats.json` | `SiteStats` | |
| `skills/<2hex>.json` | `SkillsShard` (keyed by catalog id) | path: `skillsShardPath(id)`. Every catalog skill is listed, whatever its status |
| `names/<2hex>.json` | `NamesShard` (fp8 to name) | path: `namesShardPath(fp8)`. Two entries with one fp8: both left out |
| `badges-index.json` | `BadgesIndex` | sorted by name; one entry per badge file |

Catalog entries are one per skill and repository, so several can share a fingerprint; the canonical one comes
first and names the `names/` entry.

**Only non-empty shards are written. Treat a 404 on `skills/*` or `names/*` as an empty shard**
(receipt page: "PRIVATE SKILL"; `/s/?id=`: unknown skill).

`manifest.json(.sig)` are not here: `sign` writes them into `apps/web/dist/data/v1/` after the Astro build.

## `apps/web/public/`

- `badge/<slug>.svg` (slug has two `/`, so nested folders). Flat badge, label `keep rate`, value `62%` | `unlocking 14/25` |
  `collecting data` | `under review`. Has `<title>` and `aria-label`.
- `shields/<slug>.json`: `ShieldsEndpoint`, published skills only.
- `og/landing.png`, `og/leaderboard.png`, `og/c/<archetype>/<band>.png` (every `reachablePairs()` entry),
  `og/s/<slug>.png` (only the first 300 entries of `skill-pages.json`; other skill pages must fall back to
  `og/leaderboard.png`). All 1200x630. Written by `og`, not `sitedata`.
- `_headers`: written by `headers`.

## `jobs/out/` (not part of the site)

| File | Written by | Notes |
|---|---|---|
| `review-candidates.json` | `aggregate` | `{ generatedAt, skills: [...], clusters: [...] }`: what the owner should look at. No install hashes. Changes nothing by itself |
| `ops-warnings.json` | `sitedata` | `{ generatedAt, warnings: string[] }`, rewritten every run (badges deferred or left out); the publish workflow can open an `ops` issue when it is not empty |

## `apps/web/src/generated/` (build inputs)

| File | Type |
|---|---|
| `leaderboard.json` | `LeaderboardData`. `mostKept`: ranked skills by `keepRank`, then "published, not yet ranked" ones **without `keepRank`** (by `wilsonLower`); the web must not number those. `mostStarred`, `gap`: ranked skills only. `unlocking` has `n` and `nets`, no keep fields, closest to unlocking first |
| `skill-pages.json` | `SkillPageData[]`, at most 2,000: published (by `keepRank`) first, then the most-starred others. `trend`: published skills with 3 or more published weeks in `aggregates_weekly` (12 at most, this week last) |
| `scatter.json` | `ScatterData`: stars vs kept, ranked skills only (the 200 with the largest `n`), with the SVG geometry of the full chart and the teaser (`jobs/src/sitedata/scatter.ts`) |
| `site.json` | `{ env: "production" \| "staging", site: string, api: string, generatedAt: string }` |

## Rules the web build can rely on

- Keep fields (`keep`, `wilsonLower`, `wilsonUpper`, `heavy`, `netsOk`) exist only when `status === "published"`.
  `keep`, `wilson*` and `heavy` are fractions 0..1.
- `keepRank`, `starsRank` and `gap` come together, only for published skills with `n` >= 50 on 20+ networks (ADR-022).
- `status === "under_review"` comes only from a moderator. A published or unlocking skill may have no badge file
  (badges need 3+ networks, are capped per run and give way to the file budget): check `badges-index.json`.
- `n` exists only for `published` and `unlocking`. `nets` exists only for `unlocking`, capped at 10.
- `gap = starsRank - keepRank` (positive: ranks higher by keep than by stars). Label it "Stars vs kept".
- `name` is `sanitizeName`d and `description` is control-free and at most 300 chars, but **both are still untrusted
  text**: they can contain `<`, `>`, `&` and quotes. Render as text only.
- `repo` and `path` come from catalog IDs and are URL-safe.

## Stable fixture examples for tests

| Case | Slug |
|---|---|
| published, name `<script>alert(1)</script>` | `fx-amber/skills/xss-script-3e09d0` |
| published, name `<img src=x onerror=alert(1)>` | `fx-birch/agent-kit/xss-img-78a96c` |
| under review | `fx-meadow/toolbox/quick-linter-eb9b10` |
| badge of a skill no longer in the catalog | `fx-retired/old-skills/gone-skill-0abc12` |

`distribution.json` is `ready: true` in the fixture.

## Weekly report (`pnpm weekly-report`, spec 8.6)

Reads only the signed data that is live on the site (`KR_ENV`), and writes `reports/<ISO-week>.md` with
`reports/<ISO-week>/top-kept.png` and `stars-vs-kept.png`. `--fixture` builds the same from the synthetic
data and marks everything SYNTHETIC. `weekly-report.yml` commits the result to the `data` branch.
