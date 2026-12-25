// core's FileSystem (spec 5, 9.6) over files the user picked in the browser. Only picked files exist. Nothing
// is read until core asks for it. Transcripts are streamed and split on bytes, so a line over the cap is never
// held in memory, and at most MAX_OPEN_FILES files are being read at once. Picked files have no links.
import {
  type DirEntry,
  type FileStat,
  type FileSystem,
  type LineItem,
  type ReadLinesOptions,
  type TextRead,
  TOO_LONG_LINE,
} from '@keeprate/core';

/** The made-up home the picked folders are mounted in. */
export const HOME = '/kr-home';
export const CONFIG_DIR = `${HOME}/.claude`;
export const AGENTS_DIR = `${HOME}/.agents`;
export const MAX_OPEN_FILES = 4;

export interface VirtualFile {
  /** Absolute path below HOME. */
  path: string;
  file: Blob;
  mtimeMs: number;
  /** Came from the ~/.agents folder input, with nothing to show that Claude Code has it. */
  unconfirmed?: boolean;
}

export function normalisePath(path: string): string {
  const text = path.replaceAll('\\', '/');
  const out: string[] = [];
  for (const part of text.split('/')) {
    if (part === '..') out.pop();
    else if (part !== '' && part !== '.') out.push(part);
  }
  return `${text.startsWith('/') ? '/' : ''}${out.join('/')}`;
}

const PLUGIN_PATH = /\/plugins\/(cache|marketplaces)\/(.*)$/;

/**
 * Plugin metadata holds absolute paths of the machine that wrote it (installPath). Those are mapped into the
 * picked folder. Every other path outside the made-up home simply does not exist.
 */
export function toVirtual(path: string): string {
  const normal = normalisePath(path);
  if (normal === HOME || normal.startsWith(`${HOME}/`)) return normal;
  const found = PLUGIN_PATH.exec(normal);
  return found ? `${CONFIG_DIR}/plugins/${found[1]}/${found[2]}` : normal;
}

const fsError = (code: string): Error => Object.assign(new Error(code), { code });

/** A picked file that changed or vanished since it was picked cannot be read any more. */
function readFailure(error: unknown): unknown {
  const name = (error as { name?: unknown } | null | undefined)?.name;
  if (name === 'NotReadableError' || name === 'NotFoundError') return fsError('EBUSY');
  if (name === 'SecurityError') return fsError('EACCES');
  return error;
}

/**
 * Lines of a byte stream without their "\n" (a trailing "\r" and a leading BOM are removed). A line over
 * `maxLineBytes` yields TOO_LONG_LINE and is dropped as it arrives. Invalid UTF-8 becomes U+FFFD.
 */
