// What build.mjs embeds (spec 6.8). There is no runtime config file: a forged download can't redirect
// submissions.

export interface Origins {
  site: string;
  api: string;
}

export interface BuildInfo {
  version: string;
  origins: { production: Origins; staging: Origins };
  /** jobs/keys/public-keys.json (public keys only). */
  publicKeys: unknown;
}

declare const __KR_BUILD__: BuildInfo;

export const BUILD: BuildInfo = __KR_BUILD__;
