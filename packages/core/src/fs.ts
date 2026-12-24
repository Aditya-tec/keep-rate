// Spec 5: the only way core touches the machine. The CLI injects a Node adapter, the browser mode a
// File-based one. Every method may reject (preferably with a `code` such as ENOENT or EACCES); core
// turns failures into diagnostics and never lets them reach the caller.

export type EntryKind = 'file' | 'dir' | 'symlink' | 'other';

export interface DirEntry {
  name: string;
  /** Windows junctions count as `symlink`. */
  kind: EntryKind;
}

export interface FileStat {
  size: number;
  mtimeMs: number;
  /** Omit it (or give 0) when the platform does not record a creation time. */
  birthtimeMs?: number | undefined;
  isFile: boolean;
  isDir: boolean;
}

export interface TextRead {
  /** UTF-8 decoded, invalid bytes replaced by U+FFFD. */
  text: string;
  /** True when the file is larger than the cap. */
  truncated: boolean;
}

/** Yielded instead of a line longer than `maxLineBytes`; the adapter must not buffer such a line. */
export interface TooLongLine {
  readonly tooLong: true;
}

export const TOO_LONG_LINE: TooLongLine = Object.freeze({ tooLong: true });

/** A line without its "\n" (a trailing "\r" or a leading BOM may be left in), or the too-long marker. */
export type LineItem = string | TooLongLine;

export interface ReadLinesOptions {
  maxLineBytes: number;
}

export interface FileSystem {
  list(dir: string): Promise<DirEntry[]>;
  /** Follows links. */
  stat(path: string): Promise<FileStat>;
  readText(path: string, capBytes: number): Promise<TextRead>;
  readLines(path: string, options: ReadLinesOptions): AsyncIterable<LineItem>;
  /** Canonical path. Rejects with ELOOP for link cycles and ENOENT for dangling links. */
  realpath(path: string): Promise<string>;
  readlink?(path: string): Promise<string>;
  join(...parts: string[]): string;
  dirname(path: string): string;
  basename(path: string): string;
}

/** The `code` of a Node-style error, when there is one. */
export function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' ? code : undefined;
}
