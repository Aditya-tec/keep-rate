# Human tasks

Steps only Aditya can do: accounts, 2FA, logins and secrets. Everything is free and needs no card.

**Never paste a password, token, one-time code or private key into a chat with an agent.** Type or paste
secrets only into GitHub, Cloudflare, npm, your password manager, or a hidden terminal prompt.

Commands are written for Git Bash from the repository root unless noted.

## Do these first

- [ ] **Confirm the two new names.** `keeprate` on npm and `keeprate.pages.dev` belong to other people
      (`docs/RECON.md`). The repository now uses the spec's fallbacks, `keeprate-cli` (ADR-015) and
      `keeprate-app.pages.dev` (ADR-016). Neither is reserved until you publish (H-08) and create the Pages
      project (H-04), so do both early. Never run or publish anything that uses `npx keeprate`.
- [ ] **Upgrade Node.js to 26** (this machine had 22.16; wrangler needs 22.19 or newer). Check with
      `node --version`, then `pnpm install --frozen-lockfile`.

## Order

H-01, H-02, H-03, replace `CF_SUBDOMAIN`, H-04, H-05, H-06, H-07, H-08, then [First deploy](#first-deploy).

## H-01 GitHub repository

- [ ] Turn on 2FA: <https://github.com/settings/security>.
- [ ] Sign the GitHub CLI in (browser flow): `gh auth login`.
- [ ] Create the public repository and push (once the first commit exists):
      `gh repo create Aditya-tec/keep-rate --public --source . --remote origin --push`
- [ ] **Settings → Advanced Security** (or "Code security"): enable **Private vulnerability reporting**,
      **Secret scanning** with **Push protection**, **Dependabot alerts** and **Dependabot security updates**.
      Do **not** enable CodeQL "default setup"; `codeql.yml` already does it and the two conflict.
- [ ] **Settings → Actions → General:**
      workflow permissions **Read repository contents and packages permissions**;
      untick **Allow GitHub Actions to create and approve pull requests**;
      tick **Require actions to be pinned to a full-length commit SHA**.
- [ ] **Settings → Actions → General → Approval for running fork pull request workflows:** choose
      **Require approval for all external contributors**. A fork's pull request can change the workflows it runs;
      do this before the first deploy (ADR-024).
- [ ] After CI has run once (so the check names exist): **Settings → Rules → Rulesets → New branch ruleset**,
      name `main`, target the default branch, enforcement **Active**, empty bypass list, with:
      restrict deletions; block force pushes; require linear history; require a pull request with
      **0** required approvals; require status checks `ci-ok`, `analyze (javascript-typescript)` and
      `analyze (actions)`.
- [ ] A second branch ruleset for the `data` branch: restrict deletions and block force pushes. Also tick
      **Restrict updates** and add **GitHub Actions** to the bypass list *if the picker offers it*. It may not
      for a personal repository; in that case leave updates unrestricted (ADR-017).
- [ ] A tag ruleset for `cli-v*`: restrict updates and deletions, so a release tag can't be moved.

## H-02 GitHub environments

**Settings → Environments → New environment**, five times. For branch rules choose
"Selected branches and tags". On reviewed environments leave **Prevent self-review** unticked.

| Environment | Required reviewer | Allowed to deploy | Secrets | Variables |
|---|---|---|---|---|
| `staging` | none | branch `main` | `KR_SIGNING_KEY_STAGING`, `CF_TOKEN_PAGES`, `CF_TOKEN_WORKERS`, `CF_TOKEN_D1_JOBS` | `CF_D1_DATABASE_ID` (staging) |
| `production` | Aditya | branch `main` | `KR_SIGNING_KEY_CURRENT`, `CF_TOKEN_PAGES`, `CF_TOKEN_WORKERS`, `CF_TOKEN_D1_JOBS` | `CF_D1_DATABASE_ID` (prod) |
| `data-publish` | none | branch `main` | `KR_SIGNING_KEY_CURRENT`, `CF_TOKEN_PAGES`, `CF_TOKEN_D1_JOBS`, `CATALOG_GITHUB_TOKEN` | `CF_D1_DATABASE_ID` (prod) |
| `monitor` | none | branch `main` | `CF_TOKEN_ANALYTICS` | none |
| `npm-release` | Aditya | tags `cli-v*.*.*` | none, ever | none |

- [ ] Check every environment under **Deployment branches and tags**: `staging`, `production`, `data-publish`
      and `monitor` allow only `main`; `npm-release` allows only tags `cli-v*.*.*`. Do not add other branches:
      any workflow on an allowed branch can read the environment's secrets, and `publish.yml` refuses a manual
      staging deploy from any other branch (ADR-024).

Repository variables (**Settings → Secrets and variables → Actions → Variables**): `CF_ACCOUNT_ID` (after
H-03) and `SCHEDULES_ENABLED` (leave unset until [First deploy](#first-deploy) says otherwise).

To set a secret from the terminal with a hidden prompt: `gh secret set NAME --env ENVIRONMENT`.

## H-03 Cloudflare account

- [ ] Sign up at <https://dash.cloudflare.com/sign-up> (free plan, no card), verify the email.
- [ ] Turn on 2FA: **My Profile → Authentication**.
- [ ] Open **Workers & Pages** and choose your `workers.dev` subdomain. That is `CF_SUBDOMAIN`.
- [ ] Sign wrangler in (browser flow): `pnpm --filter @keeprate/api exec wrangler login`.
- [ ] Get the account ID with `pnpm --filter @keeprate/api exec wrangler whoami` and save it as the
      repository variable `CF_ACCOUNT_ID`. It is not a secret.

## Replace `CF_SUBDOMAIN`

- [ ] In `config/origins.json`, replace both occurrences of `CF_SUBDOMAIN` with your subdomain, then open a
      pull request. No release may be built while the placeholder is there.

## H-04 Cloudflare resources

The agent can run these after H-03.

- [ ] Pages project, **Direct Upload**. Never connect it to Git; that can't be changed later.
      `pnpm --filter @keeprate/api exec wrangler pages project create keeprate-app --production-branch main`
      If the hostname you are given is not exactly `keeprate-app.pages.dev`, stop and pick another name.
- [ ] `pnpm --filter @keeprate/api exec wrangler d1 create keeprate-prod`
- [ ] `pnpm --filter @keeprate/api exec wrangler d1 create keeprate-staging`
- [ ] Put each `database_id` in the matching environment of `apps/api/wrangler.toml` and in the
      `CF_D1_DATABASE_ID` environment variables (H-02). Database IDs are not secrets.

The Workers `keeprate-api` and `keeprate-api-staging` are created by their first deploy.

## H-05 Cloudflare API tokens

**My Profile → API Tokens → Create Token → Create Custom Token.** For each one set **Account Resources** to
your account only and an expiry of at most one year. Cloudflare shows a token once: paste it straight into
the GitHub environment secrets listed in H-02.

| Token / secret name | Permissions |
|---|---|
| `CF_TOKEN_PAGES` | Account → Cloudflare Pages → Edit |
| `CF_TOKEN_WORKERS` | Account → Workers Scripts → Edit, and Account → D1 → Edit |
| `CF_TOKEN_D1_JOBS` | Account → D1 → Edit |
| `CF_TOKEN_ANALYTICS` | Account → Account Analytics → Read |

- [ ] Put a reminder in your calendar a few weeks before they expire.

## H-06 Signing keys and Worker secrets

- [x] Keys generated on 2026-12-24 by the lead agent with `pnpm keys:generate --write-public`: private keys are in
      `C:\\Users\\kalam\\keeprate-secrets\\` (`kr-prod-2026a.pem` = current, `kr-prod-2027a.pem` = next/offline,
      `kr-stg-2026a.pem` = staging). They were never printed.
- [x] `jobs/keys/public-keys.json` committed (public only).
- [ ] Set the signing keys, using the file names the script printed:
      `gh secret set KR_SIGNING_KEY_CURRENT --env data-publish < ~/keeprate-secrets/<production current key>`
      `gh secret set KR_SIGNING_KEY_CURRENT --env production < ~/keeprate-secrets/<production current key>`
      `gh secret set KR_SIGNING_KEY_STAGING --env staging < ~/keeprate-secrets/<staging current key>`
- [ ] Worker secrets `KR_PEPPER`, `KR_NET_MASTER`, `KR_RL_KEY`: six values in total, staging and production
      all different. For each, generate a value, save it in your password manager, then paste it at the hidden
      prompt:
      `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`
      `pnpm --filter @keeprate/api exec wrangler secret put KR_PEPPER --env staging`
      Repeat for the other names and for `--env production`. Clear the terminal afterwards.
- [ ] Store every private key in your password manager, **including `KR_SIGNING_KEY_NEXT`** (it is never
      uploaded anywhere), then delete `~/keeprate-secrets/`.

Never rotate `KR_PEPPER` routinely: every existing identity would be orphaned.

## H-07 GitHub token for the crawler

- [ ] <https://github.com/settings/personal-access-tokens/new> (fine-grained): expiry at most one year,
      repository access **Public repositories** (read-only), **no** other permissions.
- [ ] `gh secret set CATALOG_GITHUB_TOKEN --env data-publish`, then paste.

## H-08 npm

Do H-06 first: the CLI build embeds the public keys.

- [ ] npm account with 2FA for **authorisation and writes**.
- [ ] `npm view keeprate-cli` must still answer 404, and `packages/cli/package.json` must say
      `"name": "keeprate-cli"`.
- [ ] Publish `0.0.1` once by hand (a trusted publisher can only be added to an existing package):

      npm login
      pnpm --filter ./packages/cli build
      cd packages/cli && npm publish --access public --provenance=false

  `--provenance=false` is needed because provenance can only be produced in CI. Type the one-time code yourself.
- [ ] npmjs.com → package `keeprate-cli` → **Settings → Trusted publishing → GitHub Actions**:
      user `Aditya-tec`, repository `keep-rate`, workflow `release-cli.yml`, environment `npm-release`,
      and explicitly allow **npm publish**.
      CLI alternative (npm 11.15 or newer; check the flags with `npm trust github --help` first):
      `npm trust github keeprate-cli --file release-cli.yml --repo Aditya-tec/keep-rate --env npm-release --allow-publish`
- [ ] Package settings → **Publishing access** → require two-factor authentication and disallow tokens.

## First deploy

- [ ] Run the **catalog** workflow by hand (Actions → catalog → Run workflow) and wait for it to succeed.
- [ ] Run **deploy-api**. It migrates and deploys staging. Its staging round trip is skipped with a warning
      because no staging data exists yet. Do **not** approve production yet.
- [ ] Run **publish** with `target: staging`.
- [ ] Re-run **deploy-api**; the staging share, whoami, forget round trip must now pass. Then approve the
      `production` environment.
- [ ] Run **publish** with `target: production` and approve it.
- [ ] Set the repository variable `SCHEDULES_ENABLED` to `true`. Without it there are no data refreshes,
      retention runs or monitoring.
- [ ] Release the CLI: `pnpm release:prepare 1.0.0`, merge, push the tag `cli-v1.0.0`, approve `npm-release`
      (see the RUNBOOK). The skills already pin `1.0.0`.
- [ ] Remove the "Pre-release" note from `README.md`.

## H-09 Turnstile (P1)

- [ ] Cloudflare → **Turnstile → Add widget** for the site hostname (`VERIFY:` `*.pages.dev` is accepted).
      The site key goes in the web config. The secret goes straight into the Worker:
      `pnpm --filter @keeprate/api exec wrangler secret put TURNSTILE_SECRET --env production`.

## H-10 Backup encryption key (P1)

The weekly backup (`backup.yml`) stays off until this is done.

- [ ] Install age on your computer: `winget install FiloSottile.age`, or a release from
      <https://github.com/FiloSottile/age/releases>.
- [ ] Offline if you can: `age-keygen -o keeprate-backup.key`. It prints the public key (`age1…`).
- [ ] Put the whole key file in your password manager, then delete the file. Without it no backup can be read;
      with it anyone can read them. Never put it in GitHub, the repository or a chat.
- [ ] `gh variable set AGE_PUBLIC_KEY --body 'age1…'` (the public key is not a secret).
- [ ] After `DEPLOYS_ENABLED=true`: run the **backup** workflow by hand, then do the restore drill in the
      RUNBOOK ("Backups"). It uses the `data-publish` environment (`CF_TOKEN_D1_JOBS`), so it needs no approval.

## H-11 Vanity domain (P2)

- [ ] Optional pull request to `js-org/js.org` for `keeprate.js.org`, then a Pages custom domain.

## Still to VERIFY

From `docs/RECON.md` and the spec. Record each result in RECON.md.

- [ ] The Workers Rate Limiting binding works on the free plan (after H-03).
- [ ] D1 runs window functions and `json_each` on a `STRICT, WITHOUT ROWID` table; check `meta.rows_written`.
- [ ] After the first API deploy, the dashboard shows **no invocation logs** for either Worker.
- [ ] After the first week, whether Pages Direct Upload deployments count toward 500 builds a month (ADR-010).
- [ ] The D1 HTTP query API endpoint and pagination, and Cloudflare GraphQL Analytics on the free plan.
- [ ] `_headers` behaves on Pages as documented for Workers static assets (check response headers on staging).
- [ ] `keeprate --open` opens the browser on Windows 11 (`rundll32.exe url.dll,FileProtocolHandler`).
- [ ] Compare our token estimate with `/skill-doctor` or `/context`, and the 1% listing budget.
- [ ] In Claude Code (2.1.239 or newer for the relative plugin source): install the plugin, run
      `/keeprate:check` once `keeprate-cli` is published, and confirm that the install and report run without a
      prompt, that `share --confirm` **still asks for permission** and nothing is shared without your yes. Do it
      on macOS too if you can. (`claude plugin validate .` passed on 2.1.220, and a headless run there with a
      stub CLI matched the three rules and refused `share --confirm`; ADR-024.)
- [ ] How Claude Code names claude.ai synced skills.
- [x] Deno permission flags in the README: verified 2026-12-25 with Deno 2.9.10 (report and share on Linux,
      report on Windows); the `ci` job "deno paranoid mode" keeps checking the report command.

## Before launch: manual security checklist (about 30 minutes, spec 11.6)

- [ ] Turn Wi-Fi off and run `npx keeprate-cli` (already cached): it must work.
- [ ] Run `npx keeprate-cli share --dry-run` and read the whole payload.
- [ ] Open a receipt with DevTools → Network: only same-origin requests.
- [ ] `whoami --remote`, then `forget`, then `whoami --remote` shows nothing stored.
- [ ] Sign off `docs/SECURITY_AUDIT.md`.

## Repository variables that switch automation on (ADR-017, ADR-021)

- [ ] `DEPLOYS_ENABLED=true` — only AFTER H-02 (environments with required reviewers) and H-03…H-06 are done. Until then push-triggered deploys, the weekly ZAP scan of staging and the database backup are skipped. `gh variable set DEPLOYS_ENABLED --body true`
- [ ] `SCHEDULES_ENABLED=true` — at launch, after the first manual staging + production publish succeeded.
- [ ] Optional `KR_CONFIG_JSON` — client kill switch / message for `config.json` (RUNBOOK).
