# RECON — structure-only findings (M0)

Recorded 2026-12-24 on the owner's Windows 11 machine, Claude Code **v2.1.355** (max `version` seen in transcripts; 18 distinct versions across history).
Per spec §0.3 rule 2, this file contains **structure only**: key names, types, path patterns and counts. No values, skill names, prompts or paths from the real machine.

## Claude Code local data (§2)

| Spec item | Status | Evidence (structure only) |
|---|---|---|
| `$CFG` = `~/.claude` | confirmed | `CLAUDE_CONFIG_DIR` unset; `~/.claude` exists |
| `~/.claude.json` location | confirmed | `~/.claude.json` present; `~/.claude/.claude.json` absent |
| `skillUsage` shape | **confirmed** | `skillUsage: map<string, {usageCount: number, lastUsedAt: number}>`; `lastUsedAt` is a 13-digit ms epoch; at least one key contains `:` (plugin-namespaced) |
| `.claude.json` sensitivity | confirmed | top-level keys include `oauthAccount`, `machineID`, many caches, per-project state. Only `skillUsage` may be read. |
| Personal skills `$CFG/skills/<name>/SKILL.md` | confirmed | frontmatter keys seen: `name`, `description`, `argument-hint` |
| Synced skills | **DIFFERENT** | layout is `$CFG/skills/synced/<bucket-dir>/<name>/SKILL.md` (one extra level), plus a hidden marker file `skills/synced/.bucket-<uuid>_<uuid>`. Core MUST accept both `synced/<name>/SKILL.md` and `synced/<bucket>/<name>/SKILL.md`. Nested skill sub-folders (SKILL.md deeper inside a skill) exist and MUST be ignored. |
| `$CFG/plugins/installed_plugins.json` | **ABSENT** on this install | No plugins installed here. Parser must treat absence as normal. Schema still unverified (keep the spec's defensive parsing; known community schema: `{version, plugins: {"<plugin>@<marketplace>": [{scope, installPath, version, installedAt, lastUpdated, gitCommitSha?}]}}` — treat as best-effort). |
| `$CFG/plugins/cache/...` | **ABSENT** on this install | `plugins/` contains `known_marketplaces.json`, `marketplaces/`, `plugin-directory-cache-v2.json`, `store/`, `synced/`. |
| `plugins/marketplaces/<mkt>/…/skills/<name>/SKILL.md` | present | These are **marketplace clones (available, not installed)**. Core MUST NOT count them as installed skills. |
| `known_marketplaces.json` | confirmed | `map<marketplaceName, {source: {source: "github", repo: string}, installLocation: string, lastUpdated: string}>` |
| `plugins/synced/` | present, new | `plugins/synced/<dir>/<file>.json` — likely claude.ai-synced plugins; not parsed in v1 (doctor reports presence). |
| skills.sh lock `~/.agents/.skill-lock.json` | absent here | XDG variant also absent. Keep defensive parser; schema from synthetic fixtures. |
| Settings `skillOverrides` | absent here | `settings.json` and `settings.local.json` exist, no `skillOverrides` key. Scanner returns "absent" → all `"on"`. |
| Managed settings dir (Windows) | absent | `C:\ProgramData\ClaudeCode` and `C:\Program Files\ClaudeCode` absent. Use `C:\Program Files\ClaudeCode` (Windows), `/Library/Application Support/ClaudeCode` (macOS), `/etc/claude-code` (Linux) as candidates — scan if present. |
| Transcripts `$CFG/projects/<enc-cwd>/<uuid>.jsonl` | confirmed | 20 project dirs, 83 top-level jsonl |
| Subagent transcripts `<uuid>/subagents/*.jsonl` | confirmed | 45 subagent jsonl files |
| Line keys | confirmed | lines carry `type`, `timestamp`, `cwd`, `sessionId`, `version`, `uuid`, `parentUuid`, `message`, … Many new line types exist (`attachment`, `tools-used`, `ai-title`, `api-request*`, `cost-state`, …) — parser must ignore unknown types. |
| Model-invoked skill | **confirmed** | assistant `message.content[]` block: `{type:"tool_use", id, name:"Skill", input:{skill: string}, caller:{type}}` |
| User-invoked skill (slash) | confirmed | user line with `message.content` as a **string** containing `<command-message>…</command-message> <command-name>/x</command-name>`; content may also be an array of blocks in other versions — handle both. |
| `attributionSkill` | new field | assistant lines may carry `attributionSkill: string`. Not used in v1 (counting it would double-count); recorded for future. |
| Transcript retention marker | present | `$CFG/.last-cleanup` exists |

## Platform / tooling

| Item | Result |
|---|---|
| Local Node | v22.16.0 (CI matrix still 20/22/24/26) |
| pnpm | 12.3.4 |
| git / gh | 2.45 / 2.101 installed |
| wrangler | not installed globally → use the workspace devDependency |

## Public names and tooling (checked 2026-12-24 from the owner's machine)

| Item | Status | Evidence |
|---|---|---|
| npm name `keeprate` | **TAKEN** | `npm view keeprate`: 0.1.0, one version, published 2026-06 by an unrelated maintainer, ships a `keeprate` binary. Use `keeprate-cli` (ADR-015). |
| npm `keeprate-cli`, `skill-keeprate` | free | `npm view` returned E404 for both. Not reserved until the first publish (H-08). |
| `keeprate.pages.dev` | **TAKEN** | Serves an unrelated site (title "KEEP RATE", a commerce fee product). Use `keeprate-app` (ADR-016). |
| `keeprate-app.pages.dev` | apparently free | Hostname did not resolve. Confirm when the Pages project is created (H-04). |
| GitHub `Aditya-tec/keep-rate` | not created yet | Public API answered 404. |
| `npx skills add <repo> --skill <name>` | confirmed | Flag documented in the `vercel-labs/skills` README. |
| Local Node vs wrangler | **too old** | Installed wrangler requires Node >= 22.19; this machine has 22.16. Upgrade (Node 26) before `wrangler login`. |

## Still to VERIFY (needs accounts / network; tracked in HUMAN_TASKS.md)

- Workers Rate Limiting binding on free plan; D1 window functions + `json_each` on `STRICT, WITHOUT ROWID`; `invocation_logs = false` — spike after H-03. Local miniflare tests cover semantics.
- Whether Pages Direct Upload deployments count toward the 500/month build limit (ADR-010).
- Windows 11 `rundll32.exe url.dll,FileProtocolHandler` — verified in CLI tests via spawn argv only.
- `/skill-doctor` token numbers vs our estimate (4.12) — manual check by owner.
