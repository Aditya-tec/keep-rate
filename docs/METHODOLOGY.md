# Methodology

Version 2. Constants are defined in `packages/protocol` and the aggregation is open source in `jobs/`.

## 1. What "keep rate" means

**Keep rate is the share of eligible installs that used a skill at least once in the last 30 days.**

```
keep rate(skill) = kept / n
```

- `n`: counted contributors who have had the skill installed for at least 14 days.
- `kept`: how many of those used it at least once in the 30-day window.

A skill counts as **used** if Claude Code's usage counter shows a last use inside the window, or a transcript
inside the window shows Claude or the user invoking it.

Your own report uses the same idea across your skills: `your keep rate = used / eligible`.

Keep rate measures habit, not quality.

## 2. Who is counted

A contributor's latest snapshot counts when all of these hold:

| Rule | Value |
|---|---|
| Active days in the window | 5 or more |
| Days of usage evidence | 14 or more |
| Snapshot refreshed | within the last 45 days |
| Probation: first seen | at least 2 UTC days ago (24 to 48 hours) |
| Skill eligibility | installed 14 days or more |

- **One snapshot per install.** A new `share` replaces the old one.
- **Dedupe.** Snapshots with an identical set of skills from the same network bucket count once. This also
  merges colleagues with identical setups on one network: a deliberate undercount.
- **Only public catalog skills** get per-skill numbers. Private and unknown skills are counted in totals, never
  named.
- Skills turned `"off"` in `skillOverrides` are reported as disabled and left out of every number.

## 3. Thresholds and confidence intervals

