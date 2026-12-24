// A small argument parser (spec 6.1). Anything it does not know is a usage error (exit 2).
import { sanitizeName } from '@keeprate/protocol';
import { CliError, EXIT } from './errors';

export const COMMANDS = ['report', 'share', 'whoami', 'forget', 'doctor', 'privacy'] as const;
type Named = (typeof COMMANDS)[number];
export type Command = Named | 'help' | 'version';

export interface Args {
  command: Command;
  json: boolean;
  window: 7 | 14 | 30;
  configDirs: string[];
  allProjects: boolean;
  html: string | undefined;
  open: boolean;
  noReceipt: boolean;
  dryRun: boolean;
  confirm: string | undefined;
  remote: boolean;
  localOnly: boolean;
  redacted: boolean;
}

const SWITCHES = {
  '--json': 'json',
  '--all-projects': 'allProjects',
  '--open': 'open',
  '--no-receipt': 'noReceipt',
  '--dry-run': 'dryRun',
  '--remote': 'remote',
  '--local-only': 'localOnly',
  '--redacted': 'redacted',
} as const;

const VALUED: readonly string[] = ['--window', '--config-dir', '--html', '--confirm'];

const ALLOWED: Record<Named, readonly string[]> = {
  report: ['--json', '--window', '--config-dir', '--all-projects', '--html', '--open', '--no-receipt'],
  share: ['--dry-run', '--json', '--confirm', '--config-dir', '--all-projects'],
  whoami: ['--remote'],
  forget: ['--local-only'],
  doctor: ['--redacted', '--config-dir', '--all-projects'],
  privacy: [],
};

export const USAGE = `keeprate: which installed Claude Code skills you use, and what the unused ones cost.

Usage: npx keeprate-cli [command] [options]

  report (default)   Local report and receipt link. No network.
      --json                 machine-readable output (schema 1)
      --window 7|14|30       days to look at (default 30)
      --config-dir <path>    Claude config folder (repeatable)
      --all-projects         also read .claude/skills of other projects
      --html <file>          write an offline receipt with your real skill names
      --open                 open the receipt link in your browser
      --no-receipt           do not print a receipt link
      The receipt link holds short hashes of your skill names, private ones too: share it knowingly.
  share              Show exactly what would be sent, ask, then submit.
      --dry-run [--json]     print the payload and its sha256, send nothing
      --confirm <hash>       consent without a prompt (at least 16 hex characters)
      --config-dir, --all-projects
  whoami [--remote]  Your local identity; --remote shows what the server stores.
  forget             Delete your server data, then the local identity (--local-only).
  doctor             What was found and read (--redacted is safe to paste in an issue).
  privacy            The privacy promise and what is stored.

  --help, --version

Exit codes: 0 ok, 1 unexpected error, 2 usage, 3 no Claude data, 4 data verification failed,
5 consent not given, 6 rejected by the server, 7 unavailable, paused or pending.`;

export function usageError(message: string): CliError {
  return new CliError(EXIT.usage, `${message}\n\n${USAGE}`);
}

const isCommand = (value: string): value is Named => (COMMANDS as readonly string[]).includes(value);

function setValue(args: Args, flag: string, value: string): void {
  if (flag === '--config-dir') args.configDirs.push(value);
  else if (flag === '--html') args.html = value;
  else if (flag === '--confirm') args.confirm = value;
  else if (value === '7' || value === '14' || value === '30') args.window = Number(value) as Args['window'];
  else throw usageError('--window must be 7, 14 or 30');
}

export function parseArgs(argv: readonly string[]): Args {
  const args: Args = {
    command: 'report',
    json: false,
    window: 30,
    configDirs: [],
    allProjects: false,
    html: undefined,
    open: false,
    noReceipt: false,
    dryRun: false,
    confirm: undefined,
    remote: false,
    localOnly: false,
    redacted: false,
  };
  let command: Named | undefined;
  let meta: 'help' | 'version' | undefined;
  const used: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === '--help' || arg === '-h') meta = 'help';
    else if (arg === '--version' || arg === '-v') meta ??= 'version';
    else if (!arg.startsWith('-')) {
      if (arg === 'help' && !command) meta = 'help';
      else if (!isCommand(arg)) throw usageError(`Unknown argument: ${sanitizeName(arg)}`);
      else if (command) throw usageError(`Only one command at a time: ${command} ${arg}`);
      else command = arg;
    } else {
      const equals = arg.indexOf('=');
      const flag = equals < 0 ? arg : arg.slice(0, equals);
      used.push(flag);
      if (Object.hasOwn(SWITCHES, flag)) {
        if (equals >= 0) throw usageError(`${flag} takes no value`);
        args[SWITCHES[flag as keyof typeof SWITCHES]] = true;
      } else if (VALUED.includes(flag)) {
        const value = equals < 0 ? argv[++i] : arg.slice(equals + 1);
        if (!value || (equals < 0 && value.startsWith('--'))) throw usageError(`${flag} needs a value`);
        setValue(args, flag, value);
      } else {
        throw usageError(`Unknown option: ${sanitizeName(flag)}`);
      }
    }
  }

  if (meta) return { ...args, command: meta };
  args.command = command ?? 'report';
  const allowed = ALLOWED[command ?? 'report'];
  const wrong = used.find((flag) => !allowed.includes(flag));
  if (wrong) throw usageError(`${wrong} does not apply to "${args.command}"`);
  if (args.command === 'share') {
    if (args.json && !args.dryRun) throw usageError('share --json needs --dry-run');
    if (args.dryRun && args.confirm !== undefined) throw usageError('Use --dry-run or --confirm, not both');
  }
  if (args.open && args.noReceipt) throw usageError('--open needs the receipt link; drop --no-receipt');
  return args;
}
