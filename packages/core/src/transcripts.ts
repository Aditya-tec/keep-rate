// Spec 5.3: stream transcripts and collect skill invocations, active days and (optionally) project dirs.
// The loop over lines is the hot path: most lines are only searched with indexOf, never parsed.
import type { ScanStats } from './types';
import { byString, type Context, canonical, DAY_MS, isRecord, mapLimit, safeList } from './util';

const SKILL_MARK = '"Skill"';
const COMMAND_OPEN = '<command-name>';
const COMMAND_CLOSE = '</command-name>';
const TIMESTAMP_KEY = '"timestamp":"';
const SPACED_TIMESTAMP_KEY = '"timestamp": "';
const CWD_KEY = '"cwd":"';
const VERSION = /"version":"(\d{1,4}\.\d{1,4}\.\d{1,4})"/;
const MAX_INVOKE_NAME_CHARS = 300;
/** Lines per file searched for the Claude Code version. */
const VERSION_LINES = 20;

export interface UseTally {
  count: number;
  last: number;
}

export interface TranscriptScan {
  /** Invocations inside the window, by invoke name (installed or not). */
  uses: Map<string, UseTally>;
  /** UTC day numbers that had activity in the window */
  days: Set<number>;
  oldest: number;
  newest: number;
  cwds: Set<string>;
  versions: Set<string>;
}

export interface ScanOptions {
  now: number;
  windowStart: number;
  /** Files last modified before this are not read (spec 5.1.7). */
  skipBefore: number;
  collectCwds: boolean;
}

export function newScan(): TranscriptScan {
  return {
    uses: new Map(),
    days: new Set(),
    oldest: Number.POSITIVE_INFINITY,
    newest: Number.NEGATIVE_INFINITY,
    cwds: new Set(),
    versions: new Set(),
  };
}

function parseRecord(line: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function timeOf(value: unknown): number {
  return typeof value === 'string' ? Date.parse(value) : Number.NaN;
}

/**
 * The line's own timestamp without parsing it. When the key occurs twice (a nested object has one too)
 * the line is parsed, so that the top-level value wins.
 */
function cheapTimestamp(line: string): number {
  const at = line.indexOf(TIMESTAMP_KEY);
  if (at < 0) {
    return line.indexOf(SPACED_TIMESTAMP_KEY) < 0 ? Number.NaN : timeOf(parseRecord(line)?.timestamp);
  }
  const start = at + TIMESTAMP_KEY.length;
  if (line.indexOf(TIMESTAMP_KEY, start) >= 0) return timeOf(parseRecord(line)?.timestamp);
  const end = line.indexOf('"', start);
  return end < 0 ? Number.NaN : Date.parse(line.slice(start, end));
}

/** The raw JSON string literal after `"cwd":`, or undefined. */
function rawCwd(line: string): string | undefined {
  const at = line.indexOf(CWD_KEY);
  if (at < 0) return undefined;
  const open = at + CWD_KEY.length - 1;
  for (let end = line.indexOf('"', open + 1); end >= 0; end = line.indexOf('"', end + 1)) {
    let slashes = 0;
    while (line[end - 1 - slashes] === '\\') slashes++;
    if (slashes % 2 === 0) return line.slice(open, end + 1);
  }
  return undefined;
}

export class LineReader {
  private readonly seen = new Set<string>();
  private lastCwd = '';

  constructor(
    private readonly scan: TranscriptScan,
    private readonly stats: ScanStats,
    private readonly options: ScanOptions,
  ) {}

  private inWindow(ts: number): boolean {
    return ts >= this.options.windowStart && ts <= this.options.now;
  }

  private record(name: unknown, ts: number, id: string | undefined): void {
    if (typeof name !== 'string') return;
    let invoke = name.trim();
    if (invoke.startsWith('/')) invoke = invoke.slice(1);
    if (invoke === '' || invoke.length > MAX_INVOKE_NAME_CHARS) return;
    let tally = this.scan.uses.get(invoke);
    if (!tally) {
      tally = { count: 0, last: 0 };
      this.scan.uses.set(invoke, tally);
    }
    if (ts > tally.last) tally.last = ts;
    // Resumed sessions copy earlier lines into a new file; an invocation counts once.
    if (id !== undefined) {
      const key = `${invoke}\n${id}`;
      if (this.seen.has(key)) return;
      this.seen.add(key);
    }
    tally.count++;
  }

  private commands(text: string, ts: number, uuid: unknown): void {
    let index = 0;
    for (let at = text.indexOf(COMMAND_OPEN); at >= 0; index++) {
      const start = at + COMMAND_OPEN.length;
      const end = text.indexOf(COMMAND_CLOSE, start);
      if (end < 0) return;
      this.record(text.slice(start, end), ts, typeof uuid === 'string' ? `${uuid}#${index}` : undefined);
      at = text.indexOf(COMMAND_OPEN, end);
    }
  }

  /** Skill tool calls in assistant lines; command tags typed by the user (never inside tool results). */
  private events(line: Record<string, unknown>, ts: number): void {
    const message = line.message;
    if (!isRecord(message)) return;
    const content = message.content;
    if (line.type === 'assistant') {
      if (!Array.isArray(content)) return;
      for (const block of content as unknown[]) {
        if (!isRecord(block) || block.type !== 'tool_use' || block.name !== 'Skill') continue;
        if (!isRecord(block.input)) continue;
        const id = typeof block.id === 'string' ? block.id : line.uuid;
        this.record(block.input.skill, ts, typeof id === 'string' ? id : undefined);
      }
    } else if (line.type === 'user' && line.isCompactSummary !== true) {
      if (typeof content === 'string') this.commands(content, ts, line.uuid);
      else if (Array.isArray(content)) {
        for (const block of content as unknown[]) {
          if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') {
            this.commands(block.text, ts, line.uuid);
          }
        }
      }
    }
  }

  private cwd(line: string, parsed: Record<string, unknown> | undefined): void {
    let value: unknown = parsed?.cwd;
    if (!parsed) {
      const raw = rawCwd(line);
      if (raw === undefined || raw === this.lastCwd) return;
      this.lastCwd = raw;
      // A second occurrence means a nested one exists; only the top-level value is a project.
      const nested = line.indexOf(CWD_KEY, line.indexOf(CWD_KEY) + 1) >= 0;
      value = nested ? parseRecord(line)?.cwd : parseRecord(`{"cwd":${raw}}`)?.cwd;
    }
    if (typeof value === 'string' && value !== '') this.scan.cwds.add(value);
  }

  /** Returns false when the line is not a whole JSON object (a candidate for a truncated last line). */
  read(line: string, number: number): boolean {
    this.stats.lines++;
    let parsed: Record<string, unknown> | undefined;
    let ts: number;
    if (line.indexOf(SKILL_MARK) >= 0 || line.indexOf(COMMAND_OPEN) >= 0) {
      this.stats.parsedLines++;
      parsed = parseRecord(line);
      if (!parsed) return false;
      ts = timeOf(parsed.timestamp);
      if (this.inWindow(ts)) this.events(parsed, ts);
    } else {
      this.stats.prefilterSkippedLines++;
      if (line.charCodeAt(0) !== 123 /* { */ || line.charCodeAt(line.length - 1) !== 125 /* } */) {
        return false;
      }
      ts = cheapTimestamp(line);
    }
    if (this.inWindow(ts)) {
      this.scan.days.add(Math.floor(ts / DAY_MS));
      if (ts < this.scan.oldest) this.scan.oldest = ts;
      if (ts > this.scan.newest) this.scan.newest = ts;
    }
    if (this.options.collectCwds) this.cwd(line, parsed);
    if (number < VERSION_LINES) {
      const version = VERSION.exec(line);
      if (version) this.scan.versions.add(version[1] as string);
    }
    return true;
  }
}

