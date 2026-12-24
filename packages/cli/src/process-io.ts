// The real terminal, clock, network and process launcher.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { BUILD } from './build-info';
import type { Io } from './context';

/** One line from stdin; "" on Ctrl+C or end of input, so that the default answer is No. */
export function askLine(
  question: string,
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
): Promise<string> {
  return new Promise((resolve) => {
    const lines = createInterface({ input, output });
    let answer = '';
    lines.once('close', () => resolve(answer));
    lines.once('SIGINT', () => lines.close());
    lines.question(question, (line) => {
      answer = line;
      lines.close();
    });
  });
}

function currentDirectory(): string {
  try {
    return process.cwd();
  } catch {
    // A deleted folder, or not allowed to know (Deno without read access to it).
    return '';
  }
}

export function processIo(): Io {
  return {
    argv: process.argv.slice(2),
    env: process.env,
    cwd: currentDirectory(),
    platform: process.platform,
    out: { write: (text) => process.stdout.write(text), isTTY: process.stdout.isTTY === true },
    err: { write: (text) => process.stderr.write(text), isTTY: process.stderr.isTTY === true },
    stdinIsTTY: process.stdin.isTTY === true,
    ask: (question) => askLine(question),
    now: () => new Date(),
    fetch: (input, init) => fetch(input, init),
    spawn,
    build: BUILD,
  };
}
