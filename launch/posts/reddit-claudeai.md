# r/ClaudeAI

**Before posting:** read the subreddit's current rules (sidebar and pinned posts) on self-promotion, project
flair, links and images. If tool posts belong in a weekly thread, use it. Don't post if the rules say no, and
don't post the same text to another subreddit.

Lead with the advice, keep the disclosure, and stay around to answer comments.

## Title

```text
How many of your installed Claude Code skills do you actually use? Ways to check, and what the rest cost
```

(104 characters; Reddit's limit is 300)

## Body

Image: `launch/images/receipt-demo.png` (sample, made-up skills).

```text
Skills are easy to install and easy to forget. Claude Code keeps each listed skill's name and description in context on every turn, used or not.

Things you can do today, with no extra tool:

- Run /skill-doctor inside Claude Code (2.1.252 or newer). It reports each skill's context cost and usage, and flags listed skills that were never invoked.
- Remove or turn off what you don't want (/plugin and /skills).
- For a skill you only ever run by hand, set disable-model-invocation: true in its frontmatter. That keeps its description out of context.

Disclosure: I made the next thing. KeepRate is a free, MIT-licensed CLI:

    npx keeprate-cli

It shows what you used in the last 30 days, what sat unused, an estimate of the tokens per turn, and a "Skill Receipt" you can share if you like (the image is a sample with made-up skills). The default command makes zero network requests, reads your Claude Code data read-only and changes nothing. Needs Node 20.11 or newer.

There is also an opt-in `share`. You see the exact anonymous payload and confirm before it is sent: public skill IDs only, private skills counted but never named. It feeds a public leaderboard of which skills people keep using. No skill gets a keep rate until 25+ contributors on 10+ networks have had it for 14+ days, so the board starts out locked.

Site: https://keeprate-app.pages.dev
Source: https://github.com/Aditya-tec/keep-rate
Privacy: https://keeprate-app.pages.dev/privacy/

Not affiliated with or endorsed by Anthropic.

Which skill did you install and never open again? No judging.
```
