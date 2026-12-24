// An in-memory FileSystem for edge cases that are hard to produce on disk: injected error codes, link
// loops, creation times, shuffled listings and arbitrary line streams.
import { type AnalyzeOptions, type DirEntry, type FileSystem, type LineItem, TOO_LONG_LINE } from '../../src';

export interface MemFile {
  content: string;
  /** Overrides the lines derived from `content`. */
  lines?: LineItem[];
  mtimeMs?: number;
  birthtimeMs?: number;
}

export interface MemLink {
  link: string;
}

export type MemEntry = string | MemFile | MemLink;

export interface MemFsOptions {
  now?: number;
  /** `"<op>:<path>"` or `"<path>"` (any operation) to an error code. */
  errors?: Record<string, string>;
  /** Reorders directory listings. */
  order?: <T>(items: T[]) => T[];
}

export interface MemFs extends FileSystem {
  /** Highest number of readLines iterators open at the same time. */
  maxOpen: () => number;
  /** Every path that was passed to list, stat, realpath, readText or readLines. */
  touched: Set<string>;
}

const DAY = 86_400_000;

function fail(code: string, path: string): never {
  throw Object.assign(new Error(`${code}: ${path}`), { code });
}

export function memFs(tree: Record<string, MemEntry>, options: MemFsOptions = {}): MemFs {
  const now = options.now ?? Date.parse('2026-12-20T12:00:00Z');
  const entries = new Map<string, MemEntry | 'dir'>();
  for (const [path, entry] of Object.entries(tree)) {
    entries.set(path, entry);
    for (let at = path.lastIndexOf('/'); at > 0; at = path.lastIndexOf('/', at - 1)) {
      entries.set(path.slice(0, at), 'dir');
    }
  }
  const touched = new Set<string>();
  let open = 0;
  let maxOpen = 0;

  const check = (op: string, path: string) => {
    touched.add(path);
    const code = options.errors?.[`${op}:${path}`] ?? options.errors?.[path];
    if (code) fail(code, path);
  };

  const resolve = (path: string, hops = 0): string => {
    let done = '';
    for (const part of path.split('/').filter((p) => p !== '' && p !== '.')) {
      done += `/${part}`;
      const entry = entries.get(done);
      if (entry === undefined) {
        const parent = entries.get(done.slice(0, done.lastIndexOf('/')));
        if (parent !== undefined && parent !== 'dir' && !(typeof parent === 'object' && 'link' in parent)) {
          fail('ENOTDIR', path);
        }
        fail('ENOENT', path);
      }
      if (typeof entry === 'object' && 'link' in entry) {
        if (hops > 20) fail('ELOOP', path);
        done = resolve(entry.link, hops + 1);
      }
    }
    return done || '/';
  };

  const file = (op: string, path: string): MemFile => {
    check(op, path);
    const entry = entries.get(resolve(path));
    if (entry === 'dir') fail('EISDIR', path);
    return typeof entry === 'string' ? { content: entry } : (entry as MemFile);
  };

  const linesOf = (value: MemFile): LineItem[] => {
    if (value.lines) return value.lines;
    const lines = value.content.split('\n');
    if (lines.at(-1) === '') lines.pop();
    return lines;
  };

  return {
    touched,
    maxOpen: () => maxOpen,
    async list(dir) {
      check('list', dir);
      const real = resolve(dir);
      if (entries.get(real) !== 'dir') fail('ENOTDIR', dir);
      const out: DirEntry[] = [];
      for (const [path, entry] of entries) {
        if (path === real || path.slice(0, path.lastIndexOf('/')) !== real) continue;
        const kind =
          entry === 'dir' ? 'dir' : typeof entry === 'object' && 'link' in entry ? 'symlink' : 'file';
        out.push({ name: path.slice(real.length + 1), kind });
      }
      return options.order ? options.order(out) : out;
    },
    async stat(path) {
      check('stat', path);
      const entry = entries.get(resolve(path));
      if (entry === 'dir') return { size: 0, mtimeMs: now - 45 * DAY, isFile: false, isDir: true };
      const value = typeof entry === 'string' ? { content: entry } : (entry as MemFile);
      return {
        size: value.content.length,
        // Skills default to long installed, transcripts to recently written.
        mtimeMs: value.mtimeMs ?? now - (path.endsWith('.jsonl') ? 1 : 45) * DAY,
        birthtimeMs: value.birthtimeMs,
        isFile: true,
        isDir: false,
      };
    },
    async readText(path, cap) {
      const { content } = file('read', path);
      return { text: content.slice(0, cap), truncated: content.length > cap };
    },
    readLines(path, { maxLineBytes }) {
      return (async function* () {
        const value = file('lines', path);
        open++;
        maxOpen = Math.max(maxOpen, open);
        try {
          let index = 0;
          for (const line of linesOf(value)) {
            // Lets other readers run, so concurrency is observable.
            await Promise.resolve();
            const after = options.errors?.[`after:${path}`];
            if (after && index++ === 1) fail(after, path);
            yield typeof line === 'string' && line.length > maxLineBytes ? TOO_LONG_LINE : line;
          }
        } finally {
          open--;
        }
      })();
    },
    async realpath(path) {
      check('realpath', path);
      return resolve(path);
    },
    join: (...parts) => parts.join('/').replace(/\/{2,}/g, '/'),
    dirname: (path) => path.slice(0, path.lastIndexOf('/')) || '/',
    basename: (path) => path.slice(path.lastIndexOf('/') + 1),
  };
}

export const NOW = new Date('2026-12-20T12:00:00Z');
export const daysAgo = (n: number) => NOW.getTime() - n * DAY;
export const iso = (n: number) => new Date(daysAgo(n)).toISOString();

export const skillMd = (name: string, description = `Does ${name} things.`, extra = '') =>
  `---\nname: ${name}\ndescription: ${description}\n${extra}---\n\nBody.\n`;

export const toolLine = (skill: string, days: number, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: 'assistant',
    cwd: '/h/code/app',
    version: '2.1.355',
    message: {
      content: [{ type: 'tool_use', id: `toolu_${skill}_${days}`, name: 'Skill', input: { skill } }],
    },
    timestamp: iso(days),
    ...extra,
  });

export const userLine = (content: unknown, days: number, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: 'user',
    cwd: '/h/code/app',
    message: { content },
    uuid: `u-${days}-${JSON.stringify(content).length}`,
    timestamp: iso(days),
    ...extra,
  });

export const command = (name: string) =>
  `<command-message>${name}</command-message>\n<command-name>/${name}</command-name>`;

/** analyze() options for a memory tree with HOME=/h, the default config dir and cwd /h/code/app. */
export function memOptions(fs: FileSystem, extra: Partial<AnalyzeOptions> = {}): AnalyzeOptions {
  return {
    fs,
    now: NOW,
    env: {
      home: '/h',
      configDirs: ['/h/.claude'],
      claudeJsonCandidates: ['/h/.claude.json'],
      cwd: '/h/code/app',
      agentsLockCandidates: ['/h/.agents/.skill-lock.json'],
      managedDirs: ['/etc/claude-code'],
    },
    windowDays: 30,
    allProjects: false,
    ...extra,
  };
}
