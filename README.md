# KeepRate

[![npm](https://img.shields.io/npm/v/keeprate-cli)](https://www.npmjs.com/package/keeprate-cli)
[![CI](https://github.com/Aditya-tec/keep-rate/actions/workflows/ci.yml/badge.svg)](https://github.com/Aditya-tec/keep-rate/actions/workflows/ci.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/Aditya-tec/keep-rate/badge)](https://scorecard.dev/viewer/?uri=github.com/Aditya-tec/keep-rate)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Stars lie. Keep rate doesn't.**

See which of your installed Claude Code skills you actually use, what the unused ones cost in context, and how
your setup compares with everyone else's.

> Pre-release: the npm package and website are not published yet.

```sh
npx keeprate-cli
```

The package is `keeprate-cli`. Do not run `npx keeprate`: that npm name belongs to an unrelated project.

## Privacy

> **KeepRate's default command makes zero network requests.** Your transcripts, prompts, code, file paths, project names and private skill names never leave your computer.
> If you choose `keeprate share`, you first see the exact anonymous snapshot that would be sent: public skill IDs from our catalog, whether you used each one in the last 30 days, rounded usage counts, and how many skills you have installed and used. We don't store IP addresses. From your IP we keep only a scrambled 16-bit "network bucket" (one of 65,536 values, re-keyed every quarter) that helps us spot fake-vote floods; it can't identify you or your network. You can see what we store with `keeprate whoami --remote` and delete it any time with `keeprate forget`.
> Our host, Cloudflare, processes IP addresses to deliver traffic and block attacks, under its own privacy policy. KeepRate does not store them.

With `npx` those commands are `npx keeprate-cli share`, `npx keeprate-cli whoami --remote` and
`npx keeprate-cli forget`. Details: [docs/PRIVACY.md](docs/PRIVACY.md).

## How it works

- **Reads locally, changes nothing.** It reads your skill folders, Claude Code's skill usage counters and recent
  transcripts, and never writes to `~/.claude`.
- **Prints a report and a Skill Receipt link.** Used skills, unused skills with their estimated tokens per turn,
  and your archetype. The receipt's data sits in the URL fragment, which is never sent to a server.
- **Sharing is opt-in.** `share` matches your skills against a signed public catalog on your machine, shows you
  the exact payload, and sends it only after you say yes. Private skills are never named.
- **Ranks by real use.** The leaderboard orders skills by the lower bound of a 95% confidence interval on keep
  rate, and only once enough contributors on enough networks have had them for 14 days
  ([methodology](docs/METHODOLOGY.md)).
- **Static and signed.** Pages and badges are static files, data files are signed with Ed25519, and the CLI has
  zero runtime dependencies.

## Commands

| Command | What it does |
|---|---|
| `npx keeprate-cli` | Local report and receipt link. No network. |
| `npx keeprate-cli share` | Shows the payload, asks, then contributes it. `--dry-run` only shows it. |
| `npx keeprate-cli whoami --remote` | What the server stores for you. |
| `npx keeprate-cli forget` | Deletes it. |
| `npx keeprate-cli doctor --redacted` | A structure-only report that is safe to paste into an issue. |
| `npx keeprate-cli privacy` | The promise and data inventory. |

Requires Node.js 20.11 or newer.

## Paranoid mode (Deno)

[Deno](https://deno.com)'s permission system limits what the CLI can touch at all: it reads only the folders you
name, and without `--allow-net` it cannot make a network request. CI runs the first command below against a
fictional setup (Linux, Deno 2.9).

```sh
# local report: no network, no writes
deno run --allow-read=$HOME/.claude,$HOME/.claude.json,$HOME/.agents,$HOME/.local/share/skills,./.claude \
  --allow-env=HOME,USERPROFILE,APPDATA,LOCALAPPDATA,XDG_CONFIG_HOME,XDG_CACHE_HOME,XDG_DATA_HOME,CLAUDE_CONFIG_DIR,CLAUDE_CODE_PLUGIN_CACHE_DIR,NO_COLOR,FORCE_COLOR \
  npm:keeprate-cli@1.0.0

# share: may also write KeepRate's own two folders, and reach only our two hosts
deno run \
  --allow-read=$HOME/.claude,$HOME/.claude.json,$HOME/.agents,$HOME/.local/share/skills,./.claude,$HOME/.config/keeprate,$HOME/.cache/keeprate \
  --allow-env=HOME,USERPROFILE,APPDATA,LOCALAPPDATA,XDG_CONFIG_HOME,XDG_CACHE_HOME,XDG_DATA_HOME,CLAUDE_CONFIG_DIR,CLAUDE_CODE_PLUGIN_CACHE_DIR,NO_COLOR,FORCE_COLOR \
  --allow-write=$HOME/.config/keeprate,$HOME/.cache/keeprate \
  --allow-net=keeprate-app.pages.dev,keeprate-api.<CF_SUBDOMAIN>.workers.dev \
  npm:keeprate-cli@1.0.0 share
```

The API host is completed at the first release.

- Deno itself downloads the package from npm the first time; the permissions apply to KeepRate once it runs.
- Whatever is not allowed counts as "not there". If you use `CLAUDE_CONFIG_DIR` or managed (enterprise)
  skills, add that folder or `/etc/claude-code` to `--allow-read`.
- On Windows, KeepRate's own folders (the `--allow-write` paths) are `%APPDATA%\keeprate` and
  `%LOCALAPPDATA%\keeprate`.

## Use it inside Claude Code

As a plugin:

```text
/plugin marketplace add Aditya-tec/keep-rate
/plugin install keeprate@keeprate
/keeprate:check
```

Or as a standalone skill:

```sh
npx skills add Aditya-tec/keep-rate --skill keeprate
```

then `/keeprate`.

The skill sets `disable-model-invocation: true`, so its description stays out of Claude's context: it costs no
listing tokens and runs only when you ask.

It is pre-approved for exactly three commands: installing one pinned CLI version with npm into `~/.keeprate/npx`
(from `registry.npmjs.org`, no install scripts), printing the report, and previewing a share. It does not use
`npx`, so files in the project you are working in cannot choose what runs. It is never allowed to share without
your confirmation and a permission prompt. Delete `~/.keeprate` to remove the installed copy.

## Add the badge to your skill

```markdown
![keep rate](https://keeprate-app.pages.dev/badge/<slug>.svg)
```

Find your slug at <https://keeprate-app.pages.dev/badges/>. A badge exists once 5 contributors have the skill
installed; a percentage appears at 25.

## More

[Methodology](docs/METHODOLOGY.md) · [Architecture](docs/ARCHITECTURE.md) · [Threat model](docs/THREAT_MODEL.md) ·
[Security](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [Code of conduct](CODE_OF_CONDUCT.md)

Code: [MIT](LICENSE). Published aggregate data: CC BY 4.0.

KeepRate is an independent open-source project and is not affiliated with or endorsed by Anthropic. "Claude" and
"Claude Code" are trademarks of their owner.
