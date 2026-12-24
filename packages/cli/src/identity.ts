// Spec 4.6: the install secret, in `<config>/keeprate/identity.json`. Only `share` creates it, only
// `forget` removes it, and it is never printed.
import { randomBytes } from 'node:crypto';
import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { generateSecret, parseSecret } from '@keeprate/protocol';
import { CliError, EXIT } from './errors';
import { privateDir, writePrivate } from './files';
import { isSandboxDenial } from './fs-node';

export interface Identity {
  v: 1;
  secret: string;
  createdAt: string;
  contributor?: number;
}

export type StoredIdentity = { kind: 'none' } | { kind: 'damaged' } | { kind: 'ok'; identity: Identity };

const MAX_BYTES = 4096;

export function isContributor(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 1_000_000_000;
}

function parse(text: string): Identity | undefined {
  let value: Partial<Record<string, unknown>> | null;
  try {
    value = JSON.parse(text) as typeof value;
  } catch {
    return undefined;
  }
  if (value?.v !== 1 || !parseSecret(value.secret)) return undefined;
  const { secret, createdAt, contributor } = value;
  if (typeof createdAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(createdAt)) return undefined;
  return {
    v: 1,
    secret: secret as string,
    createdAt,
    ...(isContributor(contributor) ? { contributor } : {}),
  };
}

export async function readIdentity(file: string): Promise<StoredIdentity> {
  try {
    if ((await stat(file)).size > MAX_BYTES) return { kind: 'damaged' };
    const identity = parse(await readFile(file, 'utf8'));
    return identity ? { kind: 'ok', identity } : { kind: 'damaged' };
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR' || isSandboxDenial(error)) return { kind: 'none' };
    throw new CliError(EXIT.unexpected, `Could not read the KeepRate identity file (${code ?? 'error'}).`);
  }
}

const serialise = (identity: Identity): string => `${JSON.stringify(identity)}\n`;

/** Creates the identity. An existing file is never overwritten. */
export async function createIdentity(file: string, now: Date): Promise<Identity> {
  const identity: Identity = {
    v: 1,
    secret: generateSecret(randomBytes(32)),
    createdAt: now.toISOString(),
  };
  await privateDir(path.dirname(file));
  await writeFile(file, serialise(identity), { mode: 0o600, flag: 'wx' });
  return identity;
}

export const saveIdentity = (file: string, identity: Identity): Promise<void> =>
  writePrivate(file, serialise(identity));

export const deleteIdentity = (file: string): Promise<void> => rm(file, { force: true });