export async function* splitLines(
  stream: ReadableStream<Uint8Array>,
  maxLineBytes: number,
): AsyncGenerator<LineItem> {
  const reader = stream.getReader();
  // Lines are decoded only once they are whole: a "\n" byte is never part of a longer UTF-8 sequence.
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  let carry: Uint8Array[] = [];
  let carried = 0;
  let skipping = false;
  let first = true;

  const clean = (text: string): string => {
    let line = text.endsWith('\r') ? text.slice(0, -1) : text;
    if (first && line.charCodeAt(0) === 0xfeff) line = line.slice(1);
    first = false;
    return line;
  };
  const withCarry = (last: Uint8Array): string => {
    const whole = new Uint8Array(carried + last.length);
    let at = 0;
    for (const part of carry) {
      whole.set(part, at);
      at += part.length;
    }
    whole.set(last, at);
    carry = [];
    carried = 0;
    return decoder.decode(whole);
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      let start = 0;
      while (start < value.length) {
        const newline = value.indexOf(10, start);
        const end = newline < 0 ? value.length : newline;
        if (!skipping && carried + (end - start) > maxLineBytes) {
          skipping = true;
          carry = [];
          carried = 0;
        }
        if (newline < 0) {
          if (!skipping) {
            carry.push(value.slice(start));
            carried += end - start;
          }
          break;
        }
        if (skipping) {
          skipping = false;
          first = false;
          yield TOO_LONG_LINE;
        } else if (carried > 0) {
          yield clean(withCarry(value.subarray(start, end)));
        } else {
          // All whole lines left in this chunk are decoded in one call. None can be over the cap when
          // together they are not.
          const last = value.lastIndexOf(10);
          if (last - start <= maxLineBytes) {
            for (const line of decoder.decode(value.subarray(start, last)).split('\n')) yield clean(line);
            start = last + 1;
            continue;
          }
          yield clean(decoder.decode(value.subarray(start, end)));
        }
        start = newline + 1;
      }
    }
    if (skipping) yield TOO_LONG_LINE;
    else if (carried > 0) yield clean(withCarry(new Uint8Array(0)));
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** Lets `size` callers in at a time; the rest wait in order. */
class Gate {
  private readonly waiting: (() => void)[] = [];

  constructor(private free: number) {}

  async enter(): Promise<void> {
    if (this.free > 0) {
      this.free--;
      return;
    }
    await new Promise<void>((resolve) => this.waiting.push(resolve));
  }

  leave(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.free++;
  }
}

export class BrowserFs implements FileSystem {
  private readonly files = new Map<string, VirtualFile>();
  private readonly dirs = new Map<string, Map<string, 'file' | 'dir'>>();
  private readonly gate = new Gate(MAX_OPEN_FILES);
  private open = 0;
  /** The most files that were being read at the same time. */
  peakOpen = 0;
  filesRead = 0;
  /** Picked files that could not be read (usually because they changed after they were picked). */
  readonly unreadable = new Set<string>();

  constructor(
    files: readonly VirtualFile[],
    private readonly onRead?: (filesRead: number) => void,
  ) {
    this.directory(CONFIG_DIR);
    for (const entry of files) this.add(entry);
  }

  private directory(path: string): Map<string, 'file' | 'dir'> {
    let children = this.dirs.get(path);
    if (children) return children;
    children = new Map();
    this.dirs.set(path, children);
    const slash = path.lastIndexOf('/');
    if (slash > 0) this.directory(path.slice(0, slash)).set(path.slice(slash + 1), 'dir');
    return children;
  }

  private add(entry: VirtualFile): void {
    const path = normalisePath(entry.path);
    if (!path.startsWith(`${HOME}/`) || this.files.has(path) || this.dirs.has(path)) return;
    const slash = path.lastIndexOf('/');
    this.directory(path.slice(0, slash)).set(path.slice(slash + 1), 'file');
    this.files.set(path, entry);
  }

  /** Where a file came from is kept with the file: its path says nothing about that. */
  isUnconfirmed(path: string): boolean {
    return this.files.get(toVirtual(path))?.unconfirmed === true;
  }

  private file(path: string): VirtualFile {
    const virtual = toVirtual(path);
    const entry = this.files.get(virtual);
    if (!entry) throw fsError(this.dirs.has(virtual) ? 'EISDIR' : 'ENOENT');
    return entry;
  }

  private async enter(): Promise<void> {
    await this.gate.enter();
    this.open++;
    this.peakOpen = Math.max(this.peakOpen, this.open);
  }

  private leave(path: string, failed: boolean): void {
    this.open--;
    this.gate.leave();
    if (failed) this.unreadable.add(path);
    this.filesRead++;
    this.onRead?.(this.filesRead);
  }

  // Core takes `join` off the object, so the path helpers must not use `this`.
  readonly join = (...parts: string[]): string => normalisePath(parts.join('/'));
  readonly dirname = (path: string): string => {
    const normal = normalisePath(path);
    return normal.slice(0, Math.max(normal.lastIndexOf('/'), normal.startsWith('/') ? 1 : 0)) || '.';
  };
  readonly basename = (path: string): string => {
    const normal = normalisePath(path);
    return normal.slice(normal.lastIndexOf('/') + 1);
  };

  async list(dir: string): Promise<DirEntry[]> {
    const path = toVirtual(dir);
    const children = this.dirs.get(path);
    if (!children) throw fsError(this.files.has(path) ? 'ENOTDIR' : 'ENOENT');
    return [...children].map(([name, kind]) => ({ name, kind }));
  }

  async stat(path: string): Promise<FileStat> {
    const virtual = toVirtual(path);
    const entry = this.files.get(virtual);
    if (entry) return { size: entry.file.size, mtimeMs: entry.mtimeMs, isFile: true, isDir: false };
    if (this.dirs.has(virtual)) return { size: 0, mtimeMs: 0, isFile: false, isDir: true };
    throw fsError('ENOENT');
  }

  async realpath(path: string): Promise<string> {
    const virtual = toVirtual(path);
    if (!this.files.has(virtual) && !this.dirs.has(virtual)) throw fsError('ENOENT');
    return virtual;
  }

  async readText(path: string, capBytes: number): Promise<TextRead> {
    const { file } = this.file(path);
    await this.enter();
    let failed = true;
    try {
      const bytes = await file.slice(0, capBytes).arrayBuffer();
      failed = false;
      return {
        text: new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes),
        truncated: file.size > capBytes,
      };
    } catch (error) {
      throw readFailure(error);
    } finally {
      this.leave(path, failed);
    }
  }

  async *readLines(path: string, { maxLineBytes }: ReadLinesOptions): AsyncGenerator<LineItem> {
    const { file } = this.file(path);
    await this.enter();
    let failed = false;
    try {
      yield* splitLines(file.stream(), maxLineBytes);
    } catch (error) {
      failed = true;
      throw readFailure(error);
    } finally {
      this.leave(path, failed);
    }
  }
}
