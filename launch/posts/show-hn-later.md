# Show HN (later, not at launch)

A template. **Don't post it until there is real data worth reading:** several skills with a published keep
rate (each 25+ contributors on 10+ networks), numbers you can point to on the live site, and time to answer
comments for a few hours. Replace every `{placeholder}` with a figure from the published data; if you don't
have one, delete the sentence. Never round up, estimate or invent.

Read the current rules first: <https://news.ycombinator.com/showhn.html>. No asking friends to upvote or
comment.

## Submission

Title (72 characters; limit 80):

```text
Show HN: KeepRate – Claude Code skills ranked by whether people use them
```

URL: `https://keeprate-app.pages.dev`

## First comment

```text
I built KeepRate because a star count says a skill got noticed, not that anyone kept using it.

`npx keeprate-cli` reads your local Claude Code data (read-only, no network) and shows which installed skills you used in the last 30 days and roughly what the unused ones cost in context. If you opt in with `share`, you see the exact anonymous payload first; those snapshots feed the leaderboard.

As of {date}: {contributors} contributors, {published_skills} skills with a published keep rate. {one_finding_with_its_interval_and_n}

What it can't tell you: people who run it are probably more skill-aware than average, the data is self-reported and can be faked by a determined person, it is a 30-day window (seasonal skills look unused), and a low keep rate is not low quality.

Method: https://keeprate-app.pages.dev/methodology/
Code (MIT): https://github.com/Aditya-tec/keep-rate
Data (CC BY 4.0): https://keeprate-app.pages.dev/data/
Not affiliated with Anthropic.
```

## Likely questions, short answers

- **What is uploaded?** Only with `share`: public skill IDs, used or not, rounded counts and totals. Full list
  at `/privacy/`.
- **Can it be gamed?** Yes, by someone determined. Controls and limits are on `/methodology/`.
- **Why not `/skill-doctor`?** Use it; it audits your own setup well. KeepRate adds the comparison across
  people and the receipt.
- **Why is skill X low?** Don't speculate about a specific skill. It measures habit, not quality.
