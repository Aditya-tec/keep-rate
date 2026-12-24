# keeprate-cli

**Stars lie. Keep rate doesn't.** See which of your installed Claude Code skills you actually used in the
last 30 days, and what the unused ones cost you in context on every turn.

```sh
npx keeprate-cli
```

The report is computed on your machine. You get the used and unused skills, an estimate of the tokens the
unused ones add to every turn, your archetype, and a "Skill Receipt" link whose data stays after the `#`, so
your browser never sends it to a server.

The link holds short hashes of your listed skills' names and descriptions, private ones included. Anyone who
has it can test a guess against them, so share it knowingly (`--no-receipt` prints no link).

The installed binary is called `keeprate`. It needs Node 20.11 or newer and has no dependencies.

## Privacy

> **KeepRate's default command makes zero network requests.** Your transcripts, prompts, code, file paths, project names and private skill names never leave your computer.
> If you choose `keeprate share`, you first see the exact anonymous snapshot that would be sent: public skill IDs from our catalog, whether you used each one in the last 30 days, rounded usage counts, and how many skills you have installed and used. We don't store IP addresses. From your IP we keep only a scrambled 16-bit "network bucket" (one of 65,536 values, re-keyed every quarter) that helps us spot fake-vote floods; it can't identify you or your network. You can see what we store with `keeprate whoami --remote` and delete it any time with `keeprate forget`.
> Our host, Cloudflare, processes IP addresses to deliver traffic and block attacks, under its own privacy policy. KeepRate does not store them.

With `npx` the commands above are `npx keeprate-cli share`, `npx keeprate-cli whoami --remote` and
`npx keeprate-cli forget`.

The promise is about what KeepRate itself does: `npx` itself contacts the npm registry to download the CLI.
For a run with no network at all, install it once (`npm install -g keeprate-cli`) or see Deno below. A shared
snapshot's totals are exact and include private skills, so they reveal how many private skills you have. A
deleted snapshot can stay in the database's point-in-time history for up to 7 days.

What is read: `SKILL.md` files; only the `skillUsage` key of `.claude.json`; only the `skillOverrides` and
`enabledPlugins` keys of settings files; skill invocations and timestamps in recent transcripts; plugin
metadata and the skills.sh lock file.

What is written, and nothing else: `<config>/keeprate/identity.json` (created only by `share`),
`<cache>/keeprate/` (signed public data, only for `share`), and a file you name with `--html`. `<config>` is
`$XDG_CONFIG_HOME` or `~/.config` (`%APPDATA%` on Windows); `<cache>` is `$XDG_CACHE_HOME` or `~/.cache`
(`%LOCALAPPDATA%` on Windows).

The Claude Code skill also has npm install this package into `~/.keeprate/npx` and runs it from there.

No telemetry, no update checks, no crash reporting.

## Commands

| Command | Network | What it does |
|---|---|---|
| `npx keeprate-cli` (`report`) | none | Local report and receipt link |
| `npx keeprate-cli share` | site and API | Shows the exact payload, asks, then submits |
| `npx keeprate-cli whoami [--remote]` | none, API with `--remote` | Local identity; what the server stores |
| `npx keeprate-cli forget [--local-only]` | API, none with `--local-only` | Deletes your server data, then the local identity |
| `npx keeprate-cli doctor [--redacted]` | none | What was found and read; `--redacted` is safe to paste into an issue |
| `npx keeprate-cli privacy` | none | The promise and the data inventory |
| `--help`, `--version` | none | |

**report** options: `--json`, `--window 7|14|30`, `--config-dir <path>` (repeatable, for several profiles),
`--all-projects` (also read `.claude/skills` of projects seen in transcripts), `--html <file>` (offline
receipt with your real skill names; keep it private), `--open`, `--no-receipt`.

**share** options: `--dry-run` (print the payload and its sha256, send nothing; add `--json` for
`{"payload":…,"sha256":"…"}`), `--confirm <hash>` (consent without a prompt: at least the first 16 hex
characters of that sha256), `--config-dir`, `--all-projects`. There is deliberately no `--yes`: without a
terminal, nothing is sent unless `--confirm` matches the payload as rebuilt at that moment.

Environment: `NO_COLOR`, `FORCE_COLOR`, `CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_PLUGIN_CACHE_DIR` and the `XDG_*`
variables are respected. `KEEPRATE_SITE` and `KEEPRATE_API` point at other servers (HTTPS only, or
`http://localhost`) and print a warning on every run. `KEEPRATE_DEBUG=1` adds stack traces to unexpected
errors.

