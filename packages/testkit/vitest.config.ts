import { defineConfig } from 'vitest/config';

// Fixture builds are file-system bound (slow with Windows Defender): allow generous timeouts and let more
// of them overlap. Test processes inherit the larger libuv thread pool.
process.env.UV_THREADPOOL_SIZE ??= '16';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 60_000,
    maxConcurrency: 12,
  },
});
