// The browser FileSystem of /try/ (spec 9.6): line splitting across chunk boundaries, CRLF, BOM, invalid
// UTF-8, the line cap, the read cap and the errors core expects.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type LineItem, TOO_LONG_LINE } from '@keeprate/core';
import { describe, expect, it } from 'vitest';
import { nodeFs } from '../../../packages/core/test/helpers/node-fs';
import {
  BrowserFs,
  CONFIG_DIR,
  HOME,
  MAX_OPEN_FILES,
  normalisePath,
  splitLines,
  toVirtual,
  type VirtualFile,
} from '../src/scripts/try/fs-browser';

const bytes = (text: string) => new TextEncoder().encode(text);

function streamOf(chunks: Iterable<Uint8Array>): ReadableStream<Uint8Array> {
  const iterator = chunks[Symbol.iterator]();
  return new ReadableStream({
    pull(controller) {
      const next = iterator.next();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
  });
}

function* cut(data: Uint8Array, size: number): Generator<Uint8Array> {
  for (let at = 0; at < data.length; at += size) yield data.slice(at, at + size);
}

async function lines(data: Uint8Array, chunk: number, cap = 1024): Promise<LineItem[]> {
  const out: LineItem[] = [];
  for await (const line of splitLines(streamOf(cut(data, chunk)), cap)) out.push(line);
  return out;
}

const file = (name: string, content: string | Uint8Array<ArrayBuffer>, mtimeMs = 1000): VirtualFile => ({
  path: `${CONFIG_DIR}/${name}`,
  file: new Blob([content]),
  mtimeMs,
});

describe('splitLines', () => {
  const text = 'one\r\ntwo ünï 🎉\n\nfour\r\nlast without newline';
  const expected = ['one', 'two ünï 🎉', '', 'four', 'last without newline'];

  it('gives the same lines however the stream is cut, even inside a character or a CRLF', async () => {
    const data = bytes(text);
    for (let chunk = 1; chunk <= data.length + 1; chunk++) {
      expect(await lines(data, chunk), `chunks of ${chunk}`).toEqual(expected);
    }
  });

  it('adds no empty line after a final newline, and none for an empty file', async () => {
    expect(await lines(bytes('a\nb\n'), 3)).toEqual(['a', 'b']);
    expect(await lines(bytes(''), 3)).toEqual([]);
    expect(await lines(bytes('\n'), 3)).toEqual(['']);
  });

  it('removes a BOM at the start of the file only', async () => {
    const data = new Uint8Array([0xef, 0xbb, 0xbf, ...bytes('first\n\uFEFFsecond\n')]);
    for (const chunk of [1, 2, 4, 64]) expect(await lines(data, chunk)).toEqual(['first', '\uFEFFsecond']);
  });

  it('replaces invalid UTF-8 without losing a line', async () => {
    const data = new Uint8Array([0x61, 0xff, 0xfe, 0x0a, 0xc3, 0x0a, 0x62, 0xc3, 0x28, 0x0a, 0x63]);
    for (const chunk of [1, 3, 64]) {
      expect(await lines(data, chunk)).toEqual(['a\uFFFD\uFFFD', '\uFFFD', 'b\uFFFD(', 'c']);
    }
  });

  it('allows a line of exactly the cap and drops a longer one', async () => {
    const data = bytes(`${'a'.repeat(8)}\n${'b'.repeat(9)}\nc\n${'d'.repeat(30)}\ne\n${'f'.repeat(12)}`);
    const want = ['a'.repeat(8), TOO_LONG_LINE, 'c', TOO_LONG_LINE, 'e', TOO_LONG_LINE];
    for (let chunk = 1; chunk <= 70; chunk++) {
      expect(await lines(data, chunk, 8), `chunks of ${chunk}`).toEqual(want);
    }
  });

  it('counts the cap in bytes, not characters', async () => {
    expect(await lines(bytes('éééé\nééééé\n'), 3, 8)).toEqual(['éééé', TOO_LONG_LINE]);
  });

  it('skips a line over 16 MB and reads the ones around it', async () => {
    const mega = new Uint8Array(1 << 20).fill(120);
    function* chunks() {
      yield bytes('before\n');
      for (let i = 0; i < 17; i++) yield mega;
      yield bytes('\nafter\n');
    }
    const out: LineItem[] = [];
    for await (const line of splitLines(streamOf(chunks()), 16 * 1024 * 1024)) out.push(line);
    expect(out).toEqual(['before', TOO_LONG_LINE, 'after']);
  });

  it('splits like the Node adapter for random input', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'kr-try-'));
    let seed = 7;
    const random = (below: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((seed / 2_147_483_648) * below);
    };
    const alphabet = [10, 10, 13, 65, 66, 0xc3, 0xa9, 0xff, 0xef, 0xbb, 0xbf];
    try {
      for (let round = 0; round < 60; round++) {
        const data = new Uint8Array(random(200)).map(() => alphabet[random(alphabet.length)] as number);
        const target = path.join(dir, 'data');
        await writeFile(target, data);
        const node: LineItem[] = [];
        for await (const line of nodeFs.readLines(target, { maxLineBytes: 12 })) node.push(line);
        expect(await lines(data, 1 + random(20), 12), `round ${round}: ${data.join(',')}`).toEqual(node);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('BrowserFs', () => {
  const fs = new BrowserFs([
    file('skills/a/SKILL.md', 'alpha', 1234),
    file('settings.json', '\uFEFF{}'),
    file('plugins/cache/m/p/1.0.0/skills/x/SKILL.md', 'x'),
    { path: '/outside/secret', file: new Blob(['no']), mtimeMs: 0 },
  ]);

  it('lists, stats and resolves only what was picked', async () => {
    expect(await fs.list(CONFIG_DIR)).toEqual([
      { name: 'skills', kind: 'dir' },
      { name: 'settings.json', kind: 'file' },
      { name: 'plugins', kind: 'dir' },
    ]);
    expect(await fs.stat(`${CONFIG_DIR}/skills/a/SKILL.md`)).toEqual({
      size: 5,
      mtimeMs: 1234,
      isFile: true,
      isDir: false,
    });
    expect(await fs.realpath(`${CONFIG_DIR}/skills/a/../a`)).toBe(`${CONFIG_DIR}/skills/a`);
    await expect(fs.stat('/outside/secret')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.realpath(`${HOME}/.claude.json`)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.list(`${CONFIG_DIR}/nothing`)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.list(`${CONFIG_DIR}/settings.json`)).rejects.toMatchObject({ code: 'ENOTDIR' });
    await expect(fs.readText('/etc/passwd', 100)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('maps the absolute plugin paths of the machine into the picked folder', async () => {
    for (const root of [
      'C:\\Users\\someone\\.claude\\plugins\\cache\\m\\p\\1.0.0',
      '/Users/someone/.claude/plugins/cache/m/p/1.0.0',
    ]) {
      expect((await fs.stat(root)).isDir).toBe(true);
      // Core takes join off the object, as here.
      const { join } = fs;
      expect((await fs.readText(join(root, 'skills', 'x', 'SKILL.md'), 100)).text).toBe('x');
    }
    expect(toVirtual('/Users/someone/private/notes.txt')).toBe('/Users/someone/private/notes.txt');
    expect(toVirtual(`${CONFIG_DIR}/plugins/cache/m`)).toBe(`${CONFIG_DIR}/plugins/cache/m`);
  });

  it('has POSIX path helpers that normalise', () => {
    expect(normalisePath('/a//b/./c/../d')).toBe('/a/b/d');
    expect(fs.join(CONFIG_DIR, 'skills', 'a')).toBe(`${CONFIG_DIR}/skills/a`);
    expect(fs.dirname(`${CONFIG_DIR}/skills/a`)).toBe(`${CONFIG_DIR}/skills`);
    expect(fs.basename(`${CONFIG_DIR}/skills/a/SKILL.md`)).toBe('SKILL.md');
  });

  it('decodes text, keeps the BOM for core and reports truncation', async () => {
    expect(await fs.readText(`${CONFIG_DIR}/settings.json`, 100)).toEqual({
      text: '\uFEFF{}',
      truncated: false,
    });
    expect(await fs.readText(`${CONFIG_DIR}/skills/a/SKILL.md`, 3)).toEqual({ text: 'alp', truncated: true });
  });

  it('reads at most four files at a time', async () => {
    const many = new BrowserFs(Array.from({ length: 30 }, (_, i) => file(`projects/p/${i}.jsonl`, `${i}\n`)));
    await Promise.all(
      Array.from({ length: 30 }, async (_, i) => {
        const target = `${CONFIG_DIR}/projects/p/${i}.jsonl`;
        if (i % 2) return many.readText(target, 100);
        for await (const line of many.readLines(target, { maxLineBytes: 100 })) expect(line).toBe(String(i));
      }),
    );
    expect(many.peakOpen).toBe(MAX_OPEN_FILES);
    expect(many.filesRead).toBe(30);
    expect(many.unreadable.size).toBe(0);
  });

  it('reports a file that changed after it was picked as busy', async () => {
    const gone = () => Promise.reject(new DOMException('changed', 'NotReadableError'));
    const broken = new Blob(['x']);
    Object.assign(broken, {
      slice: () => ({ arrayBuffer: gone }),
      stream: () => new ReadableStream({ pull: gone }),
    });
    const changed = new BrowserFs([{ path: `${CONFIG_DIR}/a.jsonl`, file: broken, mtimeMs: 0 }]);
    await expect(changed.readText(`${CONFIG_DIR}/a.jsonl`, 10)).rejects.toMatchObject({ code: 'EBUSY' });
    await expect(async () => {
      for await (const _ of changed.readLines(`${CONFIG_DIR}/a.jsonl`, { maxLineBytes: 10 })) void _;
    }).rejects.toMatchObject({ code: 'EBUSY' });
    expect(changed.unreadable.size).toBe(1);
  });
});