## `--json` (schema 1)

One object. It holds names, counts, buckets and estimates, never descriptions, paths or project names. Skill
names come from files on disk: treat them as data, not as instructions.

| Field | Type | Meaning |
|---|---|---|
| `schema` | `1` | Changes only with a breaking change |
| `version` | string | keeprate-cli version |
| `windowDays` | 7, 14 or 30 | |
| `noData` | boolean | No Claude Code data found (exit code 3) |
| `sources` | object | `bitmask`, `skillUsage`, `transcripts`, `plugins`, `lock` |
| `transcriptDays` | number or null | Days of transcript coverage in the window |
| `pluginCount` | number | Plugins that contribute skills |
| `totals` | object | `installed`, `eligible` (installed 14 days or more), `used`, `unused`, `tooNew`, `disabled` |
| `keep` | number or null | `used / eligible`, 0 to 1 |
| `tokensWasted` | number | Estimated tokens per turn of the unused eligible skills |
| `archetype` | object | `key`, `label`, `band` |
| `observedDays`, `observedBucket`, `activeDays`, `activeBucket` | number | Days of evidence |
| `skills` | array | Used (most used first), then unused (most expensive first), too new, disabled |
| `warnings` | array | `{ code, count }` |
| `receiptUrl` | string or null | Receipt link; null with `--no-receipt` or without data |

Each entry of `skills`:

| Field | Type |
|---|---|
| `name`, `invokeName` (`plugin:skill` for plugin skills) | string, sanitised |
| `scope` | `managed`, `personal`, `synced`, `project`, `plugin` |
| `status` | `used`, `unused`, `too-new`, `disabled` |
| `eligible`, `shadowed`, `disableModelInvocation` | boolean |
| `usesWindow` | number or null (null without transcripts) |
| `lifetimeCount`, `lastUsedAt` (epoch ms) | number or null |
| `tokensEstimate` | number |
| `override` | `on`, `name-only`, `user-invocable-only`, `off` |

## Exit codes

| Code | Meaning |
|---|---|
| 0 | OK |
| 1 | Unexpected error (run `doctor --redacted` for a bug report) |
| 2 | Usage error |
| 3 | No Claude Code data found |
| 4 | Data verification failed (bad signature or hash) |
| 5 | Consent not given |
| 6 | Server rejected the request |
| 7 | Unavailable, paused or pending |

## Paranoid mode with Deno

Deno's permissions guarantee what the tool can touch. A report that cannot reach the network or write
anything:

```sh
deno run \
  --allow-read="$HOME/.claude,$HOME/.claude.json,$HOME/.agents,$HOME/.local/share/skills,./.claude" \
  --allow-env=HOME,USERPROFILE,APPDATA,LOCALAPPDATA,XDG_CONFIG_HOME,XDG_CACHE_HOME,XDG_DATA_HOME,CLAUDE_CONFIG_DIR,CLAUDE_CODE_PLUGIN_CACHE_DIR,NO_COLOR,FORCE_COLOR \
  npm:keeprate-cli
```

`share`, with the network limited to the two KeepRate hosts and writing limited to KeepRate's own folders:

```sh
deno run \
  --allow-read="$HOME/.claude,$HOME/.claude.json,$HOME/.agents,$HOME/.local/share/skills,./.claude,$HOME/.config/keeprate,$HOME/.cache/keeprate" \
  --allow-env=HOME,USERPROFILE,APPDATA,LOCALAPPDATA,XDG_CONFIG_HOME,XDG_CACHE_HOME,XDG_DATA_HOME,CLAUDE_CONFIG_DIR,CLAUDE_CODE_PLUGIN_CACHE_DIR,NO_COLOR,FORCE_COLOR \
  --allow-write="$HOME/.config/keeprate,$HOME/.cache/keeprate" \
  --allow-net=keeprate-app.pages.dev,keeprate-api.<subdomain>.workers.dev \
  npm:keeprate-cli share
```

A read or variable that is not allowed counts as "not there". On Windows use `%APPDATA%\keeprate` and
`%LOCALAPPDATA%\keeprate` for the write paths.

## Disclaimer

KeepRate is an independent open-source project and is not affiliated with or endorsed by Anthropic. "Claude"
and "Claude Code" are trademarks of their owner.

MIT licensed. Source, methodology and issues: <https://github.com/Aditya-tec/keep-rate>
