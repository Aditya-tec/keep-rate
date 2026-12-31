# Architecture decision records

Format: context, decision, alternatives, consequences. Spec references are to `docs/SPEC.md`.
ADR-001 to ADR-012 are the initial decisions from spec 3.2. Later ADRs record what changed during the build.

## ADR-001: Cloudflare, static first

- **Context:** The service must stay free (no card) and survive a viral day. Vercel Hobby includes 1M CDN requests a month; exceeding it pauses the team, and paused Hobby teams have reported staying paused until they upgrade, which needs a card.
- **Decision:** Cloudflare only. Every page, badge and data file is a static asset on Pages (unmetered requests and bandwidth on the free plan). The one dynamic surface is a Worker backed by D1, with rate limiting through Workers bindings.
- **Alternatives:** Vercel Hobby with Neon or Upstash; Netlify Functions; GitHub Pages plus a separate API host.
- **Consequences:** A traffic spike cannot take the site offline. The API is capped at the account's 100,000 Worker requests a day, so it must degrade gracefully and the CLI must work without it.

## ADR-002: Astro static site, not Next.js

- **Context:** The site is mostly documents and a few small interactive pages, under strict JavaScript and request budgets.
- **Decision:** Astro with no UI framework, vanilla TypeScript islands, plain static output.
- **Alternatives:** Next.js static export (acceptable, but ships a framework runtime for no benefit here); hand-written HTML generators.
- **Consequences:** Zero JavaScript by default and fewer requests per page. A strict CSP without `'unsafe-inline'` is practical.

## ADR-003: Zero-dependency CLI

- **Context:** The CLI reads sensitive local files. Each runtime dependency is supply-chain surface that runs on users' machines.
- **Decision:** The published package has no `dependencies`, only Node built-ins, bundled into one ESM file of at most 250 KB unpacked.
- **Alternatives:** Common CLI, YAML and validation libraries.
- **Consequences:** Small, auditable and fast to start. We maintain our own frontmatter parser, JSON key scanner and schema validation, with property and differential tests. CI enforces it (SR-23, SR-24).

## ADR-004: Match locally against a signed public catalog

- **Context:** Skill names can reveal private work. Ranking needs to know which public skills people keep.
- **Decision:** The CLI downloads a signed catalog of public skills and matches on the user's machine. Only catalog IDs of public skills are ever sent; everything else is counted, never named.
- **Alternatives:** Send names or fingerprints to the server and match there.
- **Consequences:** Private names never leave the machine. The catalog must stay small enough to download, and unmatched public skills are invisible until the crawler knows them.

## ADR-005: Anonymous install secret, no accounts

- **Context:** A user needs to update, read and delete their own snapshot without giving us any identity.
- **Decision:** A random 32-byte secret stored locally. The server stores only a peppered HMAC of it.
- **Alternatives:** GitHub OAuth; email magic links; no updates or deletion at all.
- **Consequences:** No personal account data exists. A lost identity file means that snapshot can no longer be managed and expires after 120 days. Rotating the pepper would orphan every identity, so it is never rotated routinely.

## ADR-006: Rank by the Wilson lower bound

- **Context:** Raw percentages reward tiny samples, and votes can be faked.
- **Decision:** Rank by the lower bound of the 95% Wilson interval, publishing only with at least 25 installs from at least 10 network buckets.
- **Alternatives:** Raw keep rate; Bayesian average; star-weighted scores.
- **Consequences:** Small samples and casual manipulation move rankings much less. New skills take longer to appear; the "unlocking n/25" progress makes that visible.

## ADR-007: Static share pages per archetype and band

- **Context:** Share links need rich social previews without a server rendering each one.
- **Decision:** Prerender one page and one OG image for every reachable (archetype, band) pair. A user's own numbers travel as integers in the query string and are rendered client side.
- **Alternatives:** Dynamic OG images from a Worker; a single generic preview.
- **Consequences:** Unfurls cost no dynamic quota. The preview image shows the archetype and band, not the exact numbers.

## ADR-008: No third-party JavaScript or analytics

- **Context:** The product's claim is privacy.
- **Decision:** No analytics, tag managers, CDNs or web fonts on the site. The only exception allowed later is Turnstile on `/try/` (P1).
- **Alternatives:** Cloudflare Web Analytics or a privacy-friendly hosted analytics script.
- **Consequences:** A strict CSP and easy verification in DevTools. Success is measured from public npm downloads and our own aggregates.

## ADR-009: The CLI never changes user configuration

- **Context:** A tool that edits `~/.claude` can lose work and needs far more trust.
- **Decision:** Read only. The CLI writes its own config and cache files, plus files the user names. It only suggests `/skill-doctor` and the `/plugin` manager.
- **Alternatives:** An interactive prune command.
- **Consequences:** Nothing to undo if KeepRate has a bug. Pruning is a manual step for the user (SR-05).

## ADR-010: Refresh data every 2 hours, with a deploy-budget guard

