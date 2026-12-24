import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** True when the module at `moduleUrl` is the script node/tsx was started with. */
export function isMain(moduleUrl: string, argv1: string | undefined = process.argv[1]): boolean {
  if (argv1 === undefined) return false;
  const norm = (p: string) => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));
  return norm(fileURLToPath(moduleUrl)) === norm(argv1);
}

/** Arguments after the script, without the literal "--" that pnpm may pass through. */
export function scriptArgs(argv: readonly string[] = process.argv.slice(2)): string[] {
  return argv.filter((arg) => arg !== '--');
}

/** Runs a script body; failures print the message (never a stack with arguments) and exit 1. */
export function runMain(body: () => Promise<number | undefined>): void {
  body().then(
    (code) => {
      process.exitCode = code ?? 0;
    },
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    },
  );
}
