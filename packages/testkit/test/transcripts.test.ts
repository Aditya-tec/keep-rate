import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeProjectDir, makeClaudeHome, makeTranscriptFile } from '../src/index';
import { listFiles } from './helpers';

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'kr-test-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const mix = { 'grill-me': 5, 'paperwork:pdf-wizard': 2, 'sql-sensei': 1 };

interface Parsed {
  timestamp?: string;
  type: string;
  message?: { content: unknown };
}

/** A minimal counter, independent of the generator. */
function count(text: string) {
  const uses: Record<string, number> = {};
  const days = new Set<string>();
  const lines = text.split('\n').filter(Boolean);
  const add = (name: string) => {
    uses[name] = (uses[name] ?? 0) + 1;
  };
  for (const raw of lines) {
    const line = JSON.parse(raw) as Parsed;
    if (line.timestamp) days.add(line.timestamp.slice(0, 10));
    const content = line.message?.content;
    if (line.type === 'user' && typeof content === 'string') {
      const command = /<command-name>\/([^<]+)<\/command-name>/.exec(content)?.[1];
      if (command) add(command);
    } else if (line.type === 'assistant' && Array.isArray(content)) {
      for (const block of content as Array<{ name?: string; input?: { skill?: string } }>) {
        if (block.name === 'Skill' && block.input?.skill) add(block.input.skill);
      }
    }
  }
  return { uses, days: days.size, lines: lines.length };
}

describe('makeTranscriptFile', () => {
  it('returns what the file really contains', async () => {
    const file = path.join(dir, 'nested', 'a.jsonl');
    const result = await makeTranscriptFile(file, {
      sizeBytes: 3_000_000,
      skillMix: [
        { name: 'grill-me', weight: 3 },
        { name: 'paperwork:pdf-wizard', weight: 1, via: 'slash' },
      ],
    });
    const info = await stat(file);
    expect(info.size).toBe(result.bytes);
    expect(result.bytes).toBeGreaterThanOrEqual(3_000_000);
    expect(result.bytes).toBeLessThan(3_200_000);
    expect(info.mtimeMs).toBeCloseTo(result.newest, -1);

    const { uses, days, lines } = count(await readFile(file, 'utf8'));
    for (const [name, n] of Object.entries(result.usesByName)) {
      expect(uses[name]).toBe(n);
      expect(n).toBeGreaterThan(0);
    }
    expect(days).toBe(result.activeDays);
    expect(result.activeDays).toBeGreaterThan(20);
    expect(lines).toBe(result.lines);
    expect(result.totalUses).toBe(Object.values(result.usesByName).reduce((a, b) => a + b, 0));
    expect(result.newest).toBeLessThanOrEqual(Date.parse('2026-12-20T12:00:00Z'));
    expect(result.oldest).toBeGreaterThan(Date.parse('2026-11-20T12:00:00Z'));
  });

  it('is byte-for-byte deterministic for a seed', async () => {
    const make = async (name: string, seed: number) => {
      const file = path.join(dir, name);
      await makeTranscriptFile(file, { sizeBytes: 400_000, skillMix: mix, seed });
      return readFile(file);
    };
    const [a, b, c] = [await make('1.jsonl', 7), await make('2.jsonl', 7), await make('3.jsonl', 8)];
    expect(a.equals(b)).toBe(true);
    expect(a.equals(c)).toBe(false);
  });

  it('rejects a span outside the window', async () => {
    await expect(
      makeTranscriptFile(path.join(dir, 'x.jsonl'), { sizeBytes: 1, skillMix: mix, days: 30 }),
    ).rejects.toThrow(RangeError);
  });
});

describe('makeClaudeHome determinism', () => {
  async function transcripts(name: 'both-sources-merge' | 'subagent-invocations') {
    const home = await makeClaudeHome(name);
    // The random temp dir appears raw, JSON-escaped and encoded into project folder names.
    const forms = [JSON.stringify(home.home).slice(1, -1), home.home, encodeProjectDir(home.home)];
    const clean = (s: string) => forms.reduce((acc, f) => acc.replaceAll(f, '$HOME'), s);
    const out: Record<string, string> = {};
    for (const file of await listFiles(home.cfgDir)) {
      if (file.endsWith('.jsonl')) out[clean(file)] = clean(await readFile(file, 'utf8'));
    }
    await home.cleanup();
    return out;
  }

  it.each(['both-sources-merge', 'subagent-invocations'] as const)(
    '%s has the same transcripts every time',
    async (name) => {
      const [a, b] = [await transcripts(name), await transcripts(name)];
      expect(Object.keys(a).length).toBeGreaterThan(1);
      expect(a).toEqual(b);
    },
    60_000,
  );
});
