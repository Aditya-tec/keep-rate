# Privacy

Applies to the KeepRate CLI, Claude Code skill, website and API. Not affiliated with Anthropic.

## The promise

> **KeepRate's default command makes zero network requests.** Your transcripts, prompts, code, file paths, project names and private skill names never leave your computer.
> If you choose `keeprate share`, you first see the exact anonymous snapshot that would be sent: public skill IDs from our catalog, whether you used each one in the last 30 days, rounded usage counts, and how many skills you have installed and used. We don't store IP addresses. From your IP we keep only a scrambled 16-bit "network bucket" (one of 65,536 values, re-keyed every quarter) that helps us spot fake-vote floods; it can't identify you or your network. You can see what we store with `keeprate whoami --remote` and delete it any time with `keeprate forget`.
> Our host, Cloudflare, processes IP addresses to deliver traffic and block attacks, under its own privacy policy. KeepRate does not store them.

The binary is called `keeprate`. With `npx` the commands above are `npx keeprate-cli share`,
`npx keeprate-cli whoami --remote` and `npx keeprate-cli forget`.

The promise is about what KeepRate itself does. `npx` itself contacts the npm registry to download the CLI,
before KeepRate runs. For a run with no network at all, install it once (`npm install -g keeprate-cli`) and run
`keeprate`, or use a copy Deno has cached (`--cached-only`, no `--allow-net`).

The Claude Code skill does not use `npx`: it has npm install the pinned version into `~/.keeprate/npx`, which
contacts the npm registry, and runs that copy with `node`.

## What the CLI reads on your machine

Read only. Nothing under `~/.claude` or in your projects is ever changed.

| Source | What is used |
|---|---|
| Skill folders (`SKILL.md`) | Name, description and `when_to_use`, to build the inventory, fingerprints and token estimates. Descriptions are never printed or sent. |
| `.claude.json` | Only the `skillUsage` key (use counts and last-used times). |
| Claude Code settings files | Only the `skillOverrides` and `enabledPlugins` keys (ADR-019); `enabledPlugins` is used only to skip disabled plugins and is never shown or sent. |
| Transcripts from the last weeks | Only skill invocations, timestamps and which days had activity. In memory, never copied. |
| Plugin metadata and the skills.sh lock file | Which repository a skill was installed from, and when. |

## What the CLI writes

Only these, plus a file you name with `--html`:

- `<config>/keeprate/identity.json` (created only by `share`, permissions 0600 where the system supports them)
- `<cache>/keeprate/` with the signed public data: `manifest.json`, `manifest.json.sig`, `catalog.json`,
  `config.json`

`<config>` is `$XDG_CONFIG_HOME` or `~/.config` (`%APPDATA%` on Windows). `<cache>` is `$XDG_CACHE_HOME` or
`~/.cache` (`%LOCALAPPDATA%` on Windows).

## Which commands use the network

| Command | Network |
|---|---|
| `keeprate`, `report`, `doctor`, `privacy`, `whoami`, `forget --local-only` | none |
| `share` | downloads public data from the site, then sends the snapshot to the API |
| `whoami --remote`, `forget` | the API |

There is no telemetry, update check or crash reporting.

## Browser mode (`/try/`)

The website can make the same report without installing anything. You choose your `~/.claude` folder and,
optionally, `~/.claude.json`, `~/.agents` (needed for skills.sh skills, because browsers do not follow links)
or only its `.skill-lock.json`.

Skills found only in `~/.agents` appear in the report marked "from ~/.agents (not confirmed in Claude Code)".
They are **not** part of what is shared unless you tick "These ~/.agents skills are also installed in Claude
Code" on the consent screen. The receipt link is made from the report, so it includes them.

- **Nothing is uploaded.** The files are read by a Web Worker in your browser, and that worker is served with a
  security policy under which it can load and contact nothing. No request at all is made while your files are read; you
  can watch this in the developer tools. Your browser may call choosing a folder an "upload": it only gives the
  page access.
- **What is read** is what the CLI reads (the table above), from the chosen files only. Project skills and
  managed skills are not seen. Nothing is written to your files and they are not kept: closing the page forgets
  them.
- **Sharing** is optional and works like `share`: the page downloads and verifies the signed public data, shows
  you the whole payload and its sha256, and sends exactly those bytes only when you press the button. The
  client name is `web/<version>`. The server keeps the same data as below.
