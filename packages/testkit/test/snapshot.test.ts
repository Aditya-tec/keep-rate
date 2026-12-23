import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { diffTrees, makeClaudeHome, snapshotTree } from '../src/index';

describe('snapshotTree and diffTrees', () => {
  it('reports nothing for an untouched home', async () => {
    const home = await makeClaudeHome('skillssh-symlinked-with-lock');
    const before = await snapshotTree(home.home);
    expect(before.size).toBeGreaterThan(10);
    expect(diffTrees(before, await snapshotTree(home.home))).toEqual({ added: [], removed: [], changed: [] });
    await home.cleanup();
  });

  it('detects additions, removals, edits and touches', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'kr-snap-'));
    try {
      await mkdir(path.join(dir, 'sub'));
      await writeFile(path.join(dir, 'sub', 'edit.txt'), 'one');
      await writeFile(path.join(dir, 'gone.txt'), 'bye');
      await writeFile(path.join(dir, 'touch.txt'), 'same');
      const old = new Date('2026-01-01T00:00:00Z');
      for (const f of ['sub/edit.txt', 'touch.txt']) await utimes(path.join(dir, f), old, old);
      const before = await snapshotTree(dir);

      await writeFile(path.join(dir, 'sub', 'edit.txt'), 'two');
      await utimes(path.join(dir, 'sub', 'edit.txt'), old, old); // same size and mtime: only the hash differs
      await utimes(path.join(dir, 'touch.txt'), new Date(), new Date());
      await rm(path.join(dir, 'gone.txt'));
      await mkdir(path.join(dir, 'new-dir'));
      await writeFile(path.join(dir, 'new-dir', 'file'), '');

      expect(diffTrees(before, await snapshotTree(dir))).toEqual({
        added: ['new-dir', 'new-dir/file'],
        removed: ['gone.txt'],
        changed: ['sub/edit.txt', 'touch.txt'],
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('records links without following them', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'kr-snap-'));
    try {
      await mkdir(path.join(dir, 'real'));
      await writeFile(path.join(dir, 'real', 'f'), 'x');
      await symlink(path.join(dir, 'real'), path.join(dir, 'link'), 'junction');
      const snap = await snapshotTree(dir);
      expect(snap.get('link')?.hash).toMatch(/^link:/);
      expect([...snap.keys()].sort()).toEqual(['link', 'real', 'real/f']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
