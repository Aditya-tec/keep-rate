export function buildInfo(): {
  version: string;
  origins: { production: { site: string; api: string }; staging: { site: string; api: string } };
  publicKeys: unknown;
};
export function defines(): { __KR_BUILD__: string };
