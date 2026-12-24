// Colours, column layout and the other things that depend on the terminal (spec 6.2, 6.6).
import { sanitizeName } from '@keeprate/protocol';
import { type Env, readEnv, readEnvRaw } from './paths';

export interface OutputStream {
  write(text: string): unknown;
  isTTY: boolean;
}

/** NO_COLOR wins; FORCE_COLOR overrides the TTY test; otherwise colour only on a terminal. */
export function colorEnabled(env: Env, isTTY: boolean): boolean {
  if (readEnv(env, 'NO_COLOR') !== undefined) return false;
  const force = readEnvRaw(env, 'FORCE_COLOR');
  if (force !== undefined) return force !== '0' && force !== 'false';
  return isTTY && readEnv(env, 'TERM') !== 'dumb';
}

export interface Paint {
  bold(text: string): string;
  dim(text: string): string;
  yellow(text: string): string;
  cyan(text: string): string;
}

export function paint(enabled: boolean): Paint {
  const wrap = (open: number, close: number) => (text: string) =>
    enabled ? `\x1b[${open}m${text}\x1b[${close}m` : text;
  return { bold: wrap(1, 22), dim: wrap(2, 22), yellow: wrap(33, 39), cyan: wrap(36, 39) };
}

const ZERO_WIDTH = /^\p{M}$/u;
const WIDE =
  /^[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]$/u;

function charWidth(char: string): number {
  if (ZERO_WIDTH.test(char)) return 0;
  return WIDE.test(char) ? 2 : 1;
}

/** Columns a string takes: combining marks take none, East Asian wide characters and emoji take two. */
export function width(text: string): number {
  let total = 0;
  for (const char of text) total += charWidth(char);
  return total;
}

export function fit(text: string, columns: number): string {
  if (width(text) <= columns) return text;
  let out = '';
  let used = 0;
  for (const char of text) {
    used += charWidth(char);
    if (used > columns - 1) break;
    out += char;
  }
  return `${out}…`;
}

export const padRight = (text: string, columns: number): string =>
  text + ' '.repeat(Math.max(0, columns - width(text)));

export const padLeft = (text: string, columns: number): string =>
  ' '.repeat(Math.max(0, columns - width(text))) + text;

/** A path that is safe to print, with the home folder written as "~". */
export function displayPath(file: string, home: string): string {
  const slashes = (value: string) => value.replace(/\\/g, '/');
  const target = slashes(file);
  const root = slashes(home).replace(/\/+$/, '');
  // Windows paths are case-insensitive.
  const fold = (value: string) => (/^[A-Za-z]:/.test(root) ? value.toLowerCase() : value);
  const inHome = root !== '' && (fold(target) === fold(root) || fold(target).startsWith(`${fold(root)}/`));
  return (inHome ? `~${target.slice(root.length)}` : target)
    .split('/')
    .map((segment) => sanitizeName(segment))
    .join('/');
}

export const count = (value: number): string => value.toLocaleString('en-US');

/**
 * JSON that is safe on a terminal and still the same value: JSON.stringify leaves C1 controls, bidi and
 * zero-width characters as they are, so they are written as \uXXXX escapes.
 */
export function terminalJson(value: unknown): string {
  return (JSON.stringify(value, null, 2) ?? 'null').replace(
    /[\u007f-\u009f\u2028\u2029\p{Cf}\p{Default_Ignorable_Code_Point}]/gu,
    (char) =>
      Array.from(
        { length: char.length },
        (_, i) => `\\u${char.charCodeAt(i).toString(16).padStart(4, '0')}`,
      ).join(''),
  );
}

/** A one-line activity indicator on a terminal; does nothing otherwise. Returns the function that stops it. */
export function spinner(stream: OutputStream, enabled: boolean, text: string): () => void {
  if (!enabled) return () => {};
  const frames = '|/-\\';
  let frame = 0;
  stream.write(`${frames[0]} ${text}`);
  const timer = setInterval(() => {
    frame = (frame + 1) % frames.length;
    stream.write(`\r${frames[frame]} ${text}`);
  }, 120);
  return () => {
    clearInterval(timer);
    stream.write(`\r${' '.repeat(width(text) + 2)}\r`);
  };
}
