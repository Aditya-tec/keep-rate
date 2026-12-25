# Runbook

Commands are for Git Bash from the repository root. Wrangler needs `wrangler login` (or `CLOUDFLARE_API_TOKEN`)
and Node 22.19 or newer. Never paste `wrangler tail` output anywhere: it shows request headers live.

Short form used below: `WR` means `pnpm --filter @keeprate/api exec wrangler`.

## Map

| Thing | Where |
|---|---|
| Site | `https://keeprate-app.pages.dev` (Pages project `keeprate-app`, Direct Upload) |
| API | `https://keeprate-api.<CF_SUBDOMAIN>.workers.dev` |
| Database | D1 `keeprate-prod` (staging: `keeprate-staging`) |
| Workflows | `publish`, `catalog`, `deploy-api`, `retention`, `monitor`, `release-cli`, `ci`, `codeql`, `scorecard`, `backup`, `zap`, `lighthouse`, `mutation`, `weekly-report` |
| Alerts | GitHub issues labelled `ops` |
| Schedules on/off | repository variable `SCHEDULES_ENABLED` |

## First response

1. Read the `ops` issue and the failed run.
2. Check the Cloudflare usage page: Workers requests, D1 rows.
3. Decide whether to pause submissions. The site and the local CLI work either way.

**Pause submissions:** `pnpm admin:pause on --deploy` (sets `KR_SUBMISSIONS_PAUSED` and redeploys the production Worker; without `--deploy` it only edits `wrangler.toml` and prints the command). Undo with
`pnpm admin:pause off --deploy`. To pause clients too, set the repo variable `KR_CONFIG_JSON` to `{"submissionsPaused":true,"message":"..."}` and run `publish.yml` manually. The server setting is authoritative. Clients also stop when the signed `config.json`
says `submissionsPaused`, which changes with a publish. For an instant change without a deploy, edit the variable
in the Cloudflare dashboard, then make `apps/api/wrangler.toml` match, or the next deploy undoes it.

**Stop automatic publishing:** set `SCHEDULES_ENABLED` to `false`. This also stops catalog, retention and
monitoring, so turn it back on soon.

## IR-1 Malicious or broken npm release

