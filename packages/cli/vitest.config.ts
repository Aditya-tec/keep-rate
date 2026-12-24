import { defineConfig } from 'vitest/config';
import { defines } from './build-info.mjs';

export default defineConfig({
  // The same embedded values as the bundle (build.mjs).
  define: defines(),
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 90_000,
    hookTimeout: 180_000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      reporter: ['text', 'text-summary'],
      thresholds: { lines: 90, branches: 85 },
    },
  },
});
