# @keeprate/testkit

Synthetic Claude Code homes for tests (spec 13.2). Node only, dev only. Everything it generates is fictional;
it never reads the real `~/.claude`. It does not import `@keeprate/protocol`: its copy of the spec rules is
an independent reference, so comparing core against `expected` is a real check.

```ts
import { childEnv, findCanaries, makeClaudeHome } from '@keeprate/testkit';

const home = await makeClaudeHome('both-sources-merge');
try {
  const report = await analyze({
    configDirs: home.configDirs,
    home: home.home,
    cwd: home.cwd,
    managedDir: home.managedDir,
    now: home.now,
  });
  expect(report.used).toBe(home.expected.used);
  expect(findCanaries(JSON.stringify(report))).toEqual([]);
} finally {
  await home.cleanup();
}
```

(`analyze` stands for whatever core exposes.) For CLI tests: `spawn(node, [cli], { cwd: home.cwd, env: childEnv(home) })`.

## API

- `makeClaudeHome(name | spec, { now?, root?, symlinks? })`: Build a temp HOME. `now` defaults to `2026-12-20T12:00:00Z`; `root` is the parent directory (default `os.tmpdir()`); `symlinks: false` forces the copy fallback.
- `SCENARIO_NAMES`, `getScenario(name)`, `isSlowScenario(name)`: The presets (fresh copy per call).
- `skill`, `synced`, `projectSkill`, `managedSkill`, `plugin`, `session`, `toolUse`, `slash`, `prompt`, `usage`, `composeScenario`: Write and combine `ScenarioSpec`s.
- `childEnv(home)`: `process.env` without `CLAUDE_*`, `XDG_*`, `KEEPRATE_*`, plus `home.env`.
- `CANARIES`, `CANARY`, `findCanaries(text)`: Planted fake secrets (SR-03, SR-04). Case-insensitive; also matches JSON-escaped and URL-encoded forms. Decode receipt fragments first.
- `makeTranscriptFile(path, { sizeBytes, skillMix, now?, seed?, cwd?, days? })`: Streamed, seeded generator for the 200 MB benchmark (about 5 s). Returns `usesByName`, `totalUses`, `activeDays`, `oldest`, `newest`, `bytes`, `lines`. All events are inside the window. Slash uses count only if the name is installed.
- `snapshotTree(dir)`, `diffTrees(before, after)`: SR-05. Links are recorded, never followed; directories and links only show creation, removal or retargeting.
- `encodeProjectDir`, `timeAt`, `fitText`, `defaultDescription`, `padDescription`: Helpers.

`ClaudeHome`: `home`, `cfgDir`, `configDirs` (pass each as `--config-dir` when there are several),
`claudeJsonPath`, `cwd`, `projects`, `managedDir`, `now`, `env`, `expected`, `canaries` (those planted in this
home), `scenario`, `slow`, `cleanup()`.

## Rules core must follow with these fixtures

1. **Birthtime is unreliable.** It cannot be set, so it is the real creation time, later than the fixed `now`.
   `mtime` is set to the intended install time. Core must fall back to mtime whenever birthtime is later than
   mtime (which also happens for real copied or unpacked files), or its test adapter must report no birthtime.
2. **`managedDir` is a test-only hook.** Core honours it only when passed through its injected options. It must
   not read `KEEPRATE_TEST_MANAGED_DIR` itself. The env var (always set) lets a subprocess harness forward the
   value. Managed skills live at `<managedDir>/.claude/skills/<name>/SKILL.md`. Passing it in every test keeps
   the host machine's real managed settings out.
3. Pass `home.now` as the clock. Screenshots of the `demo` home with the real CLI need
   `makeClaudeHome('demo', { now: new Date() })`.

## How `expected` is defined

The top level describes the **default run**: config dirs plus the current project's skills.
`expected.allProjects` is the same report with `--all-projects`.

