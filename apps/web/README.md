# @keeprate/web

The KeepRate website (spec section 9): a static Astro site for Cloudflare Pages. No UI framework, no web
fonts, no third-party JavaScript, and no inline scripts or styles, so the CSP needs no `'unsafe-inline'`.

## Run it

The pages are built from data written by `jobs` (see `jobs/SITEDATA.md`); the build stops if it is missing.

```sh
pnpm --filter @keeprate/jobs run sitedata --fixture   # synthetic data
pnpm --filter @keeprate/jobs run og                   # share images
pnpm --filter @keeprate/jobs run headers              # public/_headers
pnpm --filter @keeprate/web run build
pnpm --filter @keeprate/web run serve                 # http://127.0.0.1:4327, applies _headers
```

`sitedata --fixture` always uses the fictional `fx-*` catalog, which includes hostile names on purpose.

## Checks

| Command | What it checks |
|---|---|
| `run typecheck` | `astro check` |
| `run test` | copy against the spec; build output: no inline code, no other origins, SR-31, `security.txt`, budgets |
| `run budgets` | JavaScript and request budgets per page (spec 9.1, 9.5) |
| `run test:e2e` | Playwright and axe on Chromium, Firefox and WebKit |

`test:e2e` serves `dist/` with `scripts/serve.mjs`. Set `E2E_BASE_URL` to test a deployed site instead; the
header assertions are then mandatory. For one browser: `run test:e2e --project=chromium`.

Until `config/origins.json` has the real workers.dev subdomain, its `CF_SUBDOMAIN` placeholder is not a valid
CSP host and browsers log a console error for `connect-src`. `serve.mjs` substitutes a valid placeholder; a
deployed site is tested as served.

## Layout

- `src/pages/` routes; `src/components/`, `src/layouts/` markup; `src/styles/global.css` the only stylesheet.
- `src/scripts/` browser islands (copy button, receipt, share page, skill lookup, badge search).
- `src/lib/` code shared by pages and islands; `src/copy.ts` holds the spec Appendix A strings.
- `integrations/security-txt.mjs` writes `/.well-known/security.txt` with `Expires` one year after each
  build. The committed `public/.well-known/security.txt` is what `pnpm check:sr` reads (SR-26): update its
  date when that check asks.
- `/methodology/` renders `docs/METHODOLOGY.md`.

## Browser mode (`/try/`, spec 9.6, ADR-026)

`src/pages/try/index.astro` and `src/scripts/try/`:

| File | What it does |
|---|---|
| `upload.ts` | Which picked files core may see and where they sit in a made-up home; stands `~/.agents` skills in for the links browsers skip. Those are marked, and shared only if the user ticks the box on the consent screen |
| `fs-browser.ts` | core's `FileSystem` over those files: streamed lines split on bytes, 16 MB line cap, four files at a time |
| `analysis.ts`, `scan.worker.ts` | `analyze`, matching, the payload and the proof of work, in a Web Worker |
| `signed-data.ts`, `submit.ts`, `api.ts`, `identity.ts` | Sharing: signed public data with rollback protection, the exact bytes, the three API calls, the key in `localStorage` |
| `main.ts`, `render-report.ts`, `share-ui.ts` | The page. Text goes in with `textContent` only |

`/try/` requires Trusted Types and its worker script has `default-src 'none'` (and `script-src`, `connect-src`,
`worker-src`, `font-src` `'none'`: see `jobs/src/publish/headers.ts`), so the worker must stay one file without
imports. The second rule matches the worker's file name, `scan.worker-*.js`; `e2e/try.spec.ts` and
`jobs check-dist` check that it applies. The JavaScript budget, worker included, is 150 KB. Sharing needs the real API origin in
`config/origins.json`; until then the page shows the payload and offers no send button.

Tests: `test/try-*.test.ts` (including the same testkit homes through this code and through core's Node
adapter) and `e2e/try.spec.ts` (Chromium: Firefox follows linked folders and Playwright's WebKit for Windows
cannot read all files of a picked folder).

## Rules

- Catalog strings are untrusted. Use Astro's `{expression}` escaping or DOM `textContent`; never `set:html`
  or `innerHTML`.
- No `style=` attributes, `is:inline` or `define:vars`. SVG sizes are attributes; everything else is a class.
- The one `<script>` with content is the JSON-LD block on `/` (`type="application/ld+json"`). It is a data
  block, not executed and not subject to the CSP, so inline-script checks must allow that type
  (`jobs check-dist` and `test/dist.test.ts` do, after parsing it as JSON).
- `jobs og` renders skill images for the first 300 entries of `skill-pages.json`; later skill pages use
  `/og/leaderboard.png`.
