/** Filesystem snapshot and diff for the "only writes the listed files" test (SR-05). */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir, readlink } from 'node:fs/promises';
import path from 'node:path';

export interface SnapshotEntry {
  size: number;
  mtimeMs: number;
  /** sha256 of the content; `dir`, `link:<target>` or `unreadable` for non-files. */
  hash: string;
}

export interface TreeDiff {
  added: string[];
  removed: string[];
  changed: string[];
}

async function hashFile(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Uint8Array);
  return hash.digest('hex');
}

/**
 * Maps every entry under `dir` (relative path with `/`) to its state. Links are recorded, never followed.
 * Directories and links carry `mtimeMs: 0`, so only their creation, removal or retargeting shows up.
 */
export async function snapshotTree(dir: string): Promise<Map<string, SnapshotEntry>> {
  const out = new Map<string, SnapshotEntry>();
  const walk = async (current: string): Promise<void> => {
    let names: string[];
    try {
      names = await readdir(current);
    } catch {
      const rel = path.relative(dir, current).split(path.sep).join('/');
      out.set(rel || '.', { size: 0, mtimeMs: 0, hash: 'unreadable' });
      return;
    }
    for (const name of names.sort()) {
      const full = path.join(current, name);
      const rel = path.relative(dir, full).split(path.sep).join('/');
      const stat = await lstat(full);
      if (stat.isSymbolicLink()) {
        out.set(rel, { size: 0, mtimeMs: 0, hash: `link:${await readlink(full)}` });
      } else if (stat.isDirectory()) {
        out.set(rel, { size: 0, mtimeMs: 0, hash: 'dir' });
        await walk(full);
      } else {
        const hash = await hashFile(full).catch(() => 'unreadable');
        out.set(rel, { size: stat.size, mtimeMs: stat.mtimeMs, hash });
      }
    }
  };
  await walk(dir);
  return out;
}

export function diffTrees(
  before: ReadonlyMap<string, SnapshotEntry>,
  after: ReadonlyMap<string, SnapshotEntry>,
): TreeDiff {
  const added = [...after.keys()].filter((k) => !before.has(k)).sort();
  const removed = [...before.keys()].filter((k) => !after.has(k)).sort();
  const changed = [...after]
    .filter(([key, b]) => {
      const a = before.get(key);
      return a !== undefined && (a.size !== b.size || a.mtimeMs !== b.mtimeMs || a.hash !== b.hash);
    })
    .map(([key]) => key)
    .sort();
  return { added, removed, changed };
}
