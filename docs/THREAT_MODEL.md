# Threat model

STRIDE analysis for KeepRate, expanding spec 11.1. Requirements `SR-01` to `SR-35` (spec 11.2) are mapped to
their tests at the end. Status is tracked in `docs/SECURITY_AUDIT.md`.

## Assets

| Asset | Why it matters |
|---|---|
| The user's local Claude Code data (transcripts, prompts, `.claude.json`, settings, private skill names) | Highly sensitive: can hold source code, client names, OAuth tokens and API keys |
| Stored snapshots and install secrets | Small, anonymous, but the user must be able to control them |
| Signing keys | Whoever holds them controls what every CLI trusts |
| npm publish rights and the plugin's version pin | Code that runs on users' machines |
| Cloudflare and GitHub credentials | Control of the site, API and data |
| Ranking integrity | The product is worthless if it is easy to game |
| Availability | Pages and badges are embedded in other people's READMEs |

## Data flow and trust boundaries

```mermaid
flowchart LR
  subgraph B1["B1: the user's machine (trusted by the user)"]
    CC[("Claude Code files")] -->|read only| CLI["keeprate CLI"]
    SKILL["/keeprate skill"] -->|runs pinned version| CLI
    CLI --> LOCAL[("KeepRate config and cache")]
  end
  subgraph B2["B2: Cloudflare"]
    PAGES["Pages: static site, badges, signed data/v1"]
    API["API Worker /v1"]
    D1[("D1: snapshots, counters, moderation")]
  end
  subgraph B3["B3: GitHub Actions (holds secrets)"]
    JOBS["publish, catalog, deploy-api, retention, monitor"]
    REL["release-cli"]
  end
  NPM[("npm registry")]
  VIS["Visitor's browser"]
  REPOS["Public GitHub repositories (untrusted)"]

  CLI -->|GET signed data: share| PAGES
  CLI -->|"/v1/snapshot: share, whoami --remote, forget"| API
  API --> D1
  API -->|GET and verify bloom filter| PAGES
  VIS -->|static GET; fragment never sent| PAGES
  VIS -->|"/try/ only, after consent: /v1/snapshot"| API
  REPOS -->|crawl, never execute| JOBS
  JOBS -->|D1 HTTP API| D1
  JOBS -->|sign and Direct Upload| PAGES
  REL -->|OIDC trusted publishing| NPM
  NPM -->|npx| CLI
```

| Boundary crossing | Untrusted input | Main controls |
|---|---|---|
| Files on disk → CLI | Skill files, transcripts, lock and plugin metadata | Defensive parsers, key-only extraction, size caps, sanitisation, symlink limits |
| Picked files → `/try/` worker | The same files | The same parsers; only the files core reads are passed on; the worker has no network |
| CLI output → terminal and Claude | Skill names | Sanitisation; descriptions never printed; the skill treats output as data |
| Pages → CLI and Worker | Catalog, config, bloom filter | Ed25519-signed manifest, hashes, freshness window, embedded keys |
| Internet → API Worker | Headers and bodies | Cheapest-first pipeline, byte cap, PoW, rate limit, strict schema |
| Public repositories → crawler | SKILL.md and marketplace files | No clone or execution, size caps, ID regex, sanitisation |
| URL → web pages | Fragment and query string | Versioned decoder with caps; integers only; no `innerHTML` |
| Fork pull requests → CI | Code and workflow changes | No privileged pull request trigger, no secrets on PRs, pinned actions, least privilege |

## STRIDE

### Spoofing and Sybil

| ID | Threat | Controls | Residual risk |
|---|---|---|---|
| S1 | A script creates thousands of fake installs to boost a skill | PoW bound to install and body (SR-16); per-IP rate limit; per-install throttle; global new-install budget; 24–48 h probation; publish at n ≥ 25 on ≥ 10 network buckets, rank at n ≥ 50 on ≥ 20; one bucket counts for at most `max(2, ceil(Σ min(count, 2) / 20))` installs of a skill; new installs held back during a burst; Wilson lower bound | About 50 proofs of work, 20 networks and a week buy a rank, or move another skill's rate. Stated in the methodology. |
| S2 | Someone acts on another user's snapshot | 32-byte secret sent only over TLS; server stores a peppered HMAC (SR-13) | Anyone who steals the local identity file can change or delete that snapshot |
| S3 | A look-alike npm package or site impersonates KeepRate | Docs show the exact command `npx keeprate-cli` and the exact host | The unrelated npm package `keeprate` exists; people may type it by mistake (ADR-015) |
| S4 | Fake installs are used to hide a competitor's number, or everyone's | No automatic signal removes a number or changes a status: it only holds installs back, and a published sample is never shrunk by a burst; "Under review" is a moderator's `flag` (ADR-022) | A manipulated number stays visible until someone reads the review list |
| S5 | A copied skill takes over another's users, badge and install link | Plugin and lock keys resolve in the repository they name; only an identical aggregator copy redirects; canonical choice by role, listing and first sighting (never repository age), sticky across crawls, changes reported (ADR-022) | A user matched only by name and description goes to the canonical copy. On a first crawl with no listing, stars decide, and stars can be bought |
| S6 | A plugin names itself after another plugin in the same marketplace to take its keys | The marketplace entry name outranks `plugin.json`, which is ignored when it is another entry's name | A marketplace owner can point its own entries anywhere |