- **Context:** Pages allows 500 builds a month, and it is not yet known whether Direct Upload deployments count.
- **Decision:** Publish every 2 hours (about 360 a month plus code deploys). Above 400 deployments in a month, refresh only every 6 hours; above 480, stop data refreshes and open an `ops` issue.
- **Alternatives:** Daily refresh; refresh on demand.
- **Consequences:** Data is at most a few hours old. `VERIFY:` after the first week whether direct uploads count; if not, the guard can relax.

## ADR-011: Receipt names from small static shards

- **Context:** The receipt page has to turn fingerprints into names, and the catalog is several megabytes.
- **Decision:** Publish `names/<2-hex>.json` shards and fetch only the ones a receipt needs.
- **Alternatives:** Download the whole catalog; put names in the fragment.
- **Consequences:** Small, fast receipt pages. Names never appear in URLs. Fingerprint-prefix collisions are left unnamed.

## ADR-012: Staging is fully separate

- **Context:** Testing against production would pollute public data and risk production secrets.
- **Decision:** Staging has its own D1 database, Worker, Worker secrets and signing key. The CLI trusts the staging key only when `KEEPRATE_SITE` equals the staging origin.
- **Alternatives:** Test flags inside production.
- **Consequences:** More setup once; safe end-to-end and load tests afterwards.

## ADR-013: Recon deviations

- **Context:** `docs/RECON.md` records what a real Claude Code v2.1.355 install looks like. It differs from spec section 2 in places.
- **Decision:**
  1. claude.ai synced skills can sit one level deeper, `skills/synced/<bucket>/<name>/SKILL.md`, next to a hidden `.bucket-*` marker file. Core accepts both that layout and `skills/synced/<name>/SKILL.md`. SKILL.md files nested deeper inside a skill are ignored.
  2. `plugins/installed_plugins.json` and `plugins/cache/` can be absent. Absence is normal, not an error. Their schema is still unverified, so parsing stays defensive.
  3. Marketplace clones under `plugins/marketplaces/**` are available plugins, not installed ones, and must not be counted as installed skills.
  4. Assistant transcript lines may carry `attributionSkill`. It is ignored in v1, because counting it together with `Skill` tool calls would count the same use twice.
  5. `plugins/synced/` exists and is not parsed in v1; `doctor` reports that it is there.
- **Alternatives:** Follow the spec's paths literally.
- **Consequences:** Synced skills are found, and installed counts are not inflated. Testkit fixtures model both synced layouts and the marketplace clones. Recheck after each Claude Code release.

## ADR-014: Origins live in `config/origins.json`, with a `CF_SUBDOMAIN` placeholder

- **Context:** The API origin depends on a `workers.dev` subdomain that exists only after the Cloudflare account is created (H-03). The CLI, jobs, web build and workflows all need the same origins.
- **Decision:** `config/origins.json` is the only place origins are written for builds (`KR_ENV` selects production or staging). It holds the literal `CF_SUBDOMAIN` until H-03. The Pages project name is derived from the production hostname.
- **Alternatives:** Constants in each package; GitHub variables as the source of truth; taking the API origin from the signed `config.json` (rejected: a forged config could redirect submissions).
- **Consequences:** One edit changes every build. Anything that talks to the API before H-03 fails clearly. A release must not ship while the placeholder is present.

## ADR-015: The npm package is `keeprate-cli` (confirmed by the owner 2026-12-24)

- **Context:** Spec 6 requires checking that the npm name `keeprate` is free. It is not: an unrelated publisher owns it (version 0.1.0, June 2026) and it ships a `keeprate` binary. Pinning `npx -y keeprate@…` in a skill would run someone else's code on users' machines.
- **Decision:** Publish as `keeprate-cli`, the spec's first fallback. The binary stays `keeprate`. Every documented and pinned command is `npx keeprate-cli`.
- **Alternatives:** `skill-keeprate` (second fallback); a scoped name; asking the current owner to transfer `keeprate`.
- **Consequences:** `npx keeprate` must never appear in documentation or copy, because it runs the unrelated package. `packages/cli/package.json` must use the new name; `scripts/sr-checks.mjs` holds it in one constant (`NPM_PACKAGE`) and fails CI otherwise. The name is only reserved once the first version is published (H-08). The other project's similar name may confuse people.

## ADR-016: The site is `keeprate-app.pages.dev` (confirmed by the owner 2026-12-24)

- **Context:** Spec 3.4 requires checking that `keeprate.pages.dev` is available. It already serves an unrelated site. Receipt links carry data in the URL fragment, which that site's scripts could read.
- **Decision:** Use the spec's fallback, `keeprate-app`, for production and `staging.keeprate-app.pages.dev` for staging.
- **Alternatives:** Another name; a custom domain (not free); a js.org vanity name (P2, H-11).
- **Consequences:** Every origin, badge URL and footer uses the new host. Confirm availability when the Pages project is created (H-04); if Cloudflare adds a suffix to the hostname, pick another name before releasing anything.

## ADR-017: CI/CD choices that refine the spec

