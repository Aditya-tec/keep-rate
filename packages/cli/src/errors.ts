// Spec 6.7 exit codes. A CliError carries a message that is safe to print: no file contents, no paths
// that were not typed by the user, no stack.

export const EXIT = {
  ok: 0,
  unexpected: 1,
  usage: 2,
  noData: 3,
  verification: 4,
  consent: 5,
  rejected: 6,
  unavailable: 7,
} as const;

export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export class CliError extends Error {
  override name = 'CliError';

  constructor(
    readonly exitCode: ExitCode,
    message: string,
  ) {
    super(message);
  }
}
