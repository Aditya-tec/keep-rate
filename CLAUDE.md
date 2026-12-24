# KeepRate — agent working rules

Single source of truth: `docs/SPEC.md`. Structure-only recon: `docs/RECON.md`.

## Rules (spec §0.3/§0.4, short form)
- Never copy real user data into the repo (transcripts, prompts, paths, `.claude.json` values, real skill names). Fixtures are synthetic, from `packages/testkit`.
- Never commit secrets. Never ask the owner to paste secrets into chat.
- CLI (`packages/cli`, npm `keeprate`) has ZERO runtime `dependencies`; one bundled ESM file; Node >= 20.11 APIs only.
- Default `keeprate` command makes ZERO network calls. Read-only on the user's machine.
- From `~/.claude.json` read ONLY `skillUsage`; from settings files ONLY `skillOverrides` and `enabledPlugins` (ADR-019; via `extractTopLevelKey`).
- Skill names/descriptions are untrusted: sanitise for terminal; never `innerHTML`/`set:html`; descriptions are never printed.
- No `pull_request_target`; actions pinned by full SHA; explicit minimal `permissions:`.
- No `registry-url` in setup-node for the npm publish job.
- Never store/log IPs. Workers `invocation_logs = false`.
- No `_worker.js`, `functions/`, `_routes.json` in the Pages upload.
- Never pre-approve `keeprate share` in a SKILL.md `allowed-tools`. No `--yes` flag.
- No telemetry, update checks or crash reporting.
- Never weaken a check to make CI pass; ADR in `docs/DECISIONS.md` for real changes.
- Conventional Commits. Exact dependency versions (`.npmrc save-exact`).
- Origins live in `config/origins.json` only.

## Layout
packages/{protocol,core,cli,testkit} · apps/{api,web} · jobs · catalog · plugin · skills · docs · .github
