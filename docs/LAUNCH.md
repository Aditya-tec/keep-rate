# Launch plan

Public launch: **30 December 2026 to 2 January 2027**, posting **7:30–9:30 PM IST** (9:00–11:00 AM US Eastern).
Everything is posted by hand; nothing is automated on any social platform.

Assets: [launch/README.md](../launch/README.md). Human setup: [HUMAN_TASKS.md](HUMAN_TASKS.md). Operations:
[RUNBOOK.md](RUNBOOK.md).

## Rules for every post and message

- **Never fabricate** contributors, numbers, testimonials, rankings or activity. A `{placeholder}` is filled
  from published data or from your own report; otherwise delete the sentence.
- Sample images and the GIF use a made-up demo setup. Say so wherever they appear.
- Claim only what [PRIVACY.md](PRIVACY.md) says. The default command makes zero network requests; nothing is
  uploaded unless someone runs `share` and agrees.
- Playful, never mean about a skill or its author. Keep rate measures habit, not quality.
- The command is `npx keeprate-cli`. Never shorten the package name: `keeprate` on npm is an unrelated project.
- "Claude Code" only descriptively, with the non-affiliation line.

## Timeline

The critical path is **released CLI plus production API by 26 December**: without both, friends can't `share`
in time.

| Date | What |
|---|---|
| Thu 24 Dec | Code pushed to `Aditya-tec/keep-rate`. H-01, H-02, H-03; replace `CF_SUBDOMAIN`. |
| Fri 25 Dec | H-04 to H-07: Cloudflare resources and tokens, signing and Worker secrets, crawler token. |
| Sat 26 Dec | H-08 npm, first deploy, release `cli-v1.0.0`. Test the released CLI, then invite friends. |
| Sun 27 Dec | **Seeding deadline:** 20–30 friends and colleagues have run `npx keeprate-cli share`. |
| Mon 28 Dec | Record the GIF; test the plugin, the standalone skill and the Deno command; read subreddit rules. |
| Tue 29 Dec | Dry run on a clean machine; monitor green; final read of every post; fill or delete placeholders. |
| Wed 30 Dec | **Launch:** X thread, then Bluesky, then LinkedIn. |
| Thu 31 Dec | r/ClaudeAI. Answer questions. |
| Fri 1 Jan | r/ClaudeCode. Patch releases for real bugs. |
| Sat 2 Jan | Wrap up: close the loop on reports; write down what to fix next. |

If a step slips, move the launch inside the window (up to 2 January). Don't post before the released command
works on a clean machine.

## Checklist

### 1. Human tasks first ([HUMAN_TASKS.md](HUMAN_TASKS.md), in its order)

- [ ] Names confirmed, Node 26 installed
- [ ] H-01 public repository `Aditya-tec/keep-rate` and its security settings
- [ ] H-02 GitHub environments, then H-03 Cloudflare and the `CF_SUBDOMAIN` replacement
- [ ] H-04 resources, H-05 API tokens, H-06 secrets, H-07 crawler token
- [ ] H-08 npm. The trusted publisher's repository must be **`keep-rate`** (ADR-020)
- [ ] First deploy; `DEPLOYS_ENABLED` and `SCHEDULES_ENABLED` as that file says
- [ ] `cli-v1.0.0` released, with provenance shown on npm
- [ ] The manual security checklist ("Before launch" in that file) and `docs/SECURITY_AUDIT.md` signed off

### 2. Product checks, on the released version

- [ ] Clean machine: `npx keeprate-cli` prints a report and its receipt link opens
- [ ] `npx keeprate-cli share --dry-run`, then a real `share`, `whoami --remote` and `forget`
- [ ] Claude Code: `/plugin marketplace add Aditya-tec/keep-rate`, `/plugin install keeprate@keeprate`,
      `/keeprate:check`; sharing from it still asks for permission
- [ ] `npx skills add Aditya-tec/keep-rate --skill keeprate`, then `/keeprate`
- [ ] The README's Deno commands work, with the real API host filled in. If they don't, fix the README or drop
      the Deno tweet
