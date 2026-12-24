import { defineConfig } from 'vitest/config';

// Build-output tests only. e2e/ belongs to Playwright.
export default defineConfig({
  test: { include: ['test/**/*.test.ts'], testTimeout: 60_000 },
});
