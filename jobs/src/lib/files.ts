import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export function writeText(path: string, content: string | Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

/** Compact JSON with a trailing newline. */
export function writeJson(path: string, value: unknown): void {
  writeText(path, `${JSON.stringify(value)}\n`);
}

/** Parsed JSON, or undefined when the file is missing or not JSON. */
export function readJsonIfExists<T>(path: string): T | undefined {
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

/** `$GITHUB_OUTPUT` (a no-op outside GitHub Actions). Values must be single-line. */
export function setOutput(
  name: string,
  value: string,
  env: Record<string, string | undefined> = process.env,
): void {
  if (!env.GITHUB_OUTPUT) return;
  if (/[\r\n]/.test(name + value)) throw new Error('outputs must be single-line');
  appendFileSync(env.GITHUB_OUTPUT, `${name}=${value}\n`);
}
