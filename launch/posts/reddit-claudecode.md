# r/ClaudeCode

**Before posting:** read the subreddit's current rules (sidebar and pinned posts) on self-promotion, project
flair and links. If tool posts belong in a weekly thread, use it. Don't post if the rules say no. This is a
different, more technical text than the r/ClaudeAI one; post it on a different day.

## Title

```text
How I work out which Claude Code skills you actually use, from local data only
```

(78 characters)

## Body

Image (optional): `launch/images/receipt-demo-full.png` (sample, made-up skills).

```text
I wanted to know which of my installed skills were earning their place in context, so I wrote a zero-dependency CLI for it. Disclosure: I built it. It is free and MIT licensed.

    npx keeprate-cli

How it counts:

- Claude Code's own `skillUsage` counter in .claude.json. It lasts longer than transcripts, which are deleted after cleanupPeriodDays (30 by default). That is the only key read from that file.
- Skill tool calls and slash commands in recent transcripts.
- A skill is "used" if either source shows it in the last 30 days. Skills installed less than 14 days ago are marked too new to judge.
- Cost of each unused skill, per turn, is roughly (name + description, capped at 1,536 characters, + 24) / 4 tokens, and 0 with disable-model-invocation. It is an estimate, not a tokenizer.

What it can't see: cloud sessions, skills in nested subdirectories or --add-dir folders, and legacy .claude/commands files.

The default command makes zero network requests. Nothing is uploaded unless you run `share`, which shows the exact payload and asks first.

It also works as a plugin:

    /plugin marketplace add Aditya-tec/keep-rate
    /plugin install keeprate@keeprate
    /keeprate:check

or as a standalone skill: npx skills add Aditya-tec/keep-rate --skill keeprate, then /keeprate. The skill sets disable-model-invocation, so it adds nothing to your skill listing, and it can't share without your confirmation.

Code: https://github.com/Aditya-tec/keep-rate
Method: https://keeprate-app.pages.dev/methodology/

Not affiliated with or endorsed by Anthropic.

If a count looks wrong, `npx keeprate-cli doctor --redacted` prints a structure-only report (no names, no paths) that is safe to paste in an issue. I'd especially like to hear about synced skills and unusual layouts.
```
