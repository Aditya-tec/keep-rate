import type { Diagnostics } from './diagnostics';
import { type DirEntry, errorCode, type FileSystem } from './fs';
import type { Limits } from './types';

export const DAY_MS = 86_400_000;

export interface Context {
  fs: FileSystem;
  diags: Diagnostics;
  limits: Limits;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function byString(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Runs `fn` over `items` with at most `limit` calls in flight; results keep the input order. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      out[index] = await fn(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return out;
}

/** Directory entries sorted by name; [] (plus a diagnostic unless it is simply missing) on failure. */
export async function safeList(ctx: Context, dir: string): Promise<DirEntry[]> {
  try {
    const entries = await ctx.fs.list(dir);
    return [...entries].sort((a, b) => byString(a.name, b.name));
  } catch (error) {
    ctx.diags.fromError(error, dir);
    return [];
  }
}

export async function statKind(ctx: Context, path: string): Promise<'file' | 'dir' | 'other' | 'missing'> {
  try {
    const stat = await ctx.fs.stat(path);
    return stat.isFile ? 'file' : stat.isDir ? 'dir' : 'other';
  } catch (error) {
    ctx.diags.fromError(error, path);
    return 'missing';
  }
}

export interface FileRead {
  /** The file exists (it may still be unreadable). */
  found: boolean;
  /** Undefined when missing or unreadable. */
  text: string | undefined;
  truncated: boolean;
}

export async function readFile(ctx: Context, path: string, cap: number): Promise<FileRead> {
  try {
    const { text, truncated } = await ctx.fs.readText(path, cap);
    return { found: true, text: text.charCodeAt(0) === 0xfeff ? text.slice(1) : text, truncated };
  } catch (error) {
    ctx.diags.fromError(error, path);
    const code = errorCode(error);
    return { found: code !== 'ENOENT' && code !== 'ENOTDIR', text: undefined, truncated: false };
  }
}

/** realpath, or the path itself when that fails: used only to recognise the same file twice. */
export async function canonical(ctx: Context, path: string): Promise<string> {
  try {
    return await ctx.fs.realpath(path);
  } catch {
    return path;
  }
}

/** Parses JSON, returning undefined instead of throwing. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Epoch ms from an ISO string or a number. */
export function parseTime(value: unknown): number | null {
  const ms = typeof value === 'string' ? Date.parse(value) : typeof value === 'number' ? value : Number.NaN;
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

/**
 * An absolute path on a local disk. UNC and device paths are refused on purpose: listing
 * `\\server\share` from a path found in a file would open a network connection.
 */
export function isLocalAbsolute(path: string): boolean {
  // Windows reads "\/" and "/\" as a UNC prefix too, so any two leading separators are refused.
  if (/^[\\/]{2}/.test(path)) return false;
  return path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path);
}

const OWNER_REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;

/** `owner/repo`, or null for anything else (URLs with credentials never pass). */
export function ownerRepo(value: unknown): string | null {
  if (typeof value !== 'string' || !OWNER_REPO.test(value)) return null;
  return /\/\.\.?$/.test(value) ? null : value;
}

const GITHUB_URL =
  /^(?:(?:https?|git|ssh):\/\/)?(?:[^@/\s]*@)?github\.com[/:]([^/\s]+)\/([^/\s#?]+?)(?:\.git)?\/?$/i;

/** owner/repo of a github.com URL; user info (which may hold a token) is discarded. */
export function githubRepo(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 500) return null;
  const match = GITHUB_URL.exec(value);
  return match ? ownerRepo(`${match[1]}/${match[2]}`) : null;
}