### Tampering

| ID | Threat | Controls | Residual risk |
|---|---|---|---|
| T1 | Catalog or config altered on the CDN or in transit | Signed manifest, embedded keys, hash and freshness checks, key revocation (SR-08) | Old CLI versions trust an old key until upgraded |
| T2 | Malicious npm release after account takeover | npm 2FA, tokens disallowed, OIDC only, required reviewer, ancestry and tag checks, provenance, attestation, pinned version in the skills (SR-25) | A compromised maintainer account on GitHub could still approve a release |
| T3 | Malicious pull request exfiltrates secrets or changes the pipeline | Secrets only in environments limited to `main`; SHA-pinned actions; explicit permissions; CODEOWNERS; ruleset (SR-21, SR-22) | A solo maintainer reviews his own changes |
| T4 | Unreviewed code reaches production through the 2-hourly refresh | The refresh deploys `main`, which only changes through a pull request with required checks | The environment reviewer gates the code-change run, not the next scheduled run |
| T5 | A redirected submission | `API_ORIGIN` is embedded at build time, never read from signed config; redirects are not followed | `KEEPRATE_API` overrides it, with a warning banner on every run |

### Repudiation

| ID | Threat | Controls | Residual risk |
|---|---|---|---|
| R1 | "The maintainer manipulated the rankings" | Moderation table, public `moderation-log.md`, open aggregate CSVs, open source (SR-27) | The database owner can edit rows directly |

### Information disclosure

| ID | Threat | Controls | Residual risk |
|---|---|---|---|
| I1 | The CLI leaks transcripts, paths, secrets or private skill names | Payload allowlist; zero network by default; key-only reads of `.claude.json` and settings; no descriptions printed; canary tests (SR-01 to SR-05) | `--html` output shows real local skill names, under a warning |
| I2 | The server or its logs leak personal data | No IPs stored; 16-bit re-keyed network bucket; peppered hash; bucketed values; day precision; 120-day retention; invocation logs off (SR-12, SR-33) | Cloudflare processes IPs to deliver traffic. `wrangler tail` shows headers live, so its output is never pasted anywhere. |
| I3 | XSS or a supply-chain bug exfiltrates data in the browser | Strict CSP, no third-party JavaScript, no inline script, escaping (SR-17, SR-18), and `check-dist` fails a build without its policy; `/try/` as below. **The API is not a barrier:** any script running on a page could send data in a schema-valid payload (chosen catalog IDs under a secret it picks, read back with `GET`), and CSP does not restrict navigation. The control is that no foreign script runs | A share page URL carries the user's counts as integers, visible to anyone they give it to |
| I4 | Secrets committed to the repository | gitleaks on full history, push protection, pre-commit hook, `wrangler.toml` check (SR-20) | — |

### `/try/` browser mode

Built (spec 9.6, ADR-026); tested in `apps/web/test/try-*.test.ts` and `apps/web/e2e/try.spec.ts`. The scoped
adversarial review of spec M9 (2026-12-25) found no Critical, High or Medium issue; its five Low issues are
fixed, each with a regression test.