- `installed`: Discovered skills whose effective override is not `off`. Includes shadowed duplicates. Marketplace clones, nested `SKILL.md` files, broken or looping links, unlinked lock entries, plugins with no cache and plugins set to `false` in `enabledPlugins` (same precedence as overrides) are not discovered; `disabledPlugins` counts the last kind.
- `eligible`: Installed with `installedAt <= now - 14d`. `installedAt` = plugin `installedAt`, else lock `installedAt`, else mtime.
- `used`: Eligible and (`skillUsage.lastUsedAt` in the 30-day window, or at least one transcript invocation in it). A too-new skill never counts, however much it is used.
- `unused`, `tooNew`, `disabled`: `eligible - used`; installed and not eligible; override `off`.
- `*InvokeNames`: Sorted; a duplicated name appears once per skill. Plugin skills are `<plugin>:<skill>`.
- `tokensWasted`: Sum over unused skills of spec 4.12: `ceil((len(name) + min(len(description + " " + when_to_use), 1536) + 24) / 4)`; 0 for `disable-model-invocation` or `user-invocable-only`; `ceil((len(name) + 24) / 4)` for `name-only`. `len(name)` is the skill name, not the invoke name. `null` = not well defined (shadowed duplicates, hostile names): do not assert. Generated descriptions are padded so a kept trailing newline does not change the result.
- `archetype`, `band`: Spec 4.11 applied to the counts above.
- `sources`: 1 `skillUsage` key present; 2 a transcript file that is not skipped (mtime >= `now - 35d`); 4 `installed_plugins.json` present (`known_marketplaces.json` alone does not count); 8 skills.sh lock present.
- `observedDays`, `observedBucket`: `min(30, floor(max(span of in-window line timestamps, age of the oldest skillUsage.lastUsedAt)))`. Assert the bucket. Presets stay clear of bucket edges.
- `activeDays`, `activeBucket`: Distinct UTC dates of in-window transcript lines (any type); if there are none, of in-window `skillUsage.lastUsedAt`.
- `noData`: Nothing to read: CLI exit code 3.
- `warnings` / `optionalWarnings`: Doctor codes that must / may appear: `duplicate-invoke-name`, `broken-symlink`, `symlink-loop`, `line-too-long`, `permission-denied`, `truncated-line`, `malformed-line`.
- `notInstalled`: Names that must not be listed as skills.
- `forbiddenOutput`: Substrings that must not appear in terminal or JSON output (run with `NO_COLOR`).
- `htmlMustEscape`: Substrings that may appear in HTML output only escaped.
- `symlinksSupported`, `permissionDeniedSupported`: Platform flags; see below.

Per skill (`expected.skills[]`): `invokeName`, `name`, `folder`, `scope`, `path`, `description` (trimmed),
`whenToUse`, `disableModelInvocation`, `override`, `installedAt`, `installedAtSource`, `eligible`, `status`,
`used` (raw in-window signal, false when `shadowed`), `usesWindow` (transcript invocations; `null` without
transcripts), `lifetimeCount` (`usageCount`), `lastUsedAt` (max of `skillUsage.lastUsedAt` and the newest
in-window invocation), `tokensEstimate`, `fingerprint` (spec 4.3; `null` for hostile or invalid text).

### Choices made where the spec is silent

- Synced skills are invoked by `name`. Precedence for a shared name is managed > personal > synced > project.
- `skillOverrides` precedence is `.claude/settings.local.json` > `.claude/settings.json` > `$CFG/settings.json`
  (project files are those of `cwd`). Overrides do not apply to plugin skills.
- A command tag inside a `tool_result` block or assistant text is not a user invocation.
- `attributionSkill` on assistant lines is ignored.
- A line without a parseable `timestamp` cannot be in the window, so it counts for nothing.
- A plugin's marketplace clone is a second copy of its skills and must not be counted.

## Presets

