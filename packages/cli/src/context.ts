// Everything a command touches outside its own code, so that tests can stand in for the terminal, the
// clock, the network and the browser launcher.
import type { SpawnOptions } from 'node:child_process';
import type { BuildInfo } from './build-info';
import type { Endpoints } from './origins';
import type { Env } from './paths';
import type { PowOptions } from './pow';
import type { OutputStream, Paint } from './terminal';

export interface Child {
  once(event: 'spawn', listener: () => void): unknown;
  once(event: 'error', listener: (error: Error) => void): unknown;
  unref(): void;
}

export type SpawnFn = (command: string, args: readonly string[], options: SpawnOptions) => Child;

export interface Io {
  argv: readonly string[];
  env: Env;
  cwd: string;
  platform: NodeJS.Platform;
  out: OutputStream;
  err: OutputStream;
  stdinIsTTY: boolean;
  /** Prints the question and resolves with one line ("" on end of input). */
  ask(question: string): Promise<string>;
  now(): Date;
  fetch: typeof fetch;
  spawn: SpawnFn;
  build: BuildInfo;
  /** Replaces the OS managed-settings directories (tests). */
  managedDirs?: readonly string[] | undefined;
  pow?: PowOptions | undefined;
}

export interface Context {
  io: Io;
  endpoints: Endpoints;
  /** Colours for stdout. */
  paint: Paint;
  /** Writes a line to stdout. */
  print(text?: string): void;
  /** Writes a line to stderr. */
  warn(text: string): void;
}
