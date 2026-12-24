// Values embedded into the bundle at build time (spec 6.8): version, origins and public keys. Shared by
// build.mjs and vitest.config.ts, so the tests run against exactly what gets bundled.
import { readFileSync } from 'node:fs';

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

export function defines() {
  return { __KR_BUILD__: JSON.stringify(buildInfo()) };
}
