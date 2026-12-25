// The tests Stryker runs (stryker.config.mjs picks the package with KR_MUTATE).
// Left out: purity tests read the source text, which Stryker rewrites; the benchmark measures speed, not
// behaviour.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const name = process.env.KR_MUTATE === 'core' ? 'core' : 'protocol';

export default defineConfig({
  root: `packages/${name}`,
  test: {
    include: ['test/**/*.test.ts'],
    exclude: ['test/purity.test.ts', 'test/bench.test.ts'],
    setupFiles: [fileURLToPath(new URL('./stryker.setup.mjs', import.meta.url))],
    testTimeout: 180_000,
    hookTimeout: 180_000,
  },
});
