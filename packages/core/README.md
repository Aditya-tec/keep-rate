# @keeprate/core

The KeepRate analysis engine (spec section 5): which installed skills were used, what the unused ones cost, and
what may be shared. Pure TypeScript with no Node or DOM APIs; consumed as source. It reads only through the
`FileSystem` you inject, makes no network calls, and turns every file problem into a diagnostic.

```ts
import { analyze, toPublicReport, buildReceipt } from '@keeprate/core';
import { receiptUrl } from '@keeprate/protocol';

const analysis = await analyze({ fs: nodeFs, now: new Date(), env, windowDays: 30, allProjects: false });
if (analysis.noData) process.exitCode = 3;
const report = toPublicReport(analysis); // the only thing to print or emit as --json
const url = receiptUrl(siteOrigin, buildReceipt(analysis));
```

`analyze` rejects only for programming errors (`now` invalid, `windowDays` not 7, 14 or 30).

## FileSystem

| Method | Contract |
|---|---|
| `list(dir)` | `{ name, kind: 'file' \| 'dir' \| 'symlink' \| 'other' }[]`. Windows junctions are `symlink`. |
| `stat(path)` | Follows links. `{ size, mtimeMs, birthtimeMs?, isFile, isDir }`; omit `birthtimeMs` if unknown. |
| `readText(path, capBytes)` | `{ text, truncated }`, UTF-8 with U+FFFD for bad bytes. |
| `readLines(path, { maxLineBytes })` | Async iterable of lines without `\n`; yields `TOO_LONG_LINE` instead of a longer line **without buffering it**. A trailing `\r` or a BOM is tolerated. |
| `realpath(path)` | Rejects `ELOOP` for link cycles, `ENOENT` for dangling links. |
| `readlink?(path)` | Optional; core does not call it. |
| `join`, `dirname`, `basename` | The platform's path helpers, so Windows separators work. |

Errors are classified by their `code`: `ENOENT`/`ENOTDIR` are silent, `ELOOP`, `EACCES`/`EPERM` and `EBUSY`
get their own diagnostic, anything else is `read-error`.

**Node adapter:** start from [`test/helpers/node-fs.ts`](test/helpers/node-fs.ts). Two things in it matter for
speed and should be kept: it reads with `readSync` (thread-pool reads were several times slower on Windows),
and it awaits `setImmediate` every 4 MB so that timers such as a spinner still run.

## analyze(options)

`{ fs, now: Date, env, windowDays: 7 | 14 | 30, allProjects: boolean, limits? }`

The caller resolves `env`; core reads no environment variables.

| `env` field | What the CLI should pass |
|---|---|
| `home` | Home directory (used to shorten paths in `doctor`). |
| `configDirs` | `--config-dir` values, else `CLAUDE_CONFIG_DIR`, else `~/.claude`. |
| `claudeJsonCandidates` | `<configDir>/.claude.json` for each, then `~/.claude.json`. |
| `cwd` | Current directory (project skills and project settings). |
| `agentsLockCandidates` | `~/.agents/.skill-lock.json` and `${XDG_DATA_HOME:-~/.local/share}/skills/.skill-lock.json`. |
| `managedDirs` | `C:\Program Files\ClaudeCode`, `/Library/Application Support/ClaudeCode` or `/etc/claude-code`. |
| `pluginCacheDir?` | `CLAUDE_CODE_PLUGIN_CACHE_DIR`, if set. |

`limits` (defaults in `DEFAULT_LIMITS`): `maxSkills` 2000, `maxSkillFileBytes` 256 KiB, `maxJsonBytes` 64 MiB,
`maxLineBytes` 16 MiB, `transcriptConcurrency` 4, `maxProjects` 500.

## Analysis

| Field | Meaning |
|---|---|
| `windowDays`, `now`, `allProjects`, `noData` | `noData`: no config dir, no `.claude.json`, no skills (exit code 3). |
| `sources` | Bitmask: 1 skillUsage, 2 transcripts, 4 installed_plugins.json, 8 skills.sh lock. |
| `skills` | `Skill[]`, in precedence order (managed, personal, synced, project, plugin). |
| `totals` | `installed` (without disabled), `eligible`, `used`, `unused`, `tooNew`, `disabled`. |
| `keep`, `tokensWasted`, `archetype`, `archetypeLabel`, `band` | `keep` is null when nothing is eligible. |
| `observedDays`/`Bucket`, `activeDays`/`Bucket`, `transcriptDays`, `pluginCount` | Spec 5.3; `transcriptDays` is null without transcripts. |
| `diagnostics` | `{ code, count }`, plus non-enumerable `paths`. |
| `stats` | Files, lines, parsed and prefilter-skipped lines, bytes. |
| `sourceDetail`, `cwdsFromTranscripts`, `roots` | For `doctorReport`. Non-enumerable. |