- **Context:** A few spec details do not work as written with the current tools, or leave a gap.
- **Decision:**
  1. **Node 20 in the CLI matrix** installs the packed tarball and runs `--version`, `--help` and `privacy`. Vitest 5 needs Node 22.12 or newer, so unit tests run on 22, 24 and 26. The matrix starts Vitest with `node` directly: `pnpm run` puts the devEngines Node 26 first on PATH, which would test Node 26 on every matrix row.
  2. **Registry signatures** are checked with `pnpm audit signatures`. `npm audit signatures` cannot audit a pnpm-installed tree.
  3. **`CF_TOKEN_D1_JOBS` is also set in the `production` environment**, because the code-change publish job aggregates there (spec 11.4 lists only `data-publish` and `staging`).
  4. **`release-cli.yml` is split** into build, publish and GitHub-release jobs. Only publish has `id-token: write` and `attestations: write` (the attestation action needs both); only the release job has `contents: write`.
  5. **`pins-published`** only warns while no `1.x` of `keeprate-cli` exists, so CI can pass before the first release.
  6. **Scheduled runs are gated** by the repository variable `SCHEDULES_ENABLED`, so nothing fails and alerts every 30 minutes before the accounts exist. Manual runs ignore it.
  7. **gitleaks** runs as a pinned binary verified by SHA-256.
  8. **The `data` branch ruleset:** if GitHub does not offer the Actions app as a bypass actor for this repository, protect it against deletion and force pushes only.
- **Alternatives:** Drop Node 20 (breaks the `>=20.11` promise); a second test runner for Node 20; a long-lived token for the data branch.
- **Consequences:** Behaviour on Node 20 is only smoke tested. `SCHEDULES_ENABLED` must be set to `true` at launch, or there are no refreshes, retention runs or monitoring.

## ADR-018: Proof of work starts at 20 bits; the CLI solves on worker threads

- **Context:** SHA-256 runs at about 300k hashes per second per thread on the owner's laptop, both pure JS and `node:crypto` with a midstate copy. The spec's 22 bits (about 4.2M hashes on average) would take about 14 s on one thread, against a 2–5 s target.
- **Decision:** Launch with server `KR_POW_BITS=20` and `config.json` `powBits: 20`, within the spec's 16–28 range. The CLI solves with `node:crypto` plus a midstate `.copy()` across `worker_threads` (min(4, cpus − 1), at least 1), falling back to a single thread. Raise bits during an attack (RUNBOOK IR-3/IR-4).
- **Alternatives:** Keep 22 bits and accept 10–20 s waits; WebAssembly SHA-256 (adds build complexity for about 2× at best).
- **Consequences:** About 1M hashes per submission at launch, about 1 s on 4 threads. Sybil cost per fake install is lower than the spec assumed; the n ≥ 25, nets ≥ 10 thresholds, anomaly flags and probation remain the main defence.
- **Amendment (2026-12-25): pure-JS solver.** The CLI no longer hashes with `node:crypto`. Worker threads and the single-thread fallback both use the protocol's `solvePowChunk` (pure-JS SHA-256 with a precomputed midstate). The worker source is `src/pow-worker.ts` bundled by esbuild into a static string at build time, so the CLI is still one readable file and there is one SHA-256 implementation. Difficulty is unchanged (20 bits). Measured on the owner's laptop, 30 solves of 20 bits each:

  | Node | Threads | `node:crypto` midstate (before), mean / p90 | Pure JS (after), mean / p90 |
  |---|---|---|---|
  | 26.15.1 | 4 | 0.89 s / 2.40 s | 0.57 s / 1.38 s |
  | 26.15.1 | 1 | 2.39 s / 5.83 s | 1.07 s / 2.83 s |
  | 22.16.0 | 4 | 1.08 s / 2.53 s | 0.64 s / 1.30 s |
  | 22.16.0 | 1 | 3.19 s / 7.03 s | 2.21 s / 5.58 s |

  Both meet the 2–5 s target at 20 bits, including the single-thread fallback on average. The server is unaffected: it verifies one WebCrypto hash.

## ADR-019: Read `enabledPlugins` from settings files

- **Context:** Claude Code records disabled plugins in `enabledPlugins` in the settings files. Without it, skills of disabled plugins count as installed and unused, which inflates "tokens wasted" and lowers keep rate. The spec allowed only `skillOverrides` from settings files.
- **Decision:** Core also extracts `enabledPlugins` with the same `extractTopLevelKey` scanner, validated strictly as `Record<string, boolean>`. It is used only to drop skills of plugins set to `false`. It is never printed, stored in output, or sent; doctor shows only a count. A map with any non-boolean value is discarded whole (conservative).
- **Alternatives:** Keep counting disabled plugins (inaccurate); read the whole settings file (violates data minimisation; settings can hold secrets in `env`).
- **Consequences:** SR-03 still holds: no settings value appears in any output, payload or fragment (canary-tested). The privacy promise (§12.1) is unchanged, because nothing new leaves the machine. PRIVACY.md and CLAUDE.md list both keys.

## ADR-020: The GitHub repository is `Aditya-tec/keep-rate`

