# Security audit

Procedure: spec 11.6. Run it before `v1.0.0` and before every minor release. Copy the "Audit record" section
for each audit and keep the older ones.

Status values: `pending`, `pass`, `fail`, `n/a` (with a reason), `HUMAN` (needs a setting or action of the
owner), `pending-staging` (needs the deployed staging site or API).

## Audit record

| Field | Value |
|---|---|
| Version audited | |
| Commit | |
| Date | |
| Auditor(s) | |
| Result | pending |

### 1. Automated checks

"pass (local)" is the same command on the same tool version, run before the push; add the run link once the
workflow has passed on GitHub.

| Check | Where | Status | Evidence (run link) |
|---|---|---|---|
| Unit, property, coverage, integration and e2e tests | `ci.yml` | pass (local, 2026-12-25) | Windows and Linux (WSL); macOS only on GitHub |
| Repository SR checks | `ci.yml` `sr-checks` | pass (local, 2026-12-25) | |
| gitleaks, full history | `ci.yml` `gitleaks` | pass (local, 2026-12-25) | gitleaks 8.30.1 |
| OSV-Scanner | `ci.yml` `osv` | pass (local, 2026-12-25) | osv-scanner 2.8.1, no issues |
| CodeQL (no High or Critical) | `codeql.yml` | pending | 6 High alerts on `69b8221` are fixed in the code; the next analysis on `main` must close them |
| OpenSSF Scorecard (target 8 or higher) | `scorecard.yml` | pending | |
| ZAP baseline against staging (P1) | `zap.yml` | pending-staging | |

#### Scanner and dependency notes

- `.gitleaks.toml` allows one thing: the synthetic `CANARY-kr-...` values that
  `packages/testkit/src/canaries.ts` plants so that tests can prove secrets never leak. Both the file and the
  line shape must match. They are not credentials.
- OSV found pnpm 12.3.4 (GHSA-jg5c-8mvg-5wph, fixed in 12.10.0) and, under Astro's build-time svgo,
  css-what 7.0.0 and domutils 3.2.2. pnpm is now 12.30.1; `pnpm-workspace.yaml` overrides css-select to
  7.0.0 and css-what to 8.1.0. Remove the overrides once svgo depends on those lines itself. Nothing is
  ignored in OSV.

### 2. Adversarial review

A separate agent session with only the repository, `docs/THREAT_MODEL.md` and spec 11.6, acting as an
attacker: privacy leaks, manipulation paths, injection, supply-chain gaps and quota denial of service.
Every High or Critical finding is fixed and gets a regression test.

| ID | Severity | Finding | Reproduction | Fix | Regression test | Status |
|---|---|---|---|---|---|---|
| | | | | | | |

### 3. Manual checklist (owner)

- [ ] With Wi-Fi off, `npx keeprate-cli` works.
- [ ] `share --dry-run` payload read in full; nothing unexpected.
- [ ] DevTools → Network on `/r/`: only same-origin requests.
- [ ] `whoami --remote`, then `forget`, then `whoami --remote` shows nothing stored.
- [ ] In Claude Code, `/keeprate:check` does not share without an explicit yes and a permission prompt.

### 4. Security requirements

