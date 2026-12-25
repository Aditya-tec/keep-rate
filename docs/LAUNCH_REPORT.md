# KeepRate launch report

Written 2026-12-25 for the owner (Aditya). Covers everything built from `docs/SPEC.md` up to commit `900544f` (P0 + P1) and the final local verification runs. Live deployment has not happened yet: it needs the HUMAN steps at the end.

## 1. What was built (P0 scope + launch-week P1)

| Component | Where | State |
|---|---|---|
| Shared contracts (IDs, fingerprint, frontmatter parser, JSON key scanner, sanitiser, payload schema, receipt codec, PoW, bloom, signed manifest, Wilson, archetypes) | `packages/protocol` | done |
| Synthetic test homes (38+ scenarios, privacy canaries, demo home, 200 MB benchmark generator) | `packages/testkit` | done |
| Analysis engine (discovery incl. real v2.1.355 layout, usage from `skillUsage` + transcripts, eligibility, matching, payload, receipt, doctor) | `packages/core` | done |
| CLI `keeprate-cli` (binary `keeprate`): report, share (consent + payload hash binding + multi-threaded PoW + signed data), whoami, forget, doctor, privacy, `--json`, `--html`, `--open` | `packages/cli` | done, not published |
| API Worker: POST/GET/DELETE snapshot, health; ordered pipeline, rate limits (IPv6 /64), signed bloom check, byte-based storage budget, D1 schema | `apps/api` | done, not deployed |
| Jobs: catalog crawler, artifact verification, aggregation with anti-manipulation controls, site data, badges, shields, OG images, headers, signing, dist checks, budget guard, retention, monitor, admin | `jobs` | done |
| Static site: landing, receipt `/r/`, 24 share pages `/c/…`, leaderboard (kept/stars/gap), skill pages, badge builder, methodology/privacy/security/FAQ/data, security.txt, sitemap | `apps/web` | done, not deployed |
| Claude Code plugin + marketplace (`/keeprate:check`) and standalone skill | `plugin/`, `skills/`, `.claude-plugin/` | done; `claude plugin validate .` passes |
| CI/CD: ci, codeql, scorecard, deploy-api, publish, catalog, retention, monitor, release-cli (OIDC) | `.github/` | done; deploys gated by `DEPLOYS_ENABLED` |
| P1: `/try/` browser mode (local Web Worker analysis, offline-locked worker, consent + share), unlocking meters, compare with a friend, stars-vs-kept scatter, trend sparklines, weekly report | `apps/web`, `jobs` | done; `/try/` separately reviewed |
| P1: Lighthouse CI, Stryker mutation tests, ZAP baseline, encrypted D1 backups, Deno paranoid-mode CI | `.github/`, root configs | done; ZAP/backups gated until staging + age key |
| Docs: decisions (ADR-001…027), threat model, security audit, privacy, methodology, runbook, human tasks, launch plan | `docs/` | done |
| Launch kit: post drafts, 1080×1350 receipt images, demo GIF tape | `launch/`, `docs/LAUNCH.md` | done (GIF not recorded: VHS not installed) |

P1 items not built: Turnstile (needs a Cloudflare account, H-09; hook documented) and the recorded demo GIF (VHS not installed; tape ready). P2 items are post-launch.

## 2. Tests and coverage (local, 2026-12-25)

| Package | Tests | Lines | Branches | Threshold (lines/branches) |
|---|---|---|---|---|
| protocol | 493 | 100% | 100% | 100 / 95 |
| testkit | 66 (+1 slow) | 96.3% | 91.7% | n/a |
| core | 142 (+1 bench) | 100% | 98.4% | 95 / 90 |
| cli | 235 (+1 integration) | 97.4% | 92.8% | 90 / 85 |
| api (workerd + D1) | 171 | 100% | 98.7% | 90 / 85 |
| jobs | 271 (+1 corpus) | ~98.8% | ~90.1% | 85 / 80 |
| web | 108 unit + 73 e2e (Chromium); Firefox/WebKit on CI | e2e-driven | | |

Final local run (2026-12-25, before `900544f`): 1,486 unit/integration tests + 73 Chromium e2e, all passing; GitHub CI on `b463b8c` passed 32 of 33 jobs incl. macOS, CodeQL, Deno and Lighthouse (the one WebKit layout failure is fixed in `900544f`). Mutation scores (Stryker): protocol 90.7%, core 86.1% (target ≥ 70%). Other checks: lint (0 errors), typecheck (all packages), `sr-checks` (self-test + repo), gitleaks (full history), OSV (clean), check-dist, page budgets. Linux (WSL Ubuntu) CLI matrix on Node 20.11/20/22/24/26 passed. Frontmatter parser vs the `yaml` package on 300 real public SKILL.md files: 0 differences. CLI share → whoami → forget against a local Worker: passed.

## 3. Budgets

| Budget | Limit | Actual |
|---|---|---|
| CLI unpacked size | ≤ 250 KB | 168 KB (4 files, zero dependencies) |
| Core 200 MB transcript benchmark | < 4 s | 1.3–1.8 s, +16 MB RSS |
| PoW at 20 bits | 2–5 s target | 0.57 s (Node 26, 4 threads); 0.64 s (Node 22) |
| JS per page | `/` ≤ 10 KB, `/r/` ≤ 60 KB, `/c/` ≤ 15 KB, `/try/` ≤ 150 KB | 0.3 KB, ~19 KB, 13.6 KB, 86.8 KB; leaderboard 0 |
| Site files | < 19,000 | ~1,200 with fixture data |
| Accessibility | axe zero violations | zero (light + dark) |
| Lighthouse (mobile, local median of 3) | perf ≥ 95, a11y = 100, BP/SEO ≥ 95 | perf 100 / 99 / 100 (`/`, `/r/`, `/leaderboard/`); a11y, BP, SEO 100 |