- **Context:** The owner created the repository as `Aditya-tec/keep-rate` (hyphenated). The spec assumed `Aditya-tec/keeprate`.
- **Decision:** Every repository reference (README, plugin marketplace command `/plugin marketplace add Aditya-tec/keep-rate`, `npx skills add Aditya-tec/keep-rate`, security.txt contact, CLI `repository` field, npm trusted-publisher repo, CODEOWNERS links) uses `Aditya-tec/keep-rate`. The marketplace and plugin *names* stay `keeprate` (`/plugin install keeprate@keeprate`). `docs/SPEC.md` is left as the original spec.
- **Consequences:** The npm trusted-publisher configuration (H-08) must name repository `Aditya-tec/keep-rate`, or OIDC publishing fails.

## ADR-021: Deploys are gated by the repository variable `DEPLOYS_ENABLED`

- **Context:** The code is pushed before the Cloudflare account, environments and secrets exist. Push-triggered deploy jobs would fail on every push and make GitHub auto-create unprotected `staging`/`production` environments.
- **Decision:** Push-triggered jobs in `deploy-api.yml` and `publish.yml` run only when `vars.DEPLOYS_ENABLED == 'true'`. Scheduled jobs stay gated by `SCHEDULES_ENABLED` (ADR-017). Manual dispatch is unaffected.
- **Consequences:** Create the environments with protection rules (H-02) BEFORE setting `DEPLOYS_ENABLED=true`.

## ADR-022: Anti-manipulation revisions after adversarial review

