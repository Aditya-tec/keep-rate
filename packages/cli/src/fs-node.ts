// The Node adapter for core's FileSystem interface (read-only).
// - readLines splits on bytes, so a line over the cap is skipped without ever being buffered;
// - a trailing "\r" and a leading BOM are removed; invalid UTF-8 becomes U+FFFD;
// - EACCES / EPERM / EBUSY / ELOOP keep their `code` (core turns them into diagnostics); opening a
//   busy file (Windows) is retried a few times first;
// - a read the runtime itself forbids (Deno or `node --permission`) counts as "not there".
import { readSync } from 'node:fs';
import { type FileHandle, open, readdir, readlink, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { setImmediate as nextTurn, setTimeout as sleep } from 'node:timers/promises';
import { type FileSystem, type LineItem, TOO_LONG_LINE } from '@keeprate/core';

const CHUNK_BYTES = 1 << 19;
/** Every 4 MB the reader yields to the event loop, so timers (a spinner) still run. */
const CHUNKS_PER_TURN = 8;
const BUSY_RETRIES = 3;

export function isSandboxDenial(error: unknown): boolean {
  const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown };
  return name === 'NotCapable' || code === 'ERR_ACCESS_DENIED';
}

/** Re-throws `error`, as ENOENT when the sandbox (not the file system) refused. */
function refuse(error: unknown): never {
  if (isSandboxDenial(error)) throw Object.assign(new Error('not available'), { code: 'ENOENT' });
  throw error;
}

async function openRetrying(file: string): Promise<FileHandle> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await open(file, 'r');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EBUSY' || attempt >= BUSY_RETRIES) refuse(error);
      await sleep(20 * (attempt + 1));
    }
  }
}

function decode(buffer: Buffer, from: number, to: number): string {
  const end = to > from && buffer[to - 1] === 13 ? to - 1 : to;
  return buffer.toString('utf8', from, end);
}

async function* readLines(file: string, maxLineBytes: number): AsyncGenerator<LineItem> {
  const handle = await openRetrying(file);
  // One buffer for the whole file; partial lines are copied out before the next read overwrites it.
  const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
  let carry: Buffer[] = [];
  let carried = 0;
  let skipping = false;
  let first = true;
  const emit = (line: string): string => {
    const out = first && line.charCodeAt(0) === 0xfeff ? line.slice(1) : line;
    first = false;
    return out;
  };
  let chunks = 0;
  try {
    for (;;) {
      if (++chunks % CHUNKS_PER_TURN === 0) await nextTurn();
      // Synchronous on purpose: on Windows thread-pool reads are several times slower, and a one-shot
      // tool loses nothing by blocking for half a megabyte.
      const bytesRead = readSync(handle.fd, buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      const chunk = buffer.subarray(0, bytesRead);
      let start = 0;
      while (start < chunk.length) {
        const newline = chunk.indexOf(10, start);
        const end = newline < 0 ? chunk.length : newline;
        if (!skipping && carried + (end - start) > maxLineBytes) {
          skipping = true;
          carry = [];
          carried = 0;
        }
        if (newline < 0) {
          if (!skipping) {
            carry.push(Buffer.from(chunk.subarray(start)));
            carried += end - start;
          }
          break;
        }
        if (skipping) {
          skipping = false;
          first = false;
          yield TOO_LONG_LINE;
        } else if (carried > 0) {
          carry.push(chunk.subarray(start, end));
          const whole = Buffer.concat(carry);
          carry = [];
          carried = 0;
          yield emit(decode(whole, 0, whole.length));
        } else {
          yield emit(decode(chunk, start, end));
        }
        start = newline + 1;
      }
    }
    if (skipping) yield TOO_LONG_LINE;
    else if (carried > 0) {
      const whole = Buffer.concat(carry);
      yield emit(decode(whole, 0, whole.length));
    }
  } finally {
    await handle.close();
  }
}

export const nodeFs: FileSystem = {
  async list(dir) {
    const entries = await readdir(dir, { withFileTypes: true }).catch(refuse);
    return entries.map((entry) => ({
      name: entry.name,
      kind: entry.isSymbolicLink()
        ? 'symlink'
        : entry.isDirectory()
          ? 'dir'
          : entry.isFile()
            ? 'file'
            : 'other',
    }));
  },
  async stat(file) {
    const s = await stat(file).catch(refuse);
    return {
      size: s.size,
      mtimeMs: s.mtimeMs,
      birthtimeMs: s.birthtimeMs,
      isFile: s.isFile(),
      isDir: s.isDirectory(),
    };
  },
  async readText(file, capBytes) {
    const handle = await openRetrying(file);
    try {
      const { size } = await handle.stat();
      const buffer = Buffer.alloc(Math.min(size, capBytes));
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      return { text: buffer.toString('utf8', 0, length), truncated: size > capBytes };
    } finally {
      await handle.close();
    }
  },
  readLines: (file, { maxLineBytes }) => readLines(file, maxLineBytes),
  realpath: (file) => realpath(file).catch(refuse),
  readlink: (file) => readlink(file).catch(refuse),
  join: (...parts) => path.join(...parts),
  dirname: (file) => path.dirname(file),
  basename: (file) => path.basename(file),
};
