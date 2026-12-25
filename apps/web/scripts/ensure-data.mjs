// Fails the build with a clear message when the generated data (written by jobs) is missing.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const required = [
  'src/generated/site.json',
  'src/generated/leaderboard.json',
  'src/generated/skill-pages.json',
  'src/generated/scatter.json',
  'public/data/v1/stats.json',
];
const missing = required.filter((file) => !existsSync(fileURLToPath(new URL(`../${file}`, import.meta.url))));

if (missing.length > 0) {
  console.error(`Missing generated site data: ${missing.map((file) => `apps/web/${file}`).join(', ')}`);
  console.error('Run sitedata first:');
  console.error('  pnpm --filter @keeprate/jobs run sitedata            (real data, needs the job inputs)');
  console.error('  pnpm --filter @keeprate/jobs run sitedata --fixture  (synthetic data)');
  console.error('  pnpm --filter @keeprate/web run fixture              (minimal local placeholders)');
  process.exit(1);
}
