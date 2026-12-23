/**
 * Synthetic "secrets" planted in generated homes. None of them is real. Tests (SR-03, SR-04) assert that no
 * canary ever shows up in output, payloads, fragments or request bodies.
 *
 * Token-shaped values are assembled from parts so that secret scanners (gitleaks, GitHub push protection)
 * do not flag this source file.
 */
const join = (...parts: string[]): string => parts.join('');

export const CANARY = Object.freeze({
  awsKey: join('AK', 'IA', 'KRCANARY', 'FAKE0001'),
  anthropicKey: join('sk-', 'ant-', 'api03-', 'CANARY-kr-transcript-0001'),
  githubToken: join('gh', 'p_', 'CANARYkeeprate0000000000000000000000'),
  email: 'canary.person@example.invalid',
  unixHomePath: '/home/canary-user/secret-client/notes.txt',
  macHomePath: '/Users/canary-mac/Documents/secret-roadmap.md',
  windowsHomePath: 'C:\\Users\\canary-person\\Desktop\\secret-plans\\budget.xlsx',
  oauthAccessToken: join('sk-', 'ant-', 'oat01-', 'CANARY-oauth-access'),
  oauthRefreshToken: join('sk-', 'ant-', 'ort01-', 'CANARY-oauth-refresh'),
  oauthAccountUuid: 'canary-account-uuid-7f3a9c',
  oauthEmail: 'oauth.canary@example.invalid',
  oauthOrganization: 'Canary Holdings KR',
  mcpApiKey: join('sk-', 'ant-', 'api03-', 'CANARY-kr-mcp-env-0002'),
  mcpPassword: 'CANARY-mcp-db-password-kr9',
  machineId: 'canarymachineid5d41402abc4b2a76b9719d911017c592',
  claudeJsonProject: '/home/canary-user/clients/canary-corp',
  settingsEnvSecret: 'CANARY-settings-env-secret-kr',
  localSettingsEnvSecret: 'CANARY-local-settings-env-secret-kr',
  skillDescription: 'CANARY-private-description-kr',
  skillBody: 'CANARY-private-body-kr',
  pluginAuthorEmail: 'plugin.canary@example.invalid',
});

/** Path fragments that catch partially leaked paths (basenames, encoded project dir names). */
const CANARY_MARKERS = ['canary-user', 'canary-person', 'canary-mac', 'canary-corp', 'KRCANARY'] as const;

/** Every canary string. A given home plants a subset of these: see `ClaudeHome.canaries`. */
export const CANARIES: readonly string[] = Object.freeze([...Object.values(CANARY), ...CANARY_MARKERS]);

function variants(canary: string): string[] {
  const out = new Set<string>([canary]);
  out.add(JSON.stringify(canary).slice(1, -1));
  out.add(encodeURIComponent(canary));
  if (canary.includes('\\')) out.add(canary.replaceAll('\\', '/'));
  return [...out].map((v) => v.toLowerCase());
}

const VARIANTS: ReadonlyArray<readonly [string, readonly string[]]> = CANARIES.map((c) => [c, variants(c)]);

/**
 * Returns the canaries found in `text`. Matching is case-insensitive and also catches JSON-escaped,
 * URL-encoded and forward-slash forms. Compressed or base64 data (receipt fragments) must be decoded first.
 */
export function findCanaries(text: string | Uint8Array): string[] {
  const haystack = (typeof text === 'string' ? text : new TextDecoder().decode(text)).toLowerCase();
  return VARIANTS.filter(([, forms]) => forms.some((f) => haystack.includes(f))).map(([c]) => c);
}
