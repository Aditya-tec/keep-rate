# LinkedIn post

Post by hand, with `launch/images/receipt-demo.png` (or your own receipt). LinkedIn's limit is 3,000
characters.

Alt text:

> A receipt-style card titled KeepRate Skill Receipt, for a made-up setup: 34 skills installed, 6 used, unused
> ones stamped VOID, keep rate 21%, about 2,100 tokens wasted per turn, "The Skill Hoarder".

```text
Every agent skill you install has a standing cost. In Claude Code, each listed skill's name and description sit in context on every turn, whether or not you ever use it.

I built KeepRate, a free, open-source tool that shows which installed skills you actually used in the last 30 days, and estimates what the unused ones cost. The attached receipt is a sample with made-up skills.

The design choices that mattered to me:

• Local first. The default command makes zero network requests. It reads your Claude Code data read-only and changes nothing.

• Data minimisation. Sharing is opt-in, and you see the exact anonymous payload before anything is sent. It carries IDs of public catalog skills only; private skills are counted, never named. IP addresses are not stored, and you can view or delete your snapshot at any time.

• Careful statistics. The public leaderboard ranks skills by the lower bound of a 95% confidence interval, and shows no keep rate for a skill until at least 25 contributors on 10+ networks have had it installed for 14+ days. It measures habit, not quality: some skills are situational.

Try it (Node 20.11 or newer):
npx keeprate-cli

Or from inside Claude Code:
/plugin marketplace add Aditya-tec/keep-rate
/plugin install keeprate@keeprate
/keeprate:check

Site: https://keeprate-app.pages.dev
Code: https://github.com/Aditya-tec/keep-rate

KeepRate is an independent project and is not affiliated with or endorsed by Anthropic.
```

(1,457 characters)