| Name                                                         | What it checks                                                                                    |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| `empty`                                                      | No Claude data (`noData`)                                                                         |
| `no-claude-json`, `claude-json-without-skillUsage`           | Missing file or key; nested and string `skillUsage` decoys                                        |
| `skillUsage-only`, `skillusage-fallbacks`                    | No transcripts; observed and active from `lastUsedAt`                                             |
| `transcripts-only`                                           | Old files and old events ignored                                                                  |
| `both-sources-merge`                                         | OR of the two sources                                                                             |
| `plugin-namespaced-usage`                                    | `plugin:skill`, missing cache, clones, plugin `installedAt` over mtime                            |
| `subagent-invocations`                                       | `<session>/subagents/agent-*.jsonl`                                                               |
| `slash-commands-incl-builtins`                               | Built-ins, array content, mentions that are not invocations                                       |
| `skillssh-symlinked-with-lock`                               | Linked folders, lock `installedAt`, unlinked lock entry                                           |
| `broken-symlink`                                             | Broken links, and a link to a secrets folder with no `SKILL.md` (SR-06)                           |
| `symlink-loop`                                               | Mutual loop and a link back to the skills root (SR-06)                                            |
| `synced-skills`                                              | Flat and bucketed layouts, marker file, nested `SKILL.md`                                         |
| `project-skills`                                             | Default run against `--all-projects`; a `cwd` that no longer exists                               |
| `claude-config-dir-override`                                 | `CLAUDE_CONFIG_DIR`; decoys in `~/.claude`                                                        |
| `two-profiles-merge`                                         | Two config dirs; a shared linked skill counted once                                               |
| `malformed-lines`, `truncated-last-line`                     | Bad JSON, odd shapes, cut-off tail                                                                |
| `crlf`, `bom`, `invalid-utf8`                                | Encodings                                                                                         |
| `huge-line` (slow)                                           | A 17 MiB line is skipped                                                                          |
| `many-skills-300`                                            | Scale                                                                                             |
| `duplicate-invoke-names`                                     | Precedence and warning                                                                            |
| `frontmatter-variants`                                       | YAML subset (matches the `yaml` package)                                                          |
| `hostile-names`, `injection-descriptions`                    | ANSI, bidi, zero-width, XSS, prompt injection                                                     |
| `permission-denied-dir`                                      | POSIX `chmod 000`                                                                                 |
| `windows-style-paths`                                        | Windows `cwd` strings in transcripts                                                              |
| `too-new-skill`                                              | Installed 3 days ago                                                                              |
| `privacy-canaries`                                           | Every canary, everywhere (cwd name included); settings decoys                                     |
| `skill-overrides`, `disable-model-invocation`, `when-to-use` | Token and counting exceptions, 1536 cap                                                           |
| `managed-skills`                                             | Enterprise skills                                                                                 |
| `marketplace-clones-not-installed`                           | Clones only                                                                                       |
| `disabled-plugin`                                            | `enabledPlugins`: one plugin off, one re-enabled by local settings                                |
| `demo`                                                       | Spec 6.2 numbers: 34 installed, 28 eligible, 6 used, 22 unused (2,100 tokens), 6 too new, hoarder |

## ScenarioSpec

See `src/types.ts` for every field. The main ones: `skills` (`scope`, `installedDaysAgo`, `mtimeDaysAgo`,
`bucketed`, `project`, `profile`, `skillsSh`, `raw`, `denied`), `plugins`, `clones`, `links`, `skillUsage`
(`{ count, daysAgo }`), `usageDecoys`, `overrides`, `sessions` (`events`, `project`, `cwdRaw`, `profile`,
`truncatedTail`, `fileDaysAgo`), `configDirOverride`, `bom`, `crlf`, `bare`, `expect`.

"Days ago" means UTC calendar days before `now`, so dates are stable for any `now`. Use ages of 10 or less, or
20 or more, around the 14-day eligibility line, and 29 or less, or 32 or more, around the 30-day window.

```ts
const spec = composeScenario(
  { skills: [skill('tidy-commits')], sessions: [session([toolUse('tidy-commits', 2)])] },
  { plugins: [plugin('paperwork', 'kettle-market', ['pdf-wizard'])] },
);
```

`expected` is derived from the spec automatically.

## Platform notes

- **Windows links:** directory links are junctions and need no privileges. If linking fails, folders are
  copied, counts stay the same, `symlinksSupported` is `false` and link warnings are not expected. File
  symlinks are never created.
- **Windows permissions / root:** `permissionDeniedSupported` is `false`; the "denied" items are readable and
  counted, and `expected` reflects that.
- Test runs skip slow scenarios unless `TESTKIT_SLOW=1`.
