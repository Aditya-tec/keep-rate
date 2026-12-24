// The reference adapter the CLI will start from.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorCode, type LineItem, TOO_LONG_LINE } from '../src';
import { nodeFs } from './helpers/node-fs';

let dir = '';
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'kr-fs-'));
});
afterAll(() => rm(dir, { recursive: true, force: true }));

async function linesOf(content: string | Buffer, maxLineBytes = 1 << 24): Promise<LineItem[]> {
  const file = path.join(dir, 'f.jsonl');
  await writeFile(file, content);
  const out: LineItem[] = [];
  for await (const line of nodeFs.readLines(file, { maxLineBytes })) out.push(line);
  return out;
}

describe('readLines', () => {
  it('splits lines, dropping CR and a leading BOM, keeping an unterminated tail', async () => {
    expect(await linesOf('\ufeffa\r\nb\n\nc')).toEqual(['a', 'b', '', 'c']);
    expect(await linesOf('')).toEqual([]);
    expect(await linesOf(Buffer.from([0x61, 0xff, 0x62, 0x0a]))).toEqual(['a\ufffdb']);
  });

  it('keeps lines that span several reads', async () => {
    const long = 'é'.repeat(400_000);
    expect(await linesOf(`x\n${long}\r\n${long}`)).toEqual(['x', long, long]);
  });

  it('marks lines over the cap without buffering them', async () => {
    const huge = 'y'.repeat(3 << 20);
    expect(await linesOf(`ab\n${huge}\ncd\n${huge}`, 4)).toEqual(['ab', TOO_LONG_LINE, 'cd', TOO_LONG_LINE]);
    expect(await linesOf('abcd\nabcde\nefgh', 4)).toEqual(['abcd', TOO_LONG_LINE, 'efgh']);
  });

  it('closes the file when the reader stops early', async () => {
    const file = path.join(dir, 'early.jsonl');
    await writeFile(file, 'a\nb\n');
    for await (const line of nodeFs.readLines(file, { maxLineBytes: 100 })) {
      expect(line).toBe('a');
      break;
    }
    await rm(file);
  });
});

describe('other operations', () => {
  it('reads with a cap and reports error codes', async () => {
    const file = path.join(dir, 't.txt');
    await writeFile(file, 'hello world');
    expect(await nodeFs.readText(file, 5)).toEqual({ text: 'hello', truncated: true });
    expect(await nodeFs.readText(file, 100)).toEqual({ text: 'hello world', truncated: false });
    await expect(nodeFs.readText(path.join(dir, 'none'), 5)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await nodeFs.stat(file)).toMatchObject({ size: 11, isFile: true, isDir: false });
    expect((await nodeFs.list(dir)).find((e) => e.name === 't.txt')?.kind).toBe('file');
    expect(errorCode(new Error('x'))).toBeUndefined();
    expect(errorCode(null)).toBeUndefined();
  });
});
