# Methodology

Version 1. Constants are defined in `packages/protocol` and the aggregation is open source in `jobs/`.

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
| Keep rate, interval and rank | `n` ≥ 25 from at least 10 network buckets, and not under review |
| "Unlocking n/25" (counts only, no rate) | `n` from 5 to 24 |
| A badge file | `n` ≥ 5 (and then kept forever, so links don't break) |
| Setup distribution and percentiles | 200 or more eligible installs; bins with fewer than 5 are merged |

Each published rate has a 95% Wilson score interval, with `z = 1.96` and `p = kept / n`:

```
center = (p + z²/(2n)) / (1 + z²/n)
margin = z·sqrt(p(1−p)/n + z²/(4n²)) / (1 + z²/n)
lower  = max(0, center − margin)
upper  = min(1, center + margin)
```

**Ranking.** "Most kept" sorts by the lower bound, then by `n`. A small sample has a wide interval, so it
needs a higher observed rate to rank equally.

> Ranked by the lower bound of a 95% confidence interval. A skill appears once at least 25 contributors from
> 10+ networks have had it installed for 14+ days. Low keep rate ≠ bad skill: some skills are situational. This
> measures habit, not quality.

Other figures:

- **Stars vs kept:** `rank by stars − rank by keep rate`, among published skills.
- **Heavy use %:** among keepers, the share who used the skill 10 or more times in the window.
- **Distribution:** installed-skill counts in bins 0–1, 2–3, 4–5, 6–9, 10–14, 15–19, 20–29, 30–49 and 50+;
  personal keep rate in deciles for installs with at least 3 eligible skills.

## 4. Anti-manipulation, and its limits

| Control | What it does |
|---|---|
| Proof of work | Each submission costs a few seconds of computation, bound to that install and body |
| Rate limit and per-install throttle | Slows floods; one update per install per 10 minutes |
| Probation | New installs don't count for 24 to 48 hours |
| Activity filter and thresholds | A fake install needs plausible activity, and a skill needs 25 installs on 10 networks |
| Network bucket | 16 bits of a keyed hash of the IP prefix, re-keyed quarterly: a diversity signal only |
| Concentration flag | One bucket holds more than 30% of a skill's installs |
| Burst flag | More than 60% of a skill's installs are under 7 days old, and at least 20 are |
| Identical-setup flag | 20 or more installs share one set of 8 or more skills; those installs are excluded |
| Moderation | Manual flags and exclusions, logged publicly in `moderation-log.md` |

A flagged skill shows "Under review" instead of a number.

**Limits.** KeepRate is resistant to casual manipulation, not to a determined, well-funded attacker. Data is
self-reported: the CLI is open source and a modified client can claim anything that passes validation. Proof of
work is a speed bump, and someone with many networks can look diverse.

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