**Skill:** `ref`, `scope`, `name`, `sanitizedName`, `invokeName`, `sanitizedInvokeName`, `override`,
`disableModelInvocation`, `installedAt`, `installedAtMethod`, `eligible`, `status`
(`used | unused | too-new | disabled`), `used`, `disabled`, `shadowed`, `usesWindow`, `lifetimeCount`,
`lastUsedAt`, `tokensEstimate`, `fingerprint`, `fp8`, `plugin` (`name`, `marketplace`, `repo`), `lock`
(`name`, `repo`), and `internal` (`description`, `whenToUse`, `folder`, `path`, `realPath`, `project`).

`internal`, diagnostic paths and the doctor inputs are **non-enumerable**: `JSON.stringify(analysis)` and
object spreads never carry descriptions or paths. `name` and `invokeName` are untrusted text; print the
`sanitized…` fields.

**Diagnostic codes:** `duplicate-invoke-name`, `broken-symlink`, `symlink-loop`, `line-too-long`,
`permission-denied`, `truncated-line`, `malformed-line` (as in testkit), plus `skill-cap-reached`,
`skill-link-outside`, `claude-json-unreadable`, `claude-json-too-large`, `settings-unreadable`,
`plugin-metadata-unreadable`, `lock-unreadable`, `file-busy`, `read-error`.

## Outputs

- **`toPublicReport(analysis)`**: `{ schema: 1, windowDays, noData, sources: { bitmask, skillUsage, transcripts,
  plugins, lock }, transcriptDays, pluginCount, totals, keep, tokensWasted, archetype: { key, label, band },
  observedDays, observedBucket, activeDays, activeBucket, skills, warnings }`. `skills` is sorted: used (most
  used first), unused (most expensive first), too new, disabled. Sanitised names and numbers only.
- **`matchCatalog(analysis, catalog)`**: `{ matched: { skillRef: Skill, id, method: 'plugin' | 'lock' | 'fp' }[],
  unmatchedCount }`. Disabled skills are ignored. For a shared fingerprint the first entry in
  `catalog.entries` wins, so the crawler must list the canonical one first.
- **`buildSharePayload(analysis, match, clientVersion)`**: protocol `PayloadV1`. `clientVersion` is `"1.2.3"`
  (sent as `cli/1.2.3`) or a full client id. **The share window is fixed: run `analyze` again with
  `windowDays: 30`** (anything else throws `TypeError`).
- **`buildReceipt(analysis, { contributor? })`**: protocol `Receipt` for `encodeReceipt` / `receiptUrl`. At most
  60 items: used (by uses), then unused eligible (by tokens); shadowed duplicates are left out. Private skills
  appear by `fp8` only. `uses` is the transcript count and can be 0 for a used skill (evidence from
  `skillUsage` only), so renderers must use the `used` flag.
- **`doctorReport(analysis, { redacted })`**: sources, file-format facts (counts and known `key:type` names),
  transcript statistics, skill counts, `disabledPlugins` (print as "disabled plugins: N") and warnings. Not
  redacted: `locations` and warning `paths` as `~/…`, `./…` (current project) or `<project>/…`. Redacted: no
  paths and no names at all.

## Behaviour worth knowing

- Usage goes to one skill per invoke name (managed, personal, synced, project with the current one first,
  plugin); the others are `shadowed`, unused and left out of `tokensWasted`.
- Only `skillOverrides` and `enabledPlugins` are read from settings files, both with the precedence
  `.claude/settings.local.json` > `.claude/settings.json` > user settings (first config dir wins); only the
  current project's settings are read. Overrides never apply to plugin skills.
- A plugin set to `false` in `enabledPlugins` (ADR-019) is left out entirely: not listed, counted, matched or
  sent. Only the number of such installed plugins is kept, for the doctor. A value that is not
  `Record<string, boolean>` is ignored as a whole (`settings-unreadable`).
- Counters from several `.claude.json` files are merged by maximum, not added.
- With a readable `installed_plugins.json` only listed installations count; otherwise the newest version of
  each cached plugin. Marketplace clones are never counted.
- A resumed session's copied lines count once (by tool-use id or line uuid). Compaction summaries are ignored.
- Transcript `cwd` values that are relative or UNC (`\\server\…`) are never opened.
- Not seen: managed-settings files, `plugins/synced/`, nested or `--add-dir` skill folders.

## Development

```sh
pnpm --filter @keeprate/core test:coverage      # thresholds: 95% lines, 90% branches
pnpm --filter @keeprate/core typecheck          # src without Node types, tests with them
CORE_BENCH=1 pnpm --filter @keeprate/core test  # adds the 200 MB benchmark (spec 5.6)
```