1. `npm deprecate keeprate-cli@X.Y.Z "Do not use: <reason>. Upgrade to X.Y.(Z+1)."`
2. Fix, then release a patch (see [Releasing the CLI](#releasing-the-cli)).
3. Publish a GitHub Security Advisory (Security → Advisories).
4. Check the pins: `plugin/skills/check/SKILL.md`, `skills/keeprate/SKILL.md`, `plugin.json`. Move them with
   `pnpm release:pin X.Y.(Z+1)`.
5. Post a notice in the README.

If the account may be compromised: change the npm and GitHub passwords, review 2FA methods, sessions and tokens,
and check the trusted publisher settings before releasing anything. Ask npm support to remove a malicious
version.

## IR-2 Signing key compromise

1. Release a CLI that puts the old `keyId` in `production.revoked` and promotes `next` to `current` in
   `jobs/keys/public-keys.json`, with a freshly generated `next` (`pnpm keys:generate`).
2. Set `KR_SIGNING_KEY_CURRENT` in `data-publish` and `production` to the new private key, then run `publish`
   with `target: production`. Keep the new `next` private key offline only.
3. Also rotate `CF_TOKEN_PAGES` and review Pages deployments: signing is only useful to an attacker who can
   serve files.
4. Publish a Security Advisory.
5. Say plainly in it: old CLI versions trust the old key until upgraded. Once the fixed release is out, raise
   `minClientVersion` (and `KR_MIN_CLIENT`).

## IR-3 Data poisoning

Nothing automatic removes a number or marks a skill (ADR-022): new installs are held back during a burst and one
network counts for only a few installs. Everything else is your decision. Look at
[what needs review](#what-needs-review) first.

1. `pnpm admin:moderate <skill|sig|net> <target> <flag|exclude|clear> --reason "..."`
   - `skill`: the catalog ID. `flag` shows "Under review"; `exclude` also stops its badge being served (README
     links then 404) until `clear`.
   - `sig`: the 16 hex digits of an identical setup. The review list has the first 8; get the rest with
     `WR d1 execute keeprate-prod --remote --command "SELECT DISTINCT skills_sig FROM snapshots WHERE skills_sig LIKE '1a2b3c4d%'"`
   - `net`: `YYYY-Qn:bucket`, for example `2026-Q4:4242` (the `topNet` of a review entry). Buckets are re-keyed
     every quarter, so a target only reaches installs updated in that quarter.
2. If it is ongoing, raise `KR_POW_BITS` in `apps/api/wrangler.toml` (and `powBits` in the client config) and
   deploy.
3. Pause submissions if needed.
4. Run `publish` with `target: production`.
5. Post a transparency note on `/methodology/`.

## What needs review

The repository is public, so CI publishes counts only (ADR-024):

| Where | What it holds |
|---|---|
| `operator-review` artifact of each `publish` run, kept 14 days | Number of review candidates, of warnings by category and of canonical changes |
| `ops` issue "Publish: warnings to review" | Number of warnings by category, and of review candidates |
| `ops` issue "Catalog: canonical skill IDs changed" | The skills whose canonical repository changed (public catalog data): check none was taken over |

Close an issue once you have looked; the same findings do not open it again for 7 days. Review candidates open no
issue, so look at the counts weekly.

For the details (skills, identical setups, network buckets, warning texts), run the steps locally with
`CF_ACCOUNT_ID`, `CF_D1_DATABASE_ID` and the D1 token `CF_TOKEN_D1_JOBS` set. This writes the same rows a publish
would.

```sh
pnpm --filter @keeprate/jobs run catalog:fetch-live
pnpm --filter @keeprate/jobs run aggregate   # jobs/out/review-candidates.json
pnpm --filter @keeprate/jobs run sitedata    # jobs/out/ops-warnings.json
```

Never paste those files or anything from them into an issue.

"catalog artifact rejected" means the site kept the live catalog. The `publish` run's log says which gate failed
and which `catalog` run it was: check who started that run and what it uploaded.

If a canonical choice is wrong, add the other repository to `catalog/blocklist.yaml`: the earlier choice gets its
place back by itself when its repository returns.

## IR-4 Quota exhaustion

The free plan resets at **00:00 UTC**. Static pages, badges and the local CLI are not affected.

| Resource | Limit | Alarm | Effect when exceeded |
|---|---|---|---|
| Workers requests | 100,000 / day, account wide | 70% | API answers Error 1027; the CLI says try later |
| Workers CPU | 10 ms per request | p99 above 7 ms | Optimise the Worker |
| D1 rows written | 100,000 / day | 70% | API answers 503 |
| D1 rows read | 5,000,000 / day | 70% | Aggregate less often |
| D1 storage | 500 MB per database | 70% | Check retention |
| Pages deployments | 500 / month | 80% | See [Deploy budget](#deploy-budget) |

1. Pause submissions.
2. Raise `KR_POW_BITS` (up to 28).
3. Wait for the reset, then unpause.
4. Post a status note in the README and in the client `config.message` (ASCII, 200 characters).

## IR-5 Vulnerability report

1. Acknowledge within 72 hours, in the private advisory.
2. Reproduce, fix, and add a regression test.
3. Release, then publish the advisory.
4. Credit the reporter in the hall of fame in `SECURITY.md`, if they want it. There is no bounty.

## IR-6 D1 data loss or corruption

1. Pause submissions.
2. Time Travel (up to 7 days back):
   `WR d1 time-travel info keeprate-prod --timestamp=2026-12-30T12:00:00Z`
   `WR d1 time-travel restore keeprate-prod --timestamp=2026-12-30T12:00:00Z`
   (or `--bookmark=<bookmark>`). The restore overwrites the database; note the bookmark it prints so it can be
   undone.
3. Older than that: restore the latest encrypted backup (see [Backups](#backups)).
4. Re-apply deletions users asked for in the lost interval if you know of any, run `retention`, then `publish`.
5. Unpause.

## IR-7 Takedown or opt-out request from a skill author

1. Add the repository to `catalog/blocklist.yaml` through a pull request.
2. Run the `catalog` workflow, then `publish` with `target: production`, within 72 hours.
3. Note it in the moderation log. Skills already awarded a badge keep a neutral badge file, so links don't break.

## IR-8 Claude Code format change

1. Ask affected users for `npx keeprate-cli doctor --redacted` (structure only).
2. Add a synthetic fixture for the new format to `packages/testkit`. Never copy user data.
3. Fix the parser behind version detection, release a patch, move the pins.
4. Record the change in `docs/RECON.md`.

## Deploy order

1. D1 migrations (expand only), then the API, then the web and data publish. The site never depends on an
   unreleased API feature. `deploy-api` applies migrations before each deploy.
2. A breaking protocol change needs a new protocol version. The API accepts both for at least 30 days, and
   `minClientVersion` rises only after the new CLI has been out for 14 days.

## Rollback

| What | How |
|---|---|
| Site | Cloudflare dashboard → Workers & Pages → `keeprate-app` → Deployments → ⋯ → **Rollback to this deployment**. |
| Worker | `WR deployments list --env production`, then `WR rollback <version-id> --env production` |
| Database | Time Travel (IR-6). Migrations are forward only. |
| CLI | Deprecate and release a patch (IR-1). npm versions are never reused. |

**After a site rollback, stop the next refresh from redeploying the bad build:** set `SCHEDULES_ENABLED` to
`false`, revert the commit on `main`, then turn schedules back on. A Worker rollback does not undo a migration
or change `main`; revert there too.

## Releasing the CLI

1. `pnpm release:prepare X.Y.Z`, then run the commands it prints to open the pull request.
2. Merge, then `git switch main && git pull && git tag cli-vX.Y.Z && git push origin cli-vX.Y.Z`.
3. Approve the `npm-release` environment in the `release-cli` run. It publishes over OIDC and creates the GitHub
   Release with the tarball, SBOM and attestation.
4. `pnpm release:pin X.Y.Z` and open the pull request it describes.

If publishing fails with a misleading `E404`, check that nothing set `NODE_AUTH_TOKEN` or a registry URL, and
that the trusted publisher names `release-cli.yml` and `npm-release` exactly.

## Deploy budget

`publish` counts this month's Pages deployments before each data refresh. Above 400 it refreshes once per
6-hour UTC slot (from 00, 06, 12 and 18 UTC), in a later run of the slot when GitHub started the first one
late. Above 480 it skips refreshes and opens an `ops` issue. Code changes and manual runs always
proceed. The monitor accepts data up to 7 hours old for this reason.

## Badge file budget: a second Pages project

Pages allows 20,000 files per site. `sitedata` keeps the build under 15,000 by leaving the newest badges out
(and says so in `ops-warnings.json`); `check-dist` only warns above 15,000 and fails at 19,000. A flood of badges
therefore cannot stop publishing, but real badges go missing. When that happens:

1. Create a second Direct Upload project:
   `WR pages project create keeprate-badges --production-branch main`
2. Change `jobs` to write badge files to their own output folder with a `_headers` file giving
   `Cross-Origin-Resource-Policy: cross-origin`, `Access-Control-Allow-Origin: *` and the same cache rules.
3. In `publish`, upload that folder to `keeprate-badges` before the main site.
4. In the main site, replace the files with one `_redirects` rule so existing README links keep working:
   `/badge/*  https://keeprate-badges.pages.dev/badge/:splat  302`
   A redirect rule does not invoke a Worker. Do not use `functions/` or `_worker.js`.
5. Check that a badge from an existing README still renders.

## Launch day

Before:

- `SCHEDULES_ENABLED` is `true`, the monitor is green, staging and production publishes succeeded.
- `npx keeprate-cli` works on a clean machine and npm shows provenance.
- Friends who agreed to `share` did so by 27 December, so probation has passed. Never fabricate contributors or
  numbers.

During:

- Watch the `ops` issues and the Cloudflare usage page.
- If Worker requests pass 70% of the daily quota, raise `KR_POW_BITS`; if needed pause submissions. The site and
  local CLI keep working.
- Trigger `publish` by hand at most 4 extra times (build budget).
- Answer questions with links to `/privacy/` and `/methodology/`; fix bugs with patch releases.

## Routine

- Weekly: read [what needs review](#what-needs-review), and check flags, dependency pull requests, Scorecard, budgets, issues.
- Monthly: restore drill into staging (P1); check `security.txt` expiry and token expiry dates.
- Yearly: rotate signing keys, `KR_NET_MASTER`, `KR_RL_KEY`, Cloudflare tokens and the crawler token. Never
  rotate `KR_PEPPER` unless it leaked: that orphans every identity.
- After each Claude Code release: run the CLI tests against a fresh install; update fixtures and RECON if
  formats changed.

## Backups

`backup.yml` runs every Sunday (and by hand) once `DEPLOYS_ENABLED` is `true` and `AGE_PUBLIC_KEY` is set
(H-10). It runs unattended in the `data-publish` environment with `CF_TOKEN_D1_JOBS`, from `main` only. It
exports `keeprate-prod` (the database pauses briefly), encrypts the dump to your age public key and keeps only
the `.age` file, as the artifact `d1-backup`, for 30 days. Anyone can download artifacts of a public repository;
without the private key the file is useless. wrangler's own output is kept out of the log, because it holds a
download link to the unencrypted dump: never run that export in a public log.

### Restore

On your own computer, never in CI. The plain dump holds pseudonymous user data: keep it outside the repository
and delete it afterwards.

1. Download and decrypt. Save the private key from your password manager as `keeprate-backup.key` first.

   ```sh
   mkdir -p ~/keeprate-restore && cd ~/keeprate-restore
   gh run list --repo Aditya-tec/keep-rate --workflow backup.yml --status success --limit 5
   gh run download <run-id> --repo Aditya-tec/keep-rate --name d1-backup
   age -d -i keeprate-backup.key -o keeprate-prod.sql keeprate-prod-*.sql.age
   ```

2. **Drill (monthly), into staging.** Staging holds only test data; this replaces it. From the repository root:

   ```sh
   tables='snapshots counters moderation aggregates_weekly badges_ever d1_migrations'
   drop=$(printf 'DROP TABLE IF EXISTS %s; ' $tables)
   WR d1 execute keeprate-staging --remote --env staging --yes --command "$drop"
   WR d1 execute keeprate-staging --remote --env staging --yes --file "$HOME/keeprate-restore/keeprate-prod.sql"
   WR d1 execute keeprate-staging --remote --env staging --command "SELECT COUNT(*) FROM snapshots"
   ```

   Then take the production data out of staging again: run the `DROP` command once more, followed by
   `pnpm --filter @keeprate/api run migrate:staging`.

3. **Production, in emergencies only** (Time Travel cannot reach back far enough, IR-6). Pause submissions.
   Import into a **new** database rather than over the damaged one:
   `WR d1 create keeprate-prod-restored`, then
   `WR d1 execute keeprate-prod-restored --remote --yes --file "$HOME/keeprate-restore/keeprate-prod.sql"`.
   Put its ID and name in `[[env.production.d1_databases]]` of `apps/api/wrangler.toml` and in the
   `CF_D1_DATABASE_ID` variables, deploy the API, run `retention`, then `publish`. Unpause.
4. Delete the plain dump and the key file: `rm ~/keeprate-restore/*.sql ~/keeprate-restore/keeprate-backup.key`.