## 4. Security

- Adversarial review in a fresh context (spec 11.6): 1 Critical, 4 High, 5 Medium, 7 Low, 7 Info. All Critical/High/Medium and all Low findings are fixed with regression tests; PoCs re-run and defeated. Details: ADR-022, ADR-023, ADR-024; findings were kept outside the repo.
- Scoped adversarial review of `/try/` (M9): 0 Critical, 0 High, 0 Medium, 5 Low, 10 Info; all Lows fixed with regression tests (ADR-026).
- Held up under review: zero-network default, no descriptions/paths in output, extraction limited to `skillUsage`/`skillOverrides`/`enabledPlugins`, no IPs or secrets stored, no XSS, strict CSP, `share` never pre-approved and bound to the payload hash, signed data checks.
- SR-01…SR-37: 35 pass locally. SR-25 (npm trusted publishing) needs the npm account; SR-30 needs CodeQL to re-analyse after the next push. SR-14/15/17/33 also have live-edge parts that run against staging.

## 5. Deviations from the spec (all recorded)

ADR-013 recon deviations (synced skills one level deeper, no `installed_plugins.json` on v2.1.355) · ADR-015/016 names `keeprate-cli` and `keeprate-app.pages.dev` (originals taken; confirmed by owner) · ADR-018 PoW 20 bits + worker threads · ADR-019 read `enabledPlugins` · ADR-020 repo `Aditya-tec/keep-rate` · ADR-021 `DEPLOYS_ENABLED` gate · ADR-022 per-network cap, ranking at n ≥ 50 / nets ≥ 20, review-only cluster detection, sticky catalog IDs, badge rules · ADR-023 compact storage, byte budget, race-safe counter, rollback protection · ADR-024 artifact provenance, hardened skill commands · ADR-025 weekly report reads signed public data · ADR-026 `/try/` design and header rules · ADR-027 P1 quality automation. `docs/SPEC.md` Appendix A's leaderboard note was updated to the ADR-022 thresholds.

## 6. Open risks (honest)

1. **Name squatting until registered.** `keeprate-cli` (npm) and `keeprate-app` (Pages) were free on 2026-12-25 but are advertised in a public repo. Register both first (H-08, H-04).
2. **Quota DoS.** Any request counts toward 100k Worker requests/day; a determined flood stops submissions until 00:00 UTC (site, badges and local CLI keep working). Storage: worst-case fill of the free 500 MB D1 is about 7 days; the monitor alarms at 70%.
3. **Determined Sybil attacker.** Controls raise the cost (PoW, per-network cap, 50/20 ranking bar, probation, burst hold-back) but do not stop a patient attacker with many networks. Stated in `/methodology/`.
4. **Internal formats.** Claude Code's on-disk formats change between versions; `doctor --redacted` is the reporting path (RUNBOOK IR-8).
5. **Typing `npx keeprate-cli` inside a hostile folder** is exposed to that folder's npm config (normal npx behaviour). The plugin/skill path is hardened (ADR-024).
6. **Not yet verified live:** Cloudflare rate-limit binding on the free plan, remote D1 behaviour of aggregation SQL and `changes()`, Workers Logs content, Pages deploy counting, real fork-PR behaviour, macOS runtime, Windows 11 `rundll32` launch, Lighthouse scores. All listed in `docs/HUMAN_TASKS.md` → "Still to VERIFY".

## 7. Remaining HUMAN steps (critical path to launch)

In order (details in `docs/HUMAN_TASKS.md`):

1. **Reserve names now:** npm placeholder publish of `keeprate-cli@0.0.1` (prepared README-only package) and Cloudflare account + `wrangler pages project create keeprate-app`.
2. H-01 repo settings: 2FA, private vulnerability reporting, secret scanning + push protection, Dependabot, "require approval for all external contributors", `data` branch ruleset.
3. H-02 environments with required reviewer, limited to `main` (`npm-release`: tags).
4. H-03/H-04: Cloudflare account, replace `CF_SUBDOMAIN` in `config/origins.json`, create D1 `keeprate-prod`/`keeprate-staging`, put their IDs in `apps/api/wrangler.toml`.
5. H-05 Cloudflare API tokens into GitHub environment secrets.
6. H-06 signing keys from `C:\Users\kalam\keeprate-secrets\` into GitHub secrets, Worker secrets (`KR_PEPPER`, `KR_NET_MASTER`, `KR_RL_KEY`), then delete that folder.
7. H-07 crawler PAT; H-08 npm 2FA + trusted publisher (repo `Aditya-tec/keep-rate`, workflow `release-cli.yml`, env `npm-release`).
8. Set `DEPLOYS_ENABLED=true`; run staging deploy + e2e; `release:prepare 1.0.0`, tag `cli-v1.0.0`, approve the release; production publish; then `SCHEDULES_ENABLED=true`.
9. Manual security checklist (spec 11.6 step 3) and sign-off in `docs/SECURITY_AUDIT.md`.
10. Seeding: 20–30 friends run `npx keeprate-cli share` by Dec 27 (probation is 24–48 h). Launch posts Dec 30 – Jan 2 per `docs/LAUNCH.md`.
