# X thread

Post by hand. Links go in the first reply, not in the hook. Counts are X's weighted counts (limit 280; a URL
counts 23, `≈` counts 2); recount after editing.

## 1. Hook, with image

Attach `launch/images/receipt-demo.png`. Alt text:

> A receipt-style card titled KeepRate Skill Receipt, for a made-up setup: 34 skills installed, 6 used, unused
> ones stamped VOID, keep rate 21%, about 2,100 tokens wasted per turn, "The Skill Hoarder".

```text
Stars lie. Keep rate doesn't.

Claude Code keeps each listed skill's name and description in context on every turn. How many of yours did you actually use this month?

KeepRate prints your Skill Receipt:
npx keeprate-cli

(Image: a sample with made-up skills.)
```

(260 characters)

**Or, with your own receipt** (better, if you're happy to show it: run `npx keeprate-cli`, open the link,
download the PNG). Fill every placeholder from your own report, never from the sample.

```text
I have {installed} Claude Code skills installed. I used {used} of them in the last 30 days.

The unused ones cost ≈{tokens} tokens on every single turn. I'm "{archetype}".

What's your keep rate? (runs locally, nothing uploaded)
```

(229 characters before filling in)

## First reply: links

```text
Site: https://keeprate-app.pages.dev
Code (MIT): https://github.com/Aditya-tec/keep-rate
Needs Node 20.11 or newer.

Independent open-source project, not affiliated with or endorsed by Anthropic.
```

(172 characters)

## 2. What it is

```text
What it is: a small CLI that reads your local Claude Code data (read-only) and shows which skills you used in the last 30 days, which sat unused, roughly what those cost in tokens per turn, and your archetype.

Ouch or nice, it's useful.
```

(237 characters)

## 3. Privacy

```text
Privacy: the default command makes zero network requests. Your prompts, code, file paths, project names and private skill names stay on your machine.

Nothing is uploaded unless you run the share command, and it shows you the exact payload and asks first.
```

(255 characters)

## 4. Paranoid mode

Run the README's Deno command yourself before posting this one. If it fails, fix the README first or drop the
tweet. Remove "(not yet tested in CI)" only once CI really tests it.

```text
Don't take my word for it. Paranoid mode: run it under Deno with only read and env permissions. No --allow-net, so the CLI can't open a connection.

The exact command is in the README (not yet tested in CI).
```

(207 characters)

## 5. The leaderboard unlocks

```text
The bigger goal: a leaderboard that ranks skills by real keep rate, not stars.

A skill gets a number only after 25+ contributors on 10+ networks have had it installed for 14+ days. From 5 you'll see it "unlocking n/25". Small samples don't get to brag.
```

(253 characters)

## 6. Call to action

```text
Try it: npx keeprate-cli

Or inside Claude Code:
/plugin marketplace add Aditya-tec/keep-rate
/plugin install keeprate@keeprate
/keeprate:check

Want in on the leaderboard? npx keeprate-cli share shows the anonymous snapshot, then asks.

What's your keep rate?
```

(260 characters)