- **Context:** The adversarial review (spec 11.6 step 2) showed that the controls of spec 8.1 and 8.3 could be turned against honest users and authors: the identical-setup rule excluded ordinary users of a popular plugin (H1); one IP could put any or all published numbers "under review" (H2); an older repository with a copied name and description took over a skill's plugin and lock keys (H3); about 200 submissions broke publishing through badge files (H4); 30 installs on 10 networks bought rank 1 (M5); one repository could push the catalog over 10 MB (M3); a plugin could take another's keys through its `plugin.json` name (L1); and network exclusions did not follow the quarterly re-keying (L7).
- **Decision** (replaces spec 8.3 step 3 and canonicalisation in 8.1 step 6, and the badge rule of 8.2):
  1. **Unreviewed input can hold installs back, never remove a number or change a status.** `under_review` comes only from a moderator's `flag`.
  2. One network bucket counts for at most `k = max(2, ceil(Σ min(count per bucket, 2) / 20))` installs of a skill, over the eligible installs after any burst hold-back; its keepers count in proportion (rounded). The sum is not the raw total, so a flood from one network cannot raise its own cap.
  3. Burst (at least 20 installs, and over 60% of a skill's, first seen in the last 7 days): those are left out. If the skill was published within the last 45 days (`aggregates_weekly`) and the held-back sample is smaller than what was published, the last published `n` and `kept` stay.
  4. Ranks, "Most starred" and "Stars vs kept" need `n ≥ 50` on 20+ networks. Published skills below that are at the end of `mostKept` without `keepRank`.
  5. Identical setups are never excluded automatically and nothing writes to `moderation` but a moderator. Review candidates (20+ installs, 8+ skills, at least half on 2 networks or 60% on one day, not equal to one plugin's or repository's set; concentration; burst) go to `jobs/out/review-candidates.json`, with no install hashes. It gives the first 8 digits of a setup's signature; the full one for `admin:moderate sig` is `SELECT DISTINCT skills_sig FROM snapshots WHERE skills_sig LIKE '<8 digits>%'`.
  6. `admin:moderate net` takes `<YYYY-Qn>:<bucket>` and applies to rows updated in that quarter.
  7. The catalog has one entry per skill of every non-aggregator repository. Plugin and lock keys resolve in the repository they name; only an aggregator copy with the same `SKILL.md` blob SHA redirects. The canonical copy of a fingerprint (listed first, so the CLI's fingerprint match takes it) is chosen by: author, listed in `sources.yaml`, named by a listed marketplace, first seen by the crawler, stars. Repository age is not used. The choice is sticky (`crawl-state.json`, else the live catalog), an earlier choice gets its place back when it returns, and changes are reported as `canonicalChanges`. To move a canonical choice on purpose, blocklist the other repository.
  8. Per repository at most 2,000 skills (named by a person) or 300 (found by search). Over 10 MB, the largest discovered repositories are left out with a warning; listed ones alone being too big still fails.
  9. A new badge needs `n ≥ 5` on 3+ networks and no flag; at most 200 are added per run. An excluded skill's badge is not generated (its README links then 404) until `clear`. `sitedata` leaves out the newest badges to keep the build under 15,000 files and writes `jobs/out/ops-warnings.json`; `check-dist` warns above 15,000 and fails at 19,000.
  10. A marketplace entry's plugin name outranks the plugin's own `plugin.json` name, which is ignored when it is another entry's name.
  11. Mark runs are capped before every NFC in the jobs sanitisers (ADR-023 item 1).
- **Alternatives:** Suppress on any anomaly (the attack in H2); keep the last good value only; higher proof-of-work bits; ranking by age-weighted installs.
- **Consequences:** An honest skill needs 13 or more networks to count 25 installs. A catalog now holds copies, so the same name can appear for several repositories and the 10 MB limit is reached sooner. Volume from one network buys almost nothing (1,000 installs against 40 honest ones count as 3); the number of networks is what counts. Manipulating a ranking costs about 50 proofs of work, 20 networks and a week; `docs/METHODOLOGY.md` says so. The leaderboard note (spec Appendix A, the web copy) now states both bars.

## ADR-023: Hardening after adversarial review (API, protocol, CLI)

- **Context:** The adversarial review (spec 11.6 step 2) found quadratic NFC on long runs of combining marks (M2), a free D1 database that about 15,000 maximum submissions fill (M4), replayed first submissions inflating the contributor counter and passing the throttle (L2), `forget` trusting any 200 (L3), consent wording that suggested private skill counts are rounded (L4), receipt links holding hashes of private skills (L5), no manifest rollback protection (I2), a UNC guard bypass (I3) and gaps in the privacy wording (I5). Nothing is deployed yet, so the stored format can change without a data migration.
- **Decision:**
  1. Protocol caps every run of combining marks at 30 (the Unicode Stream-Safe length) before NFC, in `norm()` and `sanitizeName` (`capCombiningMarks`).
  2. `snapshots.skills` holds one array `[id, u, c, e, m]` per skill, with `m` = 0 `fp`, 1 `lock`, 2 `plugin`. The column stays TEXT, so there is no migration. `GET /v1/snapshot` returns objects as before; the jobs aggregation reads the positions.
  3. A global storage budget in bytes: `KR_NEW_INSTALL_BYTES_PER_HOUR` (4,000,000) and `KR_NEW_INSTALL_BYTES_PER_DAY` (60,000,000, rolling), kept in 24 reused rows of `counters` and checked inside the writing transaction. A new install is charged `skills + 256` bytes rounded up to whole 4096-byte pages, and at least `KR_NEW_INSTALL_MIN_CHARGE_BYTES` (4096); an update is charged only its growth, rounded up the same way. Over either cap, a new install or a growing update answers `503 unavailable`; other updates and all deletes always pass. No path writes more than 3 rows.
  4. A contributor number is taken only for an install that is not stored yet, and the loser of a race gets `429`. This replaces the end of spec 7.2 step 11 (no upsert, no skipped number).
  5. `forget` deletes the local identity only after `204`, or the API's own `404 not_found`.
  6. The CLI refuses (exit 4) a signed manifest older than the cached one, when the cached one still verifies against its key ring. It uses the existing cache files only.
  7. `isLocalAbsolute` refuses any two leading separators.
  8. The consent text and privacy texts now say that exact totals reveal how many private skills there are, that receipt links hold short hashes, that `npx` contacts npm, that D1 Time Travel keeps deleted rows up to 7 days, and that `updated_minute` is stored. The payload (4.8), the receipt format and the 12.1 promise are unchanged; the `npx` qualification is a separate paragraph after the promise.
- **Alternatives:** Refuse files with long mark runs; store catalog indexes instead of IDs (ties rows to one catalog version); a database size threshold instead of a rate budget; a count of new installs per hour (600 maximum rows an hour still add about 400 MB a day); a byte budget on new installs only (tiny rows could then be grown by update without limit); derive totals from the listed skills plus a bucketed remainder (changes what the totals mean); leave private skills out of receipts (changes `/r/`).
- **Consequences:**
  - Fingerprints differ only for text with more than 30 combining marks in a row. Other code that normalises untrusted text should use `capCombiningMarks` too.
  - M4 is slowed, not solved. 500 MB over 60 MB a day is 8.3 days only if disk use matches the charge. Measured with `node:sqlite` (4 KB pages, not on D1), the worst case is a row with 0.9 to 3.8 KB of skills, which takes 4.7 KB for a 4096-byte charge. 60,000,000 / 4096 = 14,600 rows a day, times 4.7 KB = 69 MB a day, so the database fills in about 7 days (the monitor's 350 MB alarm after about 5). Maximum-size rows take about 8 days. Rows stay for 120 days, so this adds up. The response is the monitor's D1 storage alarm (it needs `CF_TOKEN_ANALYTICS`), moderation and the cleanup queries in `apps/api/README.md`.
  - Whoever spends the budget keeps new installs and growing updates out, for up to a day with the daily cap.
  - After a rollback of the site, CLIs that saw the newer data refuse the older one until the next publish.

## ADR-024: CI and skill supply-chain hardening

- **Context:** The adversarial review (spec 11.6 step 2) found that a fork's pull request could feed its own catalog artifact into the production-signed publish (C1); that the skills' pre-approved `npx` command ran code chosen by the current repository (M1); that the weekly export kept a write token in `.git/config` while installing dependencies (L6); and that the manual staging deploy ran from any branch (I4). No workflow surfaced what a moderator should look at. Testing the fix for M1 on Windows (npm 10.8.3 and 10.9.2) and Linux (npm 11.12.1) showed that the review's suggestion, `npm exec --prefix`, is not enough: npm puts the `node_modules/.bin` of the current folder and its parents on the `PATH` of the program it runs, so a repository's `node_modules/.bin/node` (both systems) or `sh` (Linux) still ran; and npm's `npm` and `npx` shell wrappers on Windows (same code in npm 11.21.3) take `prefix=` from the repository's `.npmrc` whatever the command line says, then run `npm-cli.js` from there.
- **Decision:**
  1. **Catalog artifact (SR-36).** `build-site` takes a `catalog` artifact only from a run of `catalog.yml` with event `schedule` or `workflow_dispatch`, `head_repository` equal to this repository, branch `main` and conclusion `success`. `catalog:verify-artifact` then repeats the sanity gates on the files: not empty, size, ID rules, the bloom filter is that of the entries, and the 20% drop gate against the live catalog of the environment being published. A rejected artifact, or no trusted run, means the live signed catalog. If the live site does not answer, the artifact is rejected. If the live data does not verify (after a key rotation, say), the drop gate is skipped with a warning, because publishing is what repairs it. `catalog.yml` runs and uploads only for a schedule or a manual dispatch on `main`.
  2. **Skill commands (SR-32; replaces the `npx` commands of spec 10).** npm only installs, into a fixed folder with an explicit registry and no scripts; `node` then runs the file by full path, in the project folder:
     ```
     npm_config_prefix="$HOME/.keeprate/npx" npm install --prefix="$HOME/.keeprate/npx" --registry=https://registry.npmjs.org/ --ignore-scripts --no-audit --no-fund keeprate-cli@X.Y.Z
     node "$HOME/.keeprate/npx/node_modules/keeprate-cli/dist/keeprate.mjs" --json
     node "$HOME/.keeprate/npx/node_modules/keeprate-cli/dist/keeprate.mjs" share --dry-run --json
     ```
     These three exact strings are pre-approved. `share --confirm <hash>` has the same form and is not. The `npm_config_prefix` variable is what the Windows wrappers obey over a repository's `.npmrc`. `$HOME` is double-quoted: Claude Code resolves it and matches the rule as written (checked with Claude Code 2.1.220: the three ran without a prompt, `share --confirm` asked), while a `~` in an assignment forces a prompt.
  3. **Write token (SR-37).** A job with `contents: write` checks out with `persist-credentials: false`. `weekly-export` installs with `--ignore-scripts`, and only its separate push step gets the token, through `GIT_CONFIG_*` variables scoped to the GitHub server URL, with hooks off.
  4. **`staging-deploy` runs from `main` only.** The other dispatchable jobs that hold secrets already did.
  5. **Operator outputs are counts only.** Artifacts, issues and logs of a public repository are public, and network buckets, setup signatures or the IDs of review candidates would tell someone manipulating a ranking what was noticed. `pnpm surface` writes `operator-review.json` (number of review candidates, of warnings by category and of canonical changes), which is all `publish` uploads (14 days). It also keeps one `ops` issue for warnings (counts) and one for canonical skill changes, whose IDs are public catalog data; `catalog.yml` runs it too. Once an issue is closed, the same findings stay quiet for 7 days. The owner reads the details by running `pnpm --filter @keeprate/jobs run aggregate` locally with the D1 token (`docs/RUNBOOK.md`, "What needs review").
- **Alternatives:** `npm exec --prefix` (see above); `cd` to a neutral folder first (the CLI would no longer see the project's skills, and a compound command with `cd` defeats exact pre-approval); ship the CLI inside the plugin (no npm at all, but the standalone skill could not use it and every release would be published twice); crawl again inside `publish` instead of passing an artifact (slow, and needs the crawler token there).
- **Consequences:**
  - The skill keeps a copy of the CLI in `~/.keeprate/npx`; deleting `~/.keeprate` removes it. Each run asks the registry again, so the skill needs it to be reachable, and it ignores a user's registry mirror.
  - The commands are Bash. With only the PowerShell tool they fail; nothing unsafe runs.
  - Someone who types `npx keeprate-cli` inside an untrusted folder is still exposed to that folder, as with any `npx` command. Only the skill's commands are covered here.
  - The counts, and that a warning was raised, are still visible to anyone. The details need the D1 token and a local run.
  - Anyone with write access to the repository can still change the run filter; SR-36 only checks that there is one.
  - To require approval for every outside contributor's workflow run is a repository setting (`docs/HUMAN_TASKS.md`).

## ADR-025: The weekly report reads the live signed site data, not D1

- **Context:** Spec 14.1 lists `CF_TOKEN_D1_JOBS` for `weekly-report.yml`. That job also needs `contents: write` to push `reports/` to the `data` branch.
- **Decision:** The report generator downloads the production site data (`stats.json`, `distribution.json`, skill shards, leaderboard data) and verifies it with the embedded public keys, like the CLI. It never queries D1, so the job with write access to the repository holds no Cloudflare token.
- **Alternatives:** Query D1 with the jobs token (spec as written): more data, but one job would hold both a repository write token and a database token.
- **Consequences:** The report can only show what is already public (published and ranked skills, global stats), which is also what the post drafts may claim. It cannot run until production data is published.

## ADR-026: Browser mode (`/try/`)

- **Context:** Spec 9.6 asks for the CLI's report from an `<input webkitdirectory>` upload, processed in a Web Worker. Uploads carry no links. Measured with Playwright 1.66.1 on Windows: Chromium leaves linked folders out entirely, Firefox follows them, WebKit lists each as an empty file. skills.sh installs skills as links into `~/.claude/skills`, so the demo home shows 29 skills instead of 34 from the `.claude` folder alone.
- **Decision:**
  1. A further optional folder input for `~/.agents`. A skill of the skills.sh lock file that the `.claude` folder lacks is taken from there (with WebKit's empty files: exactly those; without a lock file: every one), and lock entries that could not be read are counted. Where nothing shows that Claude Code has such a skill (every case except WebKit's empty files), the report lists and counts it marked "from ~/.agents (not confirmed in Claude Code)", and **it is left out of the shared snapshot**: the payload is then built from a second analysis without those files, so they change no total and take no usage from another skill. One checkbox on the consent screen, "These ~/.agents skills are also installed in Claude Code", includes them; the payload and hash follow it, and it starts unticked at every review.
  2. Two extra `_headers` rules beside `/*`, which can only tighten it because joined policies are all enforced. Both are kept:
     - `/try/*`: `require-trusted-types-for 'script'; trusted-types keeprate-try` (one policy, which allows only the page's own worker script).
     - `/_astro/scan.worker*`: `default-src 'none'; script-src 'none'; connect-src 'none'; worker-src 'none'; font-src 'none'` for the worker that reads the files. `connect-src` alone let `import()`, a nested worker and a font request out to the site. The worker is therefore one file without imports. The rule goes by the file name, so `e2e/try.spec.ts` checks the header on the built worker and that none of the four ways out works, and `check-dist` fails when `_headers` is missing, `/*` has no policy, or no built file matches the rule.
     The page starts the worker when it loads, so nothing is requested while files are read.
  3. The browser fetches and checks the signed data like the CLI and keeps the newest accepted `generatedAt` in `localStorage` (ADR-023). The install secret is kept there too, shown until the user confirms saving it, and can be entered again as a "delete key".
  4. The client is `web/1.0.0`. The proof of work runs on up to four workers. Turnstile is not built (H-09).
  5. (Adversarial review, 2026-12-25) Whether a skill is confirmed is decided by the input its file came from, never by its path. One Web Lock covers reading, making, sending and deleting the identity; a delete drops a send that has not gone out (in every tab) and waits for one that has. A lock file over 1 MiB is not read, at most 5,000 of its names are used, and reading can be stopped by ending the worker.
  6. The API accepts any schema-valid payload, so it is no barrier to a hostile script, whatever spec 11.1 says ("no exfil channel"): the control is CSP and no third-party JavaScript.
- **Alternatives:** Count only what the `.claude` folder holds (silently wrong for skills.sh users); share the `~/.agents` skills by default (counts skills of other tools as unused Claude Code skills); include only skills with recorded use from `~/.agents` (inflates keep rates); a checkbox for each skill; the File System Access API (Chromium only, and it skips links too).
- **Consequences:**
  - Unless the box is ticked, a browser share from Chromium carries no skills.sh skill, so those gain fewer installs from the browser than from the CLI. If it is ticked, a skill that skills.sh linked only for another tool is shared as installed.
  - The local report and the receipt link include the marked skills, so their totals can differ from the shared snapshot's.
  - Project skills, managed skills and several config dirs are not seen. Creation times are not available, so a skill without a plugin or lock date is dated by its modification time.
  - A browser that shared and a CLI that shared on the same computer count twice; the consent screen says so, and more firmly when KeepRate is installed as a skill or plugin.

## ADR-027: P1 quality automation

- **Context:** Spec 9.5, 13.2 and 14.1 ask for Lighthouse budgets, mutation testing, a ZAP baseline, encrypted backups and a Deno check. Some details don't work as written.
- **Decision:**
  1. **Lighthouse** (`lighthouse.yml`): the thresholds of spec 9.5, unchanged (performance at least 95, accessibility 100, best practices and SEO at least 95). Mobile, median of three runs on `/`, `/r/` with a fixture receipt and `/leaderboard/`, built with fixture data and served with its `_headers`. Reports are workflow artifacts only.
  2. **Stryker** (`mutation.yml`, weekly): protocol and core, the run fails under 70%. `ignoreStatic: true`, and each fast-check property gets a 2 s budget with a fixed seed. Instrumented code is many times slower and every static mutant needs the whole suite: without the two, one package was estimated at 7 hours or more; with them it takes about 20 minutes on 10 workers. Purity tests (they read the source Stryker rewrites) and the benchmark are left out. First scores: protocol 90.7%, core 86.1%; static mutants not scored: 139 and 71.
  3. **ZAP** (`zap.yml`, weekly): a passive baseline of staging only, image pinned by digest, accepted findings with reasons in `.zap/rules.tsv`. Gated by `DEPLOYS_ENABLED` until staging exists. Findings don't fail the run; a new High alert goes into one `ops` issue.
  4. **Backups** (`backup.yml`, weekly) run in `data-publish` with `CF_TOKEN_D1_JOBS`, not with `CF_TOKEN_WORKERS` as spec 14.1 says: D1 permission is enough for `wrangler d1 export`, the token cannot change Workers, and the run needs no reviewer. From `main` only, gated by `DEPLOYS_ENABLED` and `AGE_PUBLIC_KEY`. Only the age file is uploaded, and wrangler's output, which holds a link to the plain dump, is not shown as it is.
  5. **Deno** flags of spec 6.9, verified with Deno 2.9.10 (report and share on Linux, report on Windows): `XDG_DATA_HOME` and `~/.local/share/skills` added; no `--allow-sys`, since the CLI reads `HOME` rather than asking for the home folder. The `ci` job `deno` runs the README's report command against this checkout's tarball, served by a local registry.
- **Alternatives:** Score static mutants (hours for each run); back up behind the `production` reviewer (an approval every week, and a forgotten one means no backup).
- **Consequences:** Mutation testing says nothing about code that only runs at load time (tables, regular expressions), and with a time budget a score can differ slightly between machines. The backup job is guarded by the `data-publish` branch rule alone, like publishing and retention.

## ADR-028: The release gate counts CodeQL alerts, not Scorecard posture alerts

- **Context:** SR-30 requires no High or Critical findings from OSV and CodeQL at release. The gate in `release-cli.yml` queried every code-scanning alert, which also includes OpenSSF Scorecard results. Scorecard's `Maintained` (repository younger than 90 days) and `Code-Review` (a solo maintainer cannot approve their own changes) are rated High and cannot be cleared, so no release could ever pass.
- **Decision:** Filter the alert query with `tool_name=CodeQL`. The OSV step is unchanged.
- **Alternatives:** Dismiss the Scorecard alerts by hand (hides real posture information); wait 90 days (still blocked by Code-Review).
- **Consequences:** Scorecard results stay visible under Security and do not block releases. `Branch-Protection` is addressed by adding the branch rulesets (HUMAN_TASKS H-01).

## ADR-029: Dark design with self-hosted fonts; request budgets for `/` and `/leaderboard/`

- **Context:** The owner supplied a design for the site (dark only, Inter for headings, Geist Mono for data, full-screen artwork on the landing page). Spec 9.2 says "no web fonts", ADR-008 repeats it, and spec 9.5 allows 6 requests on `/` and 4 on `/leaderboard/`.
- **Decision:** Self-host one Latin variable file each of Inter and Geist Mono (SIL OFL, licence at `/licenses/fonts.txt`); nothing is loaded from another origin and the CSP is unchanged. The site is dark only. The landing artwork is our own, drawn by `apps/web/scripts/make-hero.mjs`. Budgets become 7 requests for `/` and 5 for `/leaderboard/`, and the budget check now counts fonts and images that a stylesheet pulls in, which it used to miss. JavaScript budgets are unchanged; the small-screen menu uses `<details>`, not script.
- **Alternatives:** System fonts that only resemble the design (keeps the old budgets, loses the design); a font CDN (breaks ADR-008 and the CSP).
- **Consequences:** A first visit downloads about 170 KB more (two fonts and one image). Characters outside Latin in skill names fall back to system fonts. OG images and badges keep their own look.

## ADR-030: Motion is CSS only, and accessibility is checked on the settled page

- **Context:** The owner asked for animation and a smoother feel. The landing page has a 10 KB JavaScript budget and the CSP forbids inline styles.
- **Decision:** All motion is CSS: an entrance on load, and scroll-driven effects where the browser supports `animation-timeline`; browsers without it show everything at once. All of it sits under `prefers-reduced-motion: no-preference`. The axe checks ask for reduced motion first, so that every section is fully visible when checked: a section still waiting to fade in would otherwise be skipped as invisible. No cross-document view transitions (Firefox logs errors for them).
- **Consequences:** No added script or requests. Motion itself is not covered by automated tests.

## ADR-031: Serif headlines; request budgets 9 on `/` and 7 on `/leaderboard/`

- **Status:** accepted, replaces the font choice and the two request budgets of ADR-029.
- **Context:** The owner asked for a different font and a more considered look. Inter for headings and body text read as a default template.
- **Decision:** Instrument Serif (regular and italic) for headlines and large numbers, Geist for text, Geist Mono for data. All self-hosted, OFL, Latin only. Budgets: 9 requests on `/` (was 7), 7 on `/leaderboard/` (was 5). The check counts every `url()` in the stylesheet, so it includes the italic on pages that never download it.
- **Alternatives:** One family for everything (keeps the budgets, barely changes the look). A serif without its italic (one request fewer, loses the headline accent). System fonts for body text or data (fewer requests, different on every computer).
- **Consequences:** Two more font files on a first visit, about the same bytes as before (95 KB of fonts). `font-display: optional` with preload keeps layout shift at zero.
