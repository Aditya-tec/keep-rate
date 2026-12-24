// Parses the command line and runs one command. Returns the exit code (spec 6.7); never calls exit.
import { parseArgs, USAGE } from './args';
import { doctorCommand } from './commands/doctor';
import { forgetCommand, whoamiCommand } from './commands/identity';
import { privacyCommand } from './commands/privacy';
import { reportCommand } from './commands/report';
import { shareCommand } from './commands/share';
import type { Context, Io } from './context';
import { CliError, EXIT } from './errors';
import { resolveEndpoints } from './origins';
import { readEnv } from './paths';
import { colorEnabled, paint } from './terminal';

const UNEXPECTED =
  'Something went wrong. Run "npx keeprate-cli doctor --redacted" and add its output to a bug report.';

export async function run(io: Io): Promise<number> {
  const print = (text = '') => void io.out.write(`${text}\n`);
  const warn = (text: string) => void io.err.write(`${text}\n`);
  try {
    const args = parseArgs(io.argv);
    const endpoints = resolveEndpoints(io.env, io.build);
    if (endpoints.overrides.length > 0) {
      const colors = paint(colorEnabled(io.env, io.err.isTTY));
      warn(colors.yellow(`WARNING: using non-default servers: ${endpoints.overrides.join(' ')}`));
    }
    const colors = paint(colorEnabled(io.env, io.out.isTTY));
    const context: Context = { io, endpoints, paint: colors, print, warn };
    switch (args.command) {
      case 'help':
        print(USAGE);
        return EXIT.ok;
      case 'version':
        print(io.build.version);
        return EXIT.ok;
      case 'report':
        return await reportCommand(context, args);
      case 'share':
        return await shareCommand(context, args);
      case 'whoami':
        return await whoamiCommand(context, args);
      case 'forget':
        return await forgetCommand(context, args);
      case 'doctor':
        return await doctorCommand(context, args);
      case 'privacy':
        return privacyCommand(context);
    }
  } catch (error) {
    if (error instanceof CliError) {
      warn(error.message);
      return error.exitCode;
    }
    const code = (error as { code?: unknown } | null)?.code;
    const known = typeof code === 'string' && /^[A-Z_]{1,40}$/.test(code);
    warn(known ? `${UNEXPECTED} (${code})` : UNEXPECTED);
    // Stacks name local paths: only on request.
    if (readEnv(io.env, 'KEEPRATE_DEBUG') === '1') warn(String((error as Error)?.stack ?? error));
    return EXIT.unexpected;
  }
}
