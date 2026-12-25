// Mutation testing of the pure packages (spec 13.2), weekly in .github/workflows/mutation.yml.
//
//   pnpm exec stryker run                 packages/protocol
//   KR_MUTATE=core pnpm exec stryker run  packages/core
//
// Stryker works on a copy under .stryker-tmp/, so the sources are never edited in place. A score under
// thresholds.break fails the run.
const name = process.env.KR_MUTATE || 'protocol';
if (name !== 'protocol' && name !== 'core') throw new Error('KR_MUTATE must be "protocol" or "core"');

export default {
  packageManager: 'pnpm',
  plugins: ['@stryker-mutator/vitest-runner'],
  testRunner: 'vitest',
  vitest: { configFile: 'stryker.vitest.config.mjs', related: true },
  mutate: [`packages/${name}/src/**/*.ts`],
  coverageAnalysis: 'perTest',
  // Code that runs once, when a module loads (constant tables, regular expressions), would need the whole suite
  // for every such mutant: hours of extra time. Those mutants are reported as ignored and not scored.
  ignoreStatic: true,
  thresholds: { high: 85, low: 70, break: 70 },
  timeoutMS: 20_000,
  dryRunTimeoutMinutes: 20,
  reporters: ['clear-text', 'progress', 'html', 'json'],
  clearTextReporter: { logTests: false, allowEmojis: false },
  htmlReporter: { fileName: `reports/mutation/${name}.html` },
  jsonReporter: { fileName: `reports/mutation/${name}.json` },
  // Only packages/ and the root config files are needed in the copy.
  ignorePatterns: [
    '.claude',
    '.claude-plugin',
    '.githooks',
    '.github',
    'apps',
    'catalog',
    'docs',
    'jobs',
    'launch',
    'plugin',
    'scripts',
    'skills',
    '**/coverage',
  ],
};
