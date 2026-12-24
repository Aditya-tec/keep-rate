// Tests run inside workerd with a local D1 (spec 13.2). Secrets are random per run: none is committed.
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

const secret = () => randomBytes(32).toString('base64');

export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(import.meta.dirname, 'migrations'));
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.toml', environment: 'staging' },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            KR_POW_BITS: '8',
            KR_PEPPER: secret(),
            KR_NET_MASTER: secret(),
            KR_RL_KEY: secret(),
            // Overrides the embedded keys, so no test depends on (or fetches) the real site data.
            KR_PUBLIC_KEYS_JSON: '{}',
          },
        },
      }),
    ],
    test: {
      setupFiles: ['./test/setup.ts'],
      // workerd under coverage on a busy CI runner can be several times slower than locally.
      testTimeout: 20_000,
      coverage: {
        provider: 'v8' as const,
        include: ['src/**/*.ts'],
        reporter: ['text'],
        thresholds: { lines: 90, branches: 85 },
      },
    },
  };
});
