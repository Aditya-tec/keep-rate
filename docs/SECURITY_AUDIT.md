# Security audit

Procedure: spec 11.6. Run it before `v1.0.0` and before every minor release. Copy the "Audit record" section
for each audit and keep the older ones.

Status values: `pending`, `pass`, `fail`, `n/a` (with a reason).

## Audit record

| Field | Value |
|---|---|
| Version audited | |
| Commit | |
| Date | |
| Auditor(s) | |
| Result | pending |

### 1. Automated checks

| Check | Where | Status | Evidence (run link) |
|---|---|---|---|
| Unit, property, coverage, integration and e2e tests | `ci.yml` | pending | |
| Repository SR checks | `ci.yml` `sr-checks` | pending | |
| gitleaks, full history | `ci.yml` `gitleaks` | pending | |
| OSV-Scanner | `ci.yml` `osv` | pending | |
| CodeQL (no High or Critical) | `codeql.yml` | pending | |
| OpenSSF Scorecard (target 8 or higher) | `scorecard.yml` | pending | |
| ZAP baseline against staging (P1) | `zap.yml` | pending | |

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
| SR-01 | Default commands make no network calls | pending | |
| SR-02 | Payload holds only allowlisted keys and catalog IDs | pending | |
| SR-03 | Nothing else from .claude.json or settings appears anywhere | pending | |
| SR-04 | Transcript canaries never appear in output or requests | pending | |
| SR-05 | The CLI writes only the listed files | pending | |
| SR-06 | No symlink escape; loops handled | pending | |
| SR-07 | No control, ANSI or bidi characters in output | pending | |
| SR-08 | Verification failures abort the share with exit 4 | pending | |
| SR-09 | API pipeline order matches spec 7.2 | pending | |
| SR-10 | Bodies over 32 KiB rejected while streaming | pending | |
| SR-11 | Unknown keys and types rejected; values never echoed | pending | |
| SR-12 | No IPs stored, logged or returned | pending | |
| SR-13 | Secret and public ID never stored | pending | |
| SR-14 | CORS allows only exact site origins | pending | |
| SR-15 | Response headers on every route | pending | |
| SR-16 | PoW verifier rejects bad proofs | pending | |
| SR-17 | No inline script or style; CSP on every page | pending | |
| SR-18 | Catalog strings render escaped | pending | |
| SR-19 | Fragment decoder resists hostile input | pending | |
| SR-20 | No secrets in the repository or wrangler.toml | pending | |
| SR-21 | Actions pinned by SHA; explicit minimal permissions | pending | |
| SR-22 | No privileged pull request trigger | pending | |
| SR-23 | CLI has zero dependencies and no lifecycle scripts | pending | |
| SR-24 | Tarball contents match the allowlist | pending | |
| SR-25 | npm release only from main, reviewed, over OIDC | pending | |
| SR-26 | security.txt present, expiry at least 30 days away | pending | |
| SR-27 | Moderation actions logged publicly | pending | |
| SR-28 | Kill switch works on server and client | pending | |
| SR-29 | Rate-limit keys are HMACs | pending | |
| SR-30 | No High or Critical dependency or CodeQL findings | pending | |
| SR-31 | No _worker.js, functions/ or _routes.json in the upload | pending | |
| SR-32 | Skills pre-approve only the two read-only commands | pending | |
| SR-33 | Invocation logs off; staging API origin and noindex | pending | |
| SR-34 | --open validates the URL and never invokes a shell | pending | |
| SR-35 | forget deletes the identity only after server confirmation | pending | |

Test locations for each requirement are listed in `docs/THREAT_MODEL.md`.

### 5. Open risks accepted for this release

| Risk | Why accepted | Revisit |
|---|---|---|
| A determined flood can exhaust the Worker's daily quota and stop submissions until 00:00 UTC | No free pre-Worker firewall on `workers.dev`; the site and local CLI keep working | Each release |
| Rankings resist casual manipulation only | Anonymous, self-reported data | Each release |

### Sign-off

- [ ] Zero open High or Critical findings.
- Signed off by: ______________________  Date: __________
