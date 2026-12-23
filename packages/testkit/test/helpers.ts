import { lstat, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

/** Every file under `dir` (links are not followed). */
export async function listFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    const full = path.join(dir, name);
    const stat = await lstat(full);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) out.push(...(await listFiles(full)));
    else out.push(full);
  }
  return out;
}

/** Contents and relative paths of every file under `dir`. */
export async function dumpTree(dir: string): Promise<string> {
  const parts: string[] = [];
  for (const file of await listFiles(dir)) {
    parts.push(path.relative(dir, file), await readFile(file, 'utf8').catch(() => ''));
  }
  return parts.join('\n');
}
