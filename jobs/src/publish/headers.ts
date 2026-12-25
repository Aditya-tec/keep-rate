// pnpm headers (env KR_ENV): renders apps/web/public/_headers (spec 9.4).
import { join } from 'node:path';
import { writeText } from '../lib/files';
import { isMain, runMain } from '../lib/main';
import { type KrEnv, krEnv, loadOrigins } from '../lib/origins';
import { REPO_ROOT } from '../lib/paths';

/** Cloudflare limits (VERIFY: documented for Workers static assets). */
export const MAX_RULES = 100;
export const MAX_LINE_CHARS = 2000;

// Rules apply in file order: the /badge/* block must stay after /* so that "!" can unset CORP.
//
// The last two blocks are /try/ (spec 9.6). A header set by two rules is joined with a comma, and every policy
// in a joined Content-Security-Policy is enforced, so they add restrictions to /* and can never loosen it:
// the page may turn no string into code or markup (Trusted Types; its one policy allows its own worker), and
// the worker that reads the user's files may load and contact nothing. connect-src alone does not cover
// import(), a nested worker or a font, so each of those is closed too. The worker is one file that loads
// nothing, and its own policy does not apply to fetching it.
const TEMPLATE = `/*
  Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' {{API_ORIGIN}}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; upgrade-insecure-requests
  Strict-Transport-Security: max-age=31536000; includeSubDomains
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Resource-Policy: same-origin
  {{NOINDEX}}
/badge/*
  ! Cross-Origin-Resource-Policy
  Cross-Origin-Resource-Policy: cross-origin
  Access-Control-Allow-Origin: *
  Cache-Control: public, max-age=3600
/shields/*
  Access-Control-Allow-Origin: *
  Cache-Control: public, max-age=3600
/data/v1/*
  Access-Control-Allow-Origin: *
  Cache-Control: public, max-age=300
/try/*
  Content-Security-Policy: require-trusted-types-for 'script'; trusted-types keeprate-try
/_astro/scan.worker*
  Content-Security-Policy: default-src 'none'; script-src 'none'; connect-src 'none'; worker-src 'none'; font-src 'none'
`;

/** Problems that would make Cloudflare drop rules. */
export function headerLimitErrors(text: string): string[] {
  const lines = text.split('\n');
  const errors: string[] = [];
  const rules = lines.filter((line) => /^\S/.test(line) && !line.startsWith('#')).length;
  if (rules > MAX_RULES) errors.push(`_headers has ${rules} rules (max ${MAX_RULES})`);
  lines.forEach((line, i) => {
    if (line.length > MAX_LINE_CHARS) errors.push(`_headers line ${i + 1} is longer than ${MAX_LINE_CHARS}`);
  });
  return errors;
}

export function renderHeaders(env: KrEnv, apiOrigin: string): string {
  // Anything else could add directives or header lines.
  if (!/^https?:\/\/[A-Za-z0-9._-]+(:\d+)?$/.test(apiOrigin)) throw new Error('invalid API origin');
  const text = TEMPLATE.replace('{{API_ORIGIN}}', apiOrigin).replace(
    '  {{NOINDEX}}\n',
    env === 'staging' ? '  X-Robots-Tag: noindex\n' : '',
  );
  const errors = headerLimitErrors(text);
  if (errors.length > 0) throw new Error(errors.join('; '));
  return text;
}

export const HEADERS_FILE = join(REPO_ROOT, 'apps', 'web', 'public', '_headers');

export async function main(
  env: Record<string, string | undefined> = process.env,
  outFile: string = HEADERS_FILE,
): Promise<number> {
  const target = krEnv(env.KR_ENV);
  writeText(outFile, renderHeaders(target, loadOrigins(target).api));
  console.log(`headers: wrote _headers for ${target}`);
  return 0;
}

if (isMain(import.meta.url)) runMain(() => main());