- [ ] Every link in `launch/posts/` resolves, including `/privacy/`, `/methodology/` and `/data/`

### 3. Content

- [ ] GIF recorded ([launch/README.md](../launch/README.md)) and added to the README
- [ ] "Pre-release" note removed from the README
- [ ] Receipt image chosen: your own (best), or `launch/images/receipt-demo.png`
- [ ] Character counts rechecked after any edit

## Seeding (26–27 December)

New installs count only after a 24–48 hour probation, so shares must land **by 27 December** to show on launch
day.

What they can and can't move ([METHODOLOGY.md](METHODOLOGY.md)):

- A snapshot counts only with 5 or more active days and 14 or more days of usage in the window.
- A skill shows "unlocking n/25" from 5 counted contributors. A keep rate needs 25 from 10+ networks, so
  **expect progress bars at most, not rankings**.
- Identical setups on one network count once.

A message to send one person at a time:

> I'm launching KeepRate on 30 December: a small tool that shows which Claude Code skills you actually use. If
> you use Claude Code, could you try `npx keeprate-cli`? If you're happy to, `npx keeprate-cli share` before
> 27 December counts your setup towards the public leaderboard. It shows exactly what would be sent first,
> your snapshot is never published on its own, and `npx keeprate-cli forget` deletes it. Please share your real
> setup as it is, once: don't install or use anything for this. No pressure, and tell me what breaks.

Never run `share` for someone, share made-up or demo homes, or create extra installs.

## Posting order

| When (IST) | Where | Draft |
|---|---|---|
| 30 Dec, 7:30 PM | X: hook with image, links in the first reply right away | [x-thread.md](../launch/posts/x-thread.md) |
| 30 Dec, after X | Bluesky | [bluesky.md](../launch/posts/bluesky.md) |
| 30 Dec, 8:30 PM | LinkedIn | [linkedin.md](../launch/posts/linkedin.md) |
| 31 Dec | r/ClaudeAI (check the rules first) | [reddit-claudeai.md](../launch/posts/reddit-claudeai.md) |
| 1 Jan | r/ClaudeCode (check the rules first) | [reddit-claudecode.md](../launch/posts/reddit-claudecode.md) |
| Later | Show HN, only with real data | [show-hn-later.md](../launch/posts/show-hn-later.md) |

Don't ask anyone to upvote, repost or comment.

## Launch day

Follow [RUNBOOK.md, "Launch day"](RUNBOOK.md#launch-day). In short:

- Watch `ops` issues and the Cloudflare usage page. Past 70% of the daily Worker quota, raise `KR_POW_BITS`;
  if needed, pause submissions. The site and local CLI keep working.
- Trigger `publish` by hand at most 4 extra times.
- Answer questions with links to `/privacy/` and `/methodology/`. Fix bugs with patch releases.
- Ask bug reporters for `npx keeprate-cli doctor --redacted`, never for their files.

## Skill-author outreach

Only after that author's skill has a **published** keep rate (25+ contributors, 10+ networks, not under
review).

- Aditya writes personally, one author at a time: a few a week at most, one message each, no follow-up unless
  they reply. Use a contact they publish; open an issue only if their repository welcomes them.
- No bulk or templated blasts, and no public call-outs of anyone's low rate.
- Offer the badge; don't push it. Honour opt-outs within 72 hours (`catalog/blocklist.yaml`, RUNBOOK IR-7).

```text
Hi {name}, I'm Aditya. I maintain KeepRate, an independent open-source project (not affiliated with Anthropic).
Your skill {skill} now has enough opt-in data for a public keep rate: {rate}% (95% interval {low}–{high}%,
n = {n}). If it's useful, there's a README badge:
![keep rate](https://keeprate-app.pages.dev/badge/{slug}.svg)
Keep rate measures habit, not quality; situational skills score lower.
Method: https://keeprate-app.pages.dev/methodology/
If you'd rather not be listed, tell me and I'll remove the repository within 72 hours.
```

## Later

- **Show HN:** only when several skills have published rates and the numbers are worth discussing.
- **Weekly data thread:** from the published CSVs on the `data` branch, with intervals and sample sizes, and
  only when there is something real to say.