| SR | Requirement | Status | Evidence / notes |
|---|---|---|---|
| SR-01 | Default commands make no network calls | pass | `packages/cli/test/network.test.ts`, `e2e.test.ts` (installed package opens no connection) |
| SR-02 | Payload holds only allowlisted keys and catalog IDs | pass | `packages/protocol/test/payload.test.ts` (property test, golden JSON schema), `packages/cli/test/share.test.ts` |
| SR-03 | Nothing else from .claude.json or settings appears anywhere | pass | `packages/core/test/privacy.test.ts`, `packages/cli/test/privacy.test.ts` (canaries) |
| SR-04 | Transcript canaries never appear in output or requests | pass | `packages/core/test/privacy.test.ts`, `packages/cli/test/privacy.test.ts` (canaries) |
| SR-05 | The CLI writes only the listed files | pass | `packages/cli/test/writes.test.ts` (filesystem snapshot diff) |
| SR-06 | No symlink escape; loops handled | pass | `packages/cli/test/writes.test.ts` (links and loops), `packages/core/test/discovery.test.ts` |
| SR-07 | No control, ANSI or bidi characters in output | pass | `packages/protocol/test/sanitize.test.ts`, `packages/cli/test/sanitize.test.ts` (property tests) |
| SR-08 | Verification failures abort the share with exit 4 | pass | `packages/protocol/test/manifest.test.ts`, `packages/cli/test/verify.test.ts` |
| SR-09 | API pipeline order matches spec 7.2 | pass | `apps/api/test/pipeline.test.ts` |
| SR-10 | Bodies over 32 KiB rejected while streaming | pass | `apps/api/test/body.test.ts` |
| SR-11 | Unknown keys and types rejected; values never echoed | pass | `apps/api/test/validation.test.ts` |
| SR-12 | No IPs stored, logged or returned | pass | `apps/api/test/privacy.test.ts`; `setup.ts` scans D1 rows and logs after every test file |
| SR-13 | Secret and public ID never stored | pass | `apps/api/test/privacy.test.ts`, `setup.ts` scan |
| SR-14 | CORS allows only exact site origins | pass | `apps/api/test/headers-cors.test.ts`; `scripts/smoke-api.mjs` against staging is pending-staging |
| SR-15 | Response headers on every route | pass | `apps/api/test/headers-cors.test.ts`; live headers are pending-staging |
| SR-16 | PoW verifier rejects bad proofs | pass | `packages/protocol/test/pow-identity.test.ts`, `apps/api/test/pow.test.ts` |
| SR-17 | No inline script or style; CSP on every page | pass | `apps/web/test/dist.test.ts`, `jobs/test/b-publish.test.ts`, `check-dist` in `ci.yml` `web`, `apps/web/e2e/headers.spec.ts`; CSP on the real edge is pending-staging |
| SR-18 | Catalog strings render escaped | pass | `apps/web/e2e/data.spec.ts` (XSS and ANSI fixtures) |
| SR-19 | Fragment decoder resists hostile input | pass | `packages/protocol/test/fragment.test.ts` (oversize, zip bomb, fuzz), `apps/web/e2e/receipt.spec.ts` |
| SR-20 | No secrets in the repository or wrangler.toml | pass | `ci.yml` `gitleaks`, `scripts/sr-checks.mjs` (`wrangler.toml`); GitHub push protection is a HUMAN setting |
| SR-21 | Actions pinned by SHA; explicit minimal permissions | pass | `scripts/sr-checks.mjs` (`ci.yml` `sr-checks`) |
| SR-22 | No privileged pull request trigger | pass | `scripts/sr-checks.mjs` |
| SR-23 | CLI has zero dependencies and no lifecycle scripts | pass | `scripts/sr-checks.mjs`, `packages/cli/test/e2e.test.ts` |
| SR-24 | Tarball contents match the allowlist | pass | `scripts/sr-checks.mjs`, `ci.yml` `budgets` |
| SR-25 | npm release only from main, reviewed, over OIDC | HUMAN | Workflow rules pass (`release-cli.yml`, `scripts/sr-checks.mjs`). The owner must protect the `npm-release` environment, set up trusted publishing and keep no `NPM_TOKEN` |
| SR-26 | security.txt present, expiry at least 30 days away | pass | `scripts/sr-checks.mjs`, `apps/web/test/dist.test.ts` |
| SR-27 | Moderation actions logged publicly | pass | `jobs/test/a-admin.test.ts`, `jobs/test/b-weekly.test.ts` |
| SR-28 | Kill switch works on server and client | pass | `apps/api/test/pipeline.test.ts`, `jobs/test/a-admin.test.ts`, `packages/cli/test/share.test.ts` |
| SR-29 | Rate-limit keys are HMACs | pass | `apps/api/test/privacy.test.ts` |
| SR-30 | No High or Critical dependency or CodeQL findings | pending | OSV is clean (`ci.yml` `osv`); CodeQL needs the next analysis on `main` (gate in `release-cli.yml`) |
| SR-31 | No _worker.js, functions/ or _routes.json in the upload | pass | `jobs/test/b-publish.test.ts`, `apps/web/test/dist.test.ts`, `check-dist` in CI and publish |
| SR-32 | Skills pre-approve only the pinned install and the two read-only commands, in a form the current repository cannot redirect | pass | `scripts/sr-checks.mjs`; hostile-repository tests on Windows and Linux (ADR-024) |
| SR-33 | Invocation logs off; staging API origin and noindex | pass | `scripts/sr-checks.mjs`, staging headers step in `ci.yml` `web`; the live staging headers and dashboard log setting are pending-staging |
| SR-34 | --open validates the URL and never invokes a shell | pass | `packages/cli/test/open.test.ts` |
| SR-35 | forget deletes the identity only after server confirmation | pass | `packages/cli/test/identity.test.ts` |
| SR-36 | Another run's artifact is used only if this repository started the run | pass | `scripts/sr-checks.mjs`, `jobs/test/a-artifact.test.ts`; a real fork pull request is pending (ADR-024) |
| SR-37 | A job with `contents: write` keeps no token in `.git/config` | pass | `scripts/sr-checks.mjs` |

Not an SR but still open (spec 14 acceptance): Worker CPU p99 under 5 ms and the end-to-end
`share` / `whoami` / `forget` run are pending-staging. The threats each requirement answers are in
`docs/THREAT_MODEL.md`.

### 5. Open risks accepted for this release

| Risk | Why accepted | Revisit |
|---|---|---|
| A determined flood can exhaust the Worker's daily quota and stop submissions until 00:00 UTC | No free pre-Worker firewall on `workers.dev`; the site and local CLI keep working | Each release |
| Rankings resist casual manipulation only | Anonymous, self-reported data | Each release |

### Sign-off

- [ ] Zero open High or Critical findings.
- Signed off by: ______________________  Date: __________