| Threat | Controls | Residual risk |
|---|---|---|
| The page, or a bug in it, sends what it read | Reading happens in a worker served with `default-src`, `script-src`, `connect-src`, `worker-src` and `font-src` all `'none'`, so it can load and contact nothing (e2e: fetch, `import()`, nested worker, font); no request is made at all while files are read (e2e); CSP and no third-party JavaScript for the page; planted secrets never appear in the page or a request (e2e) | The page's own script sees the report (names included). If it were hostile it could send it out, through the API or by navigating |
| Markup or script from a skill name or a server message | Names are sanitised by core and put in as text; Trusted Types on `/try/` forbids turning strings into markup or script | Firefox and older Safari ignore Trusted Types and rely on the code using text only |
| A malicious or compromised deployment of the site | None in the page itself: whoever serves the site chooses the script and the policy. CSP does not restrict navigation either | The CLI, installed from npm with provenance, does not depend on the site's code. Deploys need the protected environment |
| Something private is shared | The payload is built by the same code as the CLI's, validated, shown whole with its hash, and those bytes are sent only on click. Skills found only in `~/.agents` (perhaps another tool's) are left out unless the user ticks the box, decided by which input a file came from (e2e, both states) | Exact totals reveal the number of private skills (stated on the consent screen) |
| Stale or forged public data | Same signature, hash and age checks as the CLI, keys built into the script, newest accepted date kept in `localStorage` | Clearing site data forgets that date |
| A delete or a second tab races a send | One Web Lock around reading, making, sending and deleting the identity; a delete drops a send that has not gone out, in every tab, and waits for one that has; "I saved it" marks only the key on the screen (e2e) | Without the Web Locks API (no supported browser) tabs would not be serialised |
| The delete key is stolen | Random 32 bytes; sent only to the API in `Authorization`; shown until saved, then never again | `localStorage` is readable by any script on the origin and by anyone using the browser profile; it allows reading and deleting one anonymous snapshot |
| A hostile or huge folder hangs the tab | Line, file and skill caps of core; lines are split without being buffered past the cap; four files at a time; a lock file over 1 MiB is not read and at most 5,000 of its names are used, in linear time; reading can be stopped | Very large folders take long to list in the browser itself |

### Denial of service

| ID | Threat | Controls | Residual risk |
|---|---|---|---|
| D1 | The API is flooded to exhaust the free quota | PoW before any D1 or limiter work; early rejects; Cloudflare DDoS protection; graceful 503; kill switch (SR-09, SR-10, SR-28) | **Every request to the Worker counts toward 100,000 a day, even rejected ones, and a `workers.dev` route has no free pre-Worker firewall.** A determined flood can stop submissions until 00:00 UTC. Pages, badges and the local CLI keep working. |
| D2 | Reading with random secrets burns D1 reads | Format check, then the same per-IP limiter before D1 | Distributed sources |
| D3 | The site is crawled or goes viral | Static only; no Worker in the Pages upload (SR-31) | — |
| D4 | A hostile local file or fragment hangs the tool | Read and line caps, skill cap, zip-bomb guard (SR-19); combining-mark runs capped before NFC | — |
| D5 | Fake installs create so many badge files that publishing fails | A badge needs 5 installs on 3 networks; 200 new a run; excluded skills dropped; the newest left out above 15,000 files, so only the 19,000 hard limit fails (ADR-022) | With enough networks, later real badges can be crowded out |
| D6 | One repository, or many, push `catalog.json` past 10 MB | 300 skills per discovered repository (2,000 per listed); the largest discovered ones are left out first | Many small repositories still crowd out large discovered ones; listed repositories alone over the limit stop the crawl for a person to fix |

### Elevation of privilege

| ID | Threat | Controls | Residual risk |
|---|---|---|---|
| E1 | Abuse of an admin endpoint | The API has none. Admin actions are local scripts using scoped tokens | — |
| E2 | A workflow token is used beyond its job | `contents: read` by default; write scopes only on the job that needs them; no token in `.git/config` of a writing job (SR-37) | `weekly-export` can write repository contents; branch rulesets limit where |
| E3 | `keeprate --open` is turned into command execution | URL allowlist check and argv spawn, never a shell (SR-34) | — |

### Injection

| ID | Threat | Controls |
|---|---|---|
| J1 | Terminal escape or bidi characters in a skill name | Sanitisation and property tests (SR-07) |
| J2 | A malicious skill steers Claude through `/keeprate:check` | Descriptions never output; names sanitised; output treated as data; `share` is not pre-approved, so Claude Code asks; consent is bound to the payload hash; no `--yes` flag (SR-32) |
| J3 | XSS through catalog strings | Astro auto-escaping, no `set:html`, CSP, Playwright XSS fixture (SR-18) |
| J4 | Untrusted text reaches a shell or SQL in jobs | No shell interpolation of repository data; parameterised D1 queries |

### Supply chain

