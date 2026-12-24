// Spec 6.9: a read the runtime refuses (Deno, node --permission) counts as "not there".
import { describe, expect, it, vi } from 'vitest';
import { nodeFs } from '../src/fs-node';
import { readIdentity } from '../src/identity';

vi.mock('node:fs/promises', async (original) => {
  const denied = async () => {
    throw Object.assign(new Error('denied'), { name: 'NotCapable' });
  };
  return {
    ...(await original<typeof import('node:fs/promises')>()),
    open: denied,
    readdir: denied,
    stat: denied,
    realpath: denied,
    readlink: denied,
  };
});

describe('a sandboxed runtime', () => {
  it('reports ENOENT for every refused read', async () => {
    const missing = { code: 'ENOENT' };
    await expect(nodeFs.list('x')).rejects.toMatchObject(missing);
    await expect(nodeFs.stat('x')).rejects.toMatchObject(missing);
    await expect(nodeFs.readText('x', 1)).rejects.toMatchObject(missing);
    await expect(nodeFs.realpath('x')).rejects.toMatchObject(missing);
    await expect(nodeFs.readlink?.('x')).rejects.toMatchObject(missing);
    const lines = nodeFs.readLines('x', { maxLineBytes: 1 })[Symbol.asyncIterator]();
    await expect(lines.next()).rejects.toMatchObject(missing);
  });

  it('has no identity it is not allowed to see', async () => {
    expect(await readIdentity('x')).toEqual({ kind: 'none' });
  });
});
