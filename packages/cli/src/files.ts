// KeepRate's own files (spec 6.4): private directory (0700), private files (0600), replaced atomically.
// On Windows the Unix modes have no effect; the per-user profile ACL protects them.
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function privateDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700).catch(() => {});
}

export async function writePrivate(file: string, data: string | Uint8Array): Promise<void> {
  await privateDir(path.dirname(file));
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    await writeFile(temporary, data, { mode: 0o600 });
    await chmod(temporary, 0o600).catch(() => {});
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

/** The file's bytes, or undefined when it is missing, unreadable or larger than `maxBytes`. */
export async function readSmall(file: string, maxBytes: number): Promise<Uint8Array | undefined> {
  try {
    if ((await stat(file)).size > maxBytes) return undefined;
    return new Uint8Array(await readFile(file));
  } catch {
    return undefined;
  }
}
