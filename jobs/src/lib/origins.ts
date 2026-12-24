// The only reader of config/origins.json for jobs (docs/CONTRACTS.md "Origins").
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './paths';

export type KrEnv = 'production' | 'staging';

export interface Origins {
  /** Site origin without a trailing slash. */
  site: string;
  /** API origin without a trailing slash. */
  api: string;
}

/** `KR_ENV`, defaulting to production. Throws on any other value. */
export function krEnv(value: string | undefined = process.env.KR_ENV): KrEnv {
  if (value === undefined || value === '') return 'production';
  if (value === 'production' || value === 'staging') return value;
  throw new Error('KR_ENV must be "production" or "staging"');
}

function origin(value: unknown, what: string): string {
  if (typeof value !== 'string' || !/^https?:\/\/[^\s/]+\/?$/.test(value)) {
    throw new Error(`config/origins.json: invalid ${what} origin`);
  }
  return value.replace(/\/$/, '');
}

export function loadOrigins(env: KrEnv, file: string = join(REPO_ROOT, 'config', 'origins.json')): Origins {
  const json = JSON.parse(readFileSync(file, 'utf8')) as Record<string, { site?: unknown; api?: unknown }>;
  const set = json[env];
  if (!set) throw new Error(`config/origins.json: no "${env}" entry`);
  return { site: origin(set.site, `${env}.site`), api: origin(set.api, `${env}.api`) };
}
