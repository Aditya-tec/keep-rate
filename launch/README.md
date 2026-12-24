# Launch kit

The plan, timeline and checklist are in [docs/LAUNCH.md](../docs/LAUNCH.md). Everything here uses the
testkit's made-up `demo` setup (34 installed, 28 eligible, 6 used, about 2,100 tokens unused, "The Skill
Hoarder"). Nothing reads a real `~/.claude`, and no community data or contributor number appears anywhere.

## Assets

| File | What it is |
|---|---|
| `images/receipt-demo.png` | 1080×1350 receipt for feeds: 6 used, the 8 costliest unused, "+ 20 more skills" |
| `images/receipt-demo-names-hidden.png` | The same with "Show public skill names" switched off |
| `images/receipt-demo-full.png` | 1080×1350 with every eligible skill listed (smaller text) |
| `demo.tape` | VHS script for the 13-second GIF (`demo.gif`, not recorded yet) |
| `posts/x-thread.md` | Hook, links reply and five follow-ups, with counts |
| `posts/linkedin.md` | LinkedIn post |
| `posts/reddit-claudeai.md`, `posts/reddit-claudecode.md` | Two different subreddit posts |
| `posts/bluesky.md` | Two-post Bluesky thread |
| `posts/show-hn-later.md` | Template for later, when real data exists |
| `scripts/demo-receipt.ts` | Builds the demo home, prints its receipt URL for a local preview |
| `scripts/receipt-images.ts` | Renders the three images |

About the images:

- They are screenshots of the real `/r/` page, cropped to the receipt and captioned "Sample receipt ·
  fictional demo skills". Keep the caption.
- The demo skills are not in the real catalog. The scripts supply names for them locally and treat four
  (`log-detective`, `bug-sleuth`, `meeting-minutes`, `data-gardener`) as private, to show how that looks.
- For the same reason, a demo link printed by the CLI shows only "PRIVATE SKILL" on the live site.

## Regenerate

Run from the repository root.

1. Build the site. The first three commands write synthetic site data and are needed only if the build says it
   is missing; the images include none of it.

   ```sh
   pnpm --filter @keeprate/jobs run sitedata --fixture
   pnpm --filter @keeprate/jobs run og
   pnpm --filter @keeprate/jobs run headers
   pnpm --filter @keeprate/web run build
   ```

2. First time only: `pnpm --filter @keeprate/web exec playwright install chromium`
3. Images:

   ```sh
   pnpm exec tsx launch/scripts/receipt-images.ts
   ```

To look at the demo receipt in a browser, run the script below, then the `Serve:` command it prints, and open
the printed URL.

```sh
pnpm exec tsx launch/scripts/demo-receipt.ts
```

Each run without `--cleanup` leaves a demo home in the system temp directory; delete it when you are done.
`launch/.preview/` and `launch/.demo/` are generated and git-ignored.

## Record the GIF

Needs Linux or macOS with `less` and [VHS](https://github.com/charmbracelet/vhs) (which needs `ttyd` and
`ffmpeg`; on macOS, `brew install vhs`), plus this repository with `pnpm install --frozen-lockfile` done. Use a
machine without Claude Code managed settings, or their skills join the demo.

**After the npm release:**

```sh
pnpm exec tsx launch/scripts/demo-receipt.ts
vhs launch/demo.tape
```

**Before the release**, install a local build into the demo project first; `npx keeprate-cli` then runs it:

```sh
pnpm exec tsx launch/scripts/demo-receipt.ts
pnpm --filter keeprate-cli build
(cd packages/cli && npm pack --pack-destination ../../launch/.demo)
(source launch/.demo/env.sh && npm install --no-audit --no-fund --offline "$OLDPWD"/launch/.demo/keeprate-cli-*.tgz)
vhs launch/demo.tape
```

Record the same day you generate the home: skill ages are relative to today. Watch the result before using it:
it should show the totals first, then the receipt link, with a bare `$` prompt and no personal paths.