- **What the page keeps** in this browser's `localStorage`, only once you use the share step:
  `keeprate.try.newest-data` (the date of the newest signed data accepted, so that older data is refused),
  `keeprate.try.deletions` (how often delete was asked for, so that a send waiting in another tab is dropped) and
  `keeprate.try.identity` (your delete key, the date it was made and your contributor number). Any script on the
  site's origin and anyone using the same browser profile can read the key, which allows reading and deleting that
  one snapshot. It is removed when you delete your data or clear the site's data. The page shows the key until
  you confirm that you saved it; with a saved key you can see or delete the snapshot from any browser.
- Sharing from both the CLI and the browser on one computer stores two snapshots. Use one of them.

## What `share` sends

You see the whole payload before anything is sent. It contains:

- the payload version and client name and version;
- the window (30 days), and rounded buckets for days of evidence and active days;
- which data sources were found (a number);
- totals: skills installed, eligible and used. These are exact and **include private skills**, so they reveal
  how many private skills you have (the totals minus the listed skills), though never their names;
- a rounded count of private or unknown skills, **with no names** (the exact number still follows from the totals);
- for each public catalog skill: its catalog ID, whether it was used, a rounded use-count bucket, whether it
  has been installed at least 14 days, and how it was matched.

The request also carries your install secret in an `Authorization` header, so that only you can read or
delete the snapshot, and a small proof of work.

## What the server keeps

| Data | Where | Retention | Purpose |
|---|---|---|---|
| Local analysis | Your machine's memory only | While the command runs | The report |
| Identity secret | Your config directory | Until `forget` | Updating or deleting your own snapshot |
| Snapshot: the payload fields above, `net_bucket`, contributor number, first and last update day, the minute of the last update (`updated_minute`, to throttle), client major.minor version, a hash of the skill set, and a peppered hash of your install secret | Cloudflare D1 | Latest only; deleted after 120 days without a new `share`, or on `forget` | Aggregates |
| Aggregates (only for skills with at least 25 contributors) | Website and the `data` branch | Indefinitely, CC BY 4.0 | Leaderboard and open data |
| Moderation log | The `data` branch | Indefinitely | Transparency |

The server never stores your IP address, your secret, names of private skills, or anything from your
transcripts. Request logging is off, including Cloudflare's Workers invocation logs. Rate limiting uses a keyed
hash of the IP address that is not written to the database.

Database backups and point-in-time recovery can hold a deleted snapshot for a while: D1's history (Time
Travel) keeps it for up to 7 days, and encrypted weekly backups (when enabled) are kept 30 days.

## The website

- No analytics, cookies, third-party JavaScript or third-party fonts; fonts are served by the site itself.
- A receipt link carries its data after `#`. Browsers never send that part to any server.
- That data includes short hashes of your listed skills' names and descriptions, private ones included, so
  anyone who has the link can test a guess against them: share it knowingly. To name the public skills, the
  receipt page downloads small name files chosen by the first two characters of each hash, so the host can see
  those two characters.
- A public share link (`/c/…?i=…`) carries only whole numbers, never names. Unlike the fragment, the numbers
  are part of the request to the host when someone opens it.
- Cloudflare processes visitors' IP addresses to deliver the site and block attacks.

## Your rights

- **Access:** `whoami --remote` returns exactly what is stored.
- **Erasure:** `forget` deletes the server copy, then the local identity.
- **Objection:** do not run `share`. Everything else works without it.

If you lose the identity file, the old snapshot can no longer be updated or deleted by you; it expires after
120 days.

## Skill authors

Catalog entries come from public repositories. To opt out, open an issue; the repository is added to
`catalog/blocklist.yaml` and removed within 72 hours.

## Terms

The code is MIT licensed. Published aggregate data is CC BY 4.0. Everything is provided without warranty.
KeepRate is non-commercial and is not affiliated with or endorsed by Anthropic. It aims for data minimisation,
purpose limitation, limited retention and user rights in the spirit of GDPR and India's DPDP Act, and does not
claim formal compliance or certification.

## Contact

[GitHub issues](https://github.com/Aditya-tec/keep-rate/issues) (public), or
[private vulnerability reporting](https://github.com/Aditya-tec/keep-rate/security/advisories/new) for anything
sensitive.
