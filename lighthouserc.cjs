// Lighthouse CI (spec 9.5), run by .github/workflows/lighthouse.yml against the built site with fixture data.
// Mobile is Lighthouse's default. Reports stay on disk (reports/lighthouse); nothing is uploaded anywhere.
//
//   pnpm --filter @keeprate/jobs run sitedata --fixture && pnpm --filter @keeprate/jobs run og &&
//   pnpm --filter @keeprate/jobs run headers && pnpm --filter @keeprate/web run build
//   pnpm exec lhci autorun
const { execFileSync } = require('node:child_process');

const origin = 'http://127.0.0.1:4328';
// A receipt whose skills are in the built fixture catalog.
const fragment = execFileSync(process.execPath, ['--import', 'tsx', 'scripts/lighthouse-fragment.ts'], {
  cwd: __dirname,
  encoding: 'utf8',
});

module.exports = {
  ci: {
    collect: {
      url: [`${origin}/`, `${origin}/r/#${fragment}`, `${origin}/leaderboard/`],
      // Serves apps/web/dist with its _headers, so the CSP and caching rules are the deployed ones.
      startServerCommand: 'node apps/web/scripts/serve.mjs --port 4328',
      startServerReadyPattern: 'Serving',
      numberOfRuns: 3,
      // --no-sandbox: the runner's AppArmor rules block Chromium's sandbox; only our own local build is loaded.
      settings: { chromeFlags: '--headless=new --no-sandbox' },
    },
    assert: {
      // The median of the three runs, not the best one.
      assertions: {
        'categories:performance': ['error', { minScore: 0.95, aggregationMethod: 'median-run' }],
        'categories:accessibility': ['error', { minScore: 1, aggregationMethod: 'median-run' }],
        'categories:best-practices': ['error', { minScore: 0.95, aggregationMethod: 'median-run' }],
        'categories:seo': ['error', { minScore: 0.95, aggregationMethod: 'median-run' }],
      },
    },
    upload: { target: 'filesystem', outputDir: 'reports/lighthouse' },
  },
};
