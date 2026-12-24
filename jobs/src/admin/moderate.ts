// pnpm admin:moderate <skill|sig|net> <target> <flag|exclude|clear> --reason "..." (spec 8.6, SR-27).
// Run by the owner only, with the D1 variables of the database to change.
import { appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { isValidSkillId } from '@keeprate/protocol';
import { type D1Options, d1Raw } from '../lib/d1';
import { writeText } from '../lib/files';
import { isMain, runMain, scriptArgs } from '../lib/main';
import { REPO_ROOT } from '../lib/paths';

export const LOG_FILE = join(REPO_ROOT, 'data', 'moderation-log.md');
export const LOG_HEADER =
  '# Moderation log\n\n| Date (UTC) | Target type | Target | Action | Reason |\n|---|---|---|---|---|\n';
const REASON_MAX = 500;
const USAGE =
  'usage: admin:moderate <skill|sig|net> <target> <flag|exclude|clear> --reason "..." (net target: YYYY-Qn:bucket)';

export type TargetType = 'skill' | 'sig' | 'net';
export type Action = 'flag' | 'exclude' | 'clear';

export interface Moderation {
  targetType: TargetType;
  target: string;
  action: Action;
  reason: string;
}

const isBucket = (t: string) => /^(?:0|[1-9]\d{0,4})$/.test(t) && Number(t) <= 65_535;

const TARGETS: Record<TargetType, (target: string) => boolean> = {
  skill: (t) => isValidSkillId(t),
  sig: (t) => /^[0-9a-f]{16}$/.test(t),
  // Buckets are re-keyed every quarter, so a target names both (ADR-022).
  net: (t) => {
    const match = /^\d{4}-Q[1-4]:(.+)$/.exec(t);
    return match !== null && isBucket(match[1] as string);
  },
};

export function parseModeration(argv: readonly string[]): Moderation {
  const positional: string[] = [];
  let reason: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === '--reason') reason = argv[++i];
    else if (arg.startsWith('--reason=')) reason = arg.slice('--reason='.length);
    else if (arg.startsWith('--')) throw new Error(USAGE);
    else positional.push(arg);
  }
  const [targetType, target, action, ...rest] = positional;
  if (
    !target ||
    rest.length > 0 ||
    (targetType !== 'skill' && targetType !== 'sig' && targetType !== 'net')
  ) {
    throw new Error(USAGE);
  }
  if (action !== 'flag' && action !== 'exclude' && action !== 'clear') throw new Error(USAGE);
  // A bare bucket number can still be cleared, but no longer added.
  const oldNet = targetType === 'net' && action === 'clear' && isBucket(target);
  if (!oldNet && !TARGETS[targetType](target)) throw new Error(`not a valid ${targetType} target`);
  // One printable line: it is stored and published.
  const clean = (reason ?? '')
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean === '') throw new Error(`a --reason is required. ${USAGE}`);
  if (clean.length > REASON_MAX) throw new Error(`the reason is longer than ${REASON_MAX} characters`);
  return { targetType, target, action, reason: clean };
}

const cell = (text: string) => text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/</g, '&lt;');

export function logLine(entry: Moderation, createdAt: string): string {
  return `| ${createdAt} | ${entry.targetType} | ${cell(entry.target)} | ${entry.action} | ${cell(entry.reason)} |\n`;
}

/** Writes the row to D1, then appends it to the public log (only applied actions are logged). */
export async function moderate(
  entry: Moderation,
  options: { d1?: D1Options; logFile?: string; now?: Date } = {},
): Promise<void> {
  const createdAt = (options.now ?? new Date()).toISOString();
  await d1Raw(
    'INSERT INTO moderation (created_at, target_type, target, action, reason) VALUES (?, ?, ?, ?, ?)',
    [createdAt, entry.targetType, entry.target, entry.action, entry.reason],
    options.d1,
  );
  const file = options.logFile ?? LOG_FILE;
  if (!existsSync(file)) writeText(file, LOG_HEADER);
  appendFileSync(file, logLine(entry, createdAt));
}

export async function main(
  argv: readonly string[],
  options: { d1?: D1Options; logFile?: string; now?: Date } = {},
): Promise<number> {
  const entry = parseModeration(argv);
  await moderate(entry, options);
  console.log(`${entry.action} ${entry.targetType} recorded and logged`);
  return 0;
}

if (isMain(import.meta.url)) runMain(() => main(scriptArgs()));
