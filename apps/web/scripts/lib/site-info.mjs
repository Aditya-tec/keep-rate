import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * `src/generated/site.json` when the data has been generated, else the entry of `config/origins.json` for
 * KR_ENV. Origins are never hardcoded (docs/CONTRACTS.md).
 */
export function readSiteInfo(webRoot) {
  const env = process.env.KR_ENV === 'staging' ? 'staging' : 'production';
  const generated = join(webRoot, 'src', 'generated', 'site.json');
  if (existsSync(generated)) return JSON.parse(readFileSync(generated, 'utf8'));
  const origins = JSON.parse(readFileSync(join(webRoot, '..', '..', 'config', 'origins.json'), 'utf8'));
  return { env, ...origins[env], generatedAt: new Date().toISOString() };
}
