// pnpm admin:pause on|off [--deploy] (spec 8.6, SR-28): the server side of the kill switch.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain, runMain, scriptArgs } from '../lib/main';
import { REPO_ROOT } from '../lib/paths';

export const WRANGLER_FILE = join(REPO_ROOT, 'apps', 'api', 'wrangler.toml');
export const DEPLOY_COMMAND = 'pnpm --filter @keeprate/api run deploy:production';
const KEY = 'KR_SUBMISSIONS_PAUSED';
// The Worker reads exactly the string "true" (apps/api/src/env.ts), so that is what is written.
const ASSIGNMENT = new RegExp(`(\\b${KEY}\\s*=\\s*)("[^"]*"|'[^']*'|[^\\s,}#]+)`);

/** Returns wrangler.toml with the production value of KR_SUBMISSIONS_PAUSED set. */
export function setPaused(toml: string, paused: boolean): string {
  const lines = toml.split('\n');
  let section = '';
  let varsHeader = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    const header = /^\s*\[{1,2}\s*([^\]]+?)\s*\]{1,2}/.exec(line);
    if (header) {
      section = header[1] as string;
      if (section === 'env.production.vars') varsHeader = i;
      continue;
    }
    const code = line.trimStart();
    if (code.startsWith('#')) continue;
    const inVars = section === 'env.production.vars' && code.startsWith(KEY);
    const inline = section === 'env.production' && /^vars\s*=/.test(code);
    if ((inVars || inline) && ASSIGNMENT.test(line)) {
      lines[i] = line.replace(ASSIGNMENT, (_, head: string) => `${head}"${paused}"`);
      return lines.join('\n');
    }
  }
  if (varsHeader < 0) throw new Error(`no [env.production.vars] with ${KEY} in wrangler.toml`);
  const eol = (lines[varsHeader] as string).endsWith('\r') ? '\r' : '';
  lines.splice(varsHeader + 1, 0, `${KEY} = "${paused}"${eol}`);
  return lines.join('\n');
}

export interface PauseDeps {
  wranglerFile?: string;
  deploy?: (command: string) => number;
  print?: (message: string) => void;
}

const runDeploy = (command: string): number =>
  spawnSync(command, { cwd: REPO_ROOT, stdio: 'inherit', shell: true }).status ?? 1;

export function main(argv: readonly string[], deps: PauseDeps = {}): number {
  const [mode, ...flags] = argv;
  if ((mode !== 'on' && mode !== 'off') || flags.some((f) => f !== '--deploy')) {
    throw new Error('usage: admin:pause on|off [--deploy]');
  }
  const file = deps.wranglerFile ?? WRANGLER_FILE;
  const print = deps.print ?? console.log;
  writeFileSync(file, setPaused(readFileSync(file, 'utf8'), mode === 'on'));
  print(`${KEY} is now ${mode === 'on'} for production in ${file}`);
  if (!flags.includes('--deploy')) {
    print(`Not deployed. To apply it run: ${DEPLOY_COMMAND}`);
    return 0;
  }
  const status = (deps.deploy ?? runDeploy)(DEPLOY_COMMAND);
  if (status !== 0) throw new Error(`deploy failed (exit ${status}); the file is changed but not live`);
  return 0;
}

if (isMain(import.meta.url)) runMain(async () => main(scriptArgs()));
