// Which site and API to talk to (spec 6.1, 6.5). The defaults are embedded at build time; the
// KEEPRATE_SITE / KEEPRATE_API overrides are for tests and self-hosting and must be HTTPS (or local).
import type { KeyEnv } from '@keeprate/protocol';
import type { BuildInfo } from './build-info';
import { CliError, EXIT } from './errors';
import { type Env, readEnv } from './paths';

export interface Endpoints {
  site: string;
  api: string;
  /** False while config/origins.json still holds the placeholder subdomain. */
  apiConfigured: boolean;
  /** The staging key is only accepted when the site is exactly the staging origin. */
  keyEnv: KeyEnv;
  /** Set overrides, as `NAME=origin`, for the warning banner. */
  overrides: string[];
  /** The site is a custom one but the API is still the default: submitting would mix the two. */
  apiMissing: boolean;
}

/** The URL parser lower-cases host names, hence the flag. */
const PLACEHOLDER = /cf_subdomain/i;

/** The origin of an override, or a usage error. */
function parseOrigin(name: string, value: string): string {
  let url: URL | undefined;
  try {
    url = new URL(value);
  } catch {
    url = undefined;
  }
  const local = url?.hostname === 'localhost' || url?.hostname === '127.0.0.1';
  const secure = url?.protocol === 'https:' || (url?.protocol === 'http:' && local);
  if (!url || !secure || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new CliError(
      EXIT.usage,
      `${name} must be an HTTPS origin such as https://example.com (plain http only for localhost).`,
    );
  }
  return url.origin;
}

export function resolveEndpoints(env: Env, build: BuildInfo): Endpoints {
  const override = (name: string) => {
    const value = readEnv(env, name);
    return value === undefined ? undefined : parseOrigin(name, value);
  };
  const site = override('KEEPRATE_SITE');
  const api = override('KEEPRATE_API');
  const { production, staging } = build.origins;

  const isStaging = site === staging.site;
  const chosen = api ?? (isStaging ? staging.api : production.api);
  return {
    site: site ?? production.site,
    api: chosen,
    apiConfigured: !PLACEHOLDER.test(chosen),
    keyEnv: isStaging ? 'staging' : 'production',
    overrides: [...(site ? [`KEEPRATE_SITE=${site}`] : []), ...(api ? [`KEEPRATE_API=${api}`] : [])],
    apiMissing: site !== undefined && api === undefined && !isStaging && site !== production.site,
  };
}

export const NOT_CONFIGURED = 'API origin not configured in this build. Nothing was sent.';

export function requireApi(endpoints: Endpoints): void {
  if (!endpoints.apiConfigured) throw new CliError(EXIT.unavailable, NOT_CONFIGURED);
}
