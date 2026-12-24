// Values embedded into the bundle at build time (spec 6.8): version, origins, public keys and the source of
// the proof-of-work worker. Shared by build.mjs and vitest.config.ts, so the tests run against exactly what
// gets bundled.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';

const read = (relative) => JSON.parse(readFileSync(new URL(relative, import.meta.url), 'utf8'));

export function buildInfo() {
  const { version } = read('./package.json');
  const origins = read('../../config/origins.json');
  const publicKeys = read('../../jobs/keys/public-keys.json');
  if (JSON.stringify(publicKeys).includes('PRIVATE KEY')) {
    throw new Error('public-keys.json must not contain a private key');
  }
  const pick = (env) => ({ site: origins[env].site, api: origins[env].api });
  return { version, origins: { production: pick('production'), staging: pick('staging') }, publicKeys };
}

/** src/pow-worker.ts and what it imports, as one CommonJS script (ADR-018). Readable, not minified. */
export function powWorkerSource() {
  const { outputFiles } = buildSync({
    absWorkingDir: fileURLToPath(new URL('.', import.meta.url)),
    entryPoints: ['src/pow-worker.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20.11',
    charset: 'utf8',
    legalComments: 'none',
    minifySyntax: true,
    write: false,
    logLevel: 'warning',
  });
  return outputFiles[0].text;
}

export function defines() {
  return {
    __KR_BUILD__: JSON.stringify(buildInfo()),
    __KR_POW_WORKER__: JSON.stringify(powWorkerSource()),
  };
}