async function readTranscript(
  ctx: Context,
  reader: LineReader,
  stats: ScanStats,
  path: string,
  size: number,
): Promise<void> {
  const { maxLineBytes } = ctx.limits;
  let received = false;
  let number = 0;
  // An unreadable line followed by another is malformed; as the last line it was cut off mid-write.
  let pending = false;
  const flush = () => {
    if (pending) ctx.diags.add('malformed-line', path);
    pending = false;
  };
  try {
    for await (const item of ctx.fs.readLines(path, { maxLineBytes })) {
      received = true;
      if (typeof item !== 'string' || item.length > maxLineBytes) {
        flush();
        stats.tooLongLines++;
        ctx.diags.add('line-too-long', path);
        continue;
      }
      let line = item;
      // Cheap test first: trim only when an end is white space, a control character or a BOM.
      const first = line.charCodeAt(0);
      if (first <= 32 || first === 0xfeff || line.charCodeAt(line.length - 1) <= 32) line = line.trim();
      if (line === '') continue;
      flush();
      pending = !reader.read(line, number++);
    }
  } catch (error) {
    ctx.diags.fromError(error, path);
    if (!received) {
      stats.transcriptFilesFailed++;
      return;
    }
  }
  if (pending) ctx.diags.add('truncated-line', path);
  stats.transcriptFiles++;
  stats.bytesRead += size;
}

/** `projects/<enc-cwd>/*.jsonl` and `projects/<enc-cwd>/<session>/subagents/*.jsonl`. Links are skipped. */
async function transcriptPaths(ctx: Context, configDirs: readonly string[], stats: ScanStats) {
  const { join } = ctx.fs;
  const paths: string[] = [];
  const seen = new Set<string>();
  const jsonl = async (dir: string) => {
    const entries = await safeList(ctx, dir);
    for (const entry of entries) {
      if (entry.kind === 'file' && entry.name.endsWith('.jsonl')) paths.push(join(dir, entry.name));
    }
    return entries;
  };
  for (const configDir of configDirs) {
    const projects = join(configDir, 'projects');
    // Two profiles may share one transcript folder through a link.
    const real = await canonical(ctx, projects);
    if (seen.has(real)) continue;
    seen.add(real);
    for (const project of await safeList(ctx, projects)) {
      if (project.kind !== 'dir') continue;
      stats.projectDirs++;
      const dir = join(projects, project.name);
      for (const entry of await jsonl(dir)) {
        if (entry.kind === 'dir') await jsonl(join(dir, entry.name, 'subagents'));
      }
    }
  }
  return paths.sort(byString);
}

export async function scanTranscripts(
  ctx: Context,
  configDirs: readonly string[],
  stats: ScanStats,
  options: ScanOptions,
): Promise<TranscriptScan> {
  const scan = newScan();
  const reader = new LineReader(scan, stats, options);
  const paths = await transcriptPaths(ctx, configDirs, stats);
  const found = await mapLimit(paths, 32, async (path) => {
    try {
      const stat = await ctx.fs.stat(path);
      if (stat.mtimeMs < options.skipBefore) {
        stats.transcriptFilesSkippedOld++;
        return undefined;
      }
      return { path, size: stat.size };
    } catch (error) {
      ctx.diags.fromError(error, path);
      return undefined;
    }
  });
  const recent = found.filter((file) => file !== undefined);
  await mapLimit(recent, ctx.limits.transcriptConcurrency, (file) =>
    readTranscript(ctx, reader, stats, file.path, file.size),
  );
  return scan;
}