| ID | Threat | Controls |
|---|---|---|
| C1 | Compromised development dependency | Lockfile, exact versions, Dependabot with a cooldown, OSV-Scanner, signature audit (SR-30); the CLI ships none (SR-23) |
| C2 | Compromised GitHub Action | Pinned by commit SHA (SR-21) |
| C3 | A fork's pull request uploads its own `catalog` artifact for the next signed publish | Only a scheduled or manual run of this repository on `main` is taken (SR-36); the sanity gates run again on its files; approval for all outside contributors' runs (ADR-024) |
| C4 | The project a user is in decides what the skill's pre-approved commands run | No `npx`: npm installs into a fixed folder with an explicit registry and no scripts, `node` runs the file by full path (SR-32, ADR-024). Commands a user types are not covered |

## Requirements and where they are tested

All entries are **planned** until the lead updates `docs/SECURITY_AUDIT.md`.

| SR | Requirement (short) | Tested in |
|---|---|---|
| SR-01 | Default commands make no network calls | `packages/cli/test` |
| SR-02 | Payload holds only allowlisted keys and catalog IDs | `packages/protocol/test`, `packages/cli/test` |
| SR-03 | Nothing else from `.claude.json` or settings appears anywhere | `packages/core/test`, `packages/cli/test` |
| SR-04 | Transcript canaries never appear in output or requests | `packages/cli/test` |
| SR-05 | The CLI writes only the listed files | `packages/cli/test` |
| SR-06 | No symlink escape; loops handled | `packages/core/test` |
| SR-07 | No control, ANSI or bidi characters in output | `packages/protocol/test`, `packages/cli/test` |
| SR-08 | Verification failures abort with exit 4 | `packages/protocol/test`, `packages/cli/test` |
| SR-09 | API pipeline order | `apps/api/test` |
| SR-10 | Byte cap while streaming | `apps/api/test` |
| SR-11 | Unknown keys rejected, values never echoed | `apps/api/test` |
| SR-12 | No IPs stored, logged or returned | `apps/api/test` |
| SR-13 | Secret and public ID never stored | `apps/api/test` |
| SR-14 | Exact-origin CORS | `apps/api/test`, `scripts/smoke-api.mjs` |
| SR-15 | Response headers on every route | `apps/api/test`, `scripts/smoke-api.mjs` |
| SR-16 | PoW verifier rejects bad proofs | `packages/protocol/test`, `apps/api/test` |
| SR-17 | No inline script or style; CSP everywhere | `apps/web/test` (build output), `apps/web/e2e` |
| SR-18 | Catalog strings render escaped | `apps/web/e2e` |
| SR-19 | Fragment decoder resists hostile input | `packages/protocol/test` |
| SR-20 | No secrets in repo or `wrangler.toml` | gitleaks in `ci.yml`, `scripts/sr-checks.mjs` |
| SR-21 | Actions pinned; explicit permissions | `scripts/sr-checks.mjs` |
| SR-22 | No privileged pull request trigger | `scripts/sr-checks.mjs` |
| SR-23 | CLI has no dependencies or lifecycle scripts | `scripts/sr-checks.mjs` |
| SR-24 | Tarball contents allowlist and size | `scripts/sr-checks.mjs`, `ci.yml` budgets |
| SR-25 | Release only from `main`, reviewed, over OIDC | `release-cli.yml`, `scripts/sr-checks.mjs`, environment settings (manual) |
| SR-26 | `security.txt` present and fresh | `scripts/sr-checks.mjs` |
| SR-27 | Moderation is logged publicly | `jobs/test` |
| SR-28 | Kill switch on server and client | `apps/api/test`, `packages/cli/test` |
| SR-29 | Rate-limit keys are HMACs | `apps/api/test` |
| SR-30 | No High or Critical scan findings at release | `ci.yml` OSV, `codeql.yml`, gates in `release-cli.yml` |
| SR-31 | No Worker files in the Pages upload | jobs `check-dist` (CI and publish) |
| SR-32 | Skills pre-approve only the pinned install and two read-only commands | `scripts/sr-checks.mjs` |
| SR-33 | Invocation logs off; staging noindex and API origin | `scripts/sr-checks.mjs`, `ci.yml` web job |
| SR-34 | `--open` validates and never uses a shell | `packages/cli/test` |
| SR-35 | `forget` removes the identity only after the server confirms | `packages/cli/test` |
| SR-36 | Cross-run artifact downloads filter event and head repository | `scripts/sr-checks.mjs`, `jobs/test` |
| SR-37 | Jobs with `contents: write` do not persist credentials | `scripts/sr-checks.mjs` |