| What | Shown when |
|---|---|
| Keep rate and interval | `n` ≥ 25 from at least 10 network buckets |
| Rank ("Most kept", "Most starred", "Stars vs kept") | `n` ≥ 50 from at least 20 network buckets |
| "Unlocking n/25" (counts only, no rate) | `n` from 5 to 24 |
| A badge file | `n` ≥ 5 from at least 3 network buckets (and then kept, so links don't break) |
| "Under review" instead of a number | only when a moderator has flagged the skill |
| Setup distribution and percentiles | 200 or more eligible installs; bins with fewer than 5 are merged |

`n` here is the count after the limits in section 4, so it can be lower than the number of people who
shared. A skill that is published but not yet ranked shows its rate and interval on its own page and badge, and
is listed after the ranked skills without a rank.

Each published rate has a 95% Wilson score interval, with `z = 1.96` and `p = kept / n`:

```
center = (p + z²/(2n)) / (1 + z²/n)
margin = z·sqrt(p(1−p)/n + z²/(4n²)) / (1 + z²/n)
lower  = max(0, center − margin)
upper  = min(1, center + margin)
```

**Ranking.** "Most kept" sorts by the lower bound, then by `n`. A small sample has a wide interval, so it
needs a higher observed rate to rank equally.

> Ranked by the lower bound of a 95% confidence interval. A keep rate is published once at least 25 contributors
> from 10+ networks have had a skill installed for 14+ days, and the skill is ranked from 50 contributors on 20+
> networks. Low keep rate ≠ bad skill: some skills are situational. This measures habit, not quality.

Other figures:

- **Stars vs kept:** `rank by stars − rank by keep rate`, among ranked skills.
- **Heavy use %:** among keepers, the share who used the skill 10 or more times in the window.
- **Distribution:** installed-skill counts in bins 0–1, 2–3, 4–5, 6–9, 10–14, 15–19, 20–29, 30–49 and 50+;
  personal keep rate in deciles for installs with at least 3 eligible skills.

Badge files are the one thing that could outgrow free hosting. At most 200 new badges are created per run, and
if the site would pass 15,000 files the newest badges are left out until there is room.

## 4. Anti-manipulation, and its limits

The rule: **nothing automatic removes a published number or marks a skill.** Automatic controls can only hold
installs back. A person decides everything else.

| Control | What it does |
|---|---|
| Proof of work | Each submission costs a short computation, bound to that install and body |
| Rate limit, throttle and budget | Per address; one update per install per 10 minutes; a global hourly limit on new installs |
| Probation | New installs don't count for 24 to 48 hours |
| Activity filter and thresholds | A fake install needs plausible activity, and a number needs 25 counted installs on 10 networks |
| Network bucket | 16 bits of a keyed hash of the IP prefix, re-keyed quarterly: a diversity signal only |
| Per-network cap | One bucket counts for at most `max(2, ceil(m / 20))` installs of a skill, where `m` adds up every bucket's installs, each only up to 2; its keepers count in proportion. A flood from one network cannot raise its own cap |
| Burst hold-back | When over 60% of a skill's installs are under 7 days old, and at least 20 are, the new ones wait. A skill that was already published keeps showing at least its last published sample meanwhile |
| Review list | A bucket with over 30% of a skill's installs, a burst, or 20 or more identical setups of 8 or more skills on at most two networks or one day (unless the set is just one plugin or repository). It changes nothing by itself |
| Moderation | Flags ("Under review"), exclusions of a skill, a setup or a network bucket in one quarter, all logged publicly in `moderation-log.md` |

Because of the cap, a skill needs at least 13 networks to reach 25 counted installs when its installs are few.

**Which repository a skill belongs to.** An installed plugin or a lock file names a repository, and the install
is counted for the skill in that repository. Copies of a skill are listed separately. Only a skill recognised by
its name and description alone is assigned to one "canonical" copy: an author's repository first, then one
listed by hand, then one named by a listed marketplace, then the copy seen first, then the most starred. The
repository's age is not used, and the choice is kept from crawl to crawl. Aggregator lists never get their own
entry.

**What manipulation costs.** Less than you might hope. Data is self-reported: the CLI is open source and a
modified client can claim anything that passes validation. At launch a proof of work takes about a second of
ordinary CPU time, and much less on better hardware.

- **A number for your own skill** takes about 25 fake installs from 13 or more different networks, then 2 days
  (7 if they are sent at once).
- **A rank** takes about 50 fake installs from 20 or more networks and about a week of waiting. Networks are
  cheap to come by through VPNs, proxy pools or cloud providers, so a motivated person can do this in an
  afternoon of scripting plus the wait.
- **Lowering someone else's rate** works the same way, with installs that report the skill as unused. A few
  dozen networks can move a skill that has around 100 honest installs a long way.
- **Volume from one network buys almost nothing.** Against 40 honest installs, 100 or 1,000 from one network
  count as 3. Such a skill is on the review list, and a moderator can exclude the network. What counts is the
  number of different networks.
- **Stars** are used only for the "Most starred" comparison and as a last tie-break between copies, and they can
  be bought.

KeepRate resists casual manipulation, not a determined attacker. Treat small differences and small samples
with caution.

## 5. Known biases

- **Self-selection.** People who run KeepRate care about skills and probably prune more than average.
- **Self-reported data.** See the limits above.
- **A 30-day window.** Monthly or seasonal skills look unused.
- **Internal formats.** We rely on Claude Code files that can change between versions. Older versions lack the
  long-term usage counter, and transcripts are deleted after about 30 days by default.
- **Situational skills.** A skill for a rare task can be excellent and rarely used.
- **Claude Code only, local sessions only.** Cloud sessions leave no local logs.
- **Unseen skills.** Nested subdirectories, `--add-dir` folders and legacy `.claude/commands` files are not
  scanned. Other projects' skills are only scanned with `--all-projects`.
- **Unmatched skills.** A modified or unindexed copy of a public skill counts as private.

## 6. Token estimate

Claude Code keeps every listed skill's name and description in context on every turn. For each **unused
eligible** skill:

```
tokens ≈ ceil((len(name) + min(len(description + " " + when_to_use), 1536) + 24) / 4)
```

| Case | Estimate |
|---|---|
| `disable-model-invocation: true`, or `skillOverrides` is `"user-invocable-only"` or `"off"` | 0 |
| `skillOverrides` is `"name-only"` | `ceil((len(name) + 24) / 4)` |

Always shown with "≈". It is an estimate: tokenizers vary, and Claude Code caps descriptions and may drop some
when the listing overflows its budget. Claude Code's own `/skill-doctor` reports context cost for your setup.

## 7. Data access

- Signed public data: `https://keeprate-app.pages.dev/data/v1/`.
- Weekly aggregates as CSV, published skills only, on the
  [`data` branch](https://github.com/Aditya-tec/keep-rate/tree/data), licensed **CC BY 4.0**.
- Moderation log on the same branch.
- The code is MIT licensed, so anyone can check how a number is computed. Individual snapshots are never
  published.

## 8. Changelog

| Date | Change |
|---|---|
| 2026-12-24 | Version 1, before launch. |
| 2026-12-25 | Version 2, before launch, after an adversarial review: ranking needs 50 installs on 20 networks; a per-network cap and a burst hold-back replace automatic "under review" flags; identical setups are no longer excluded automatically; badges need 3 networks; copies of a skill no longer take over its installs. |
