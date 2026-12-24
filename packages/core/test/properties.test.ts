// The transcript extractor never throws, and the result does not depend on the order of files or lines.
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { analyze, type ScanStats, toPublicReport } from '../src';
import { LineReader, newScan } from '../src/transcripts';
import {
  command,
  daysAgo,
  type MemEntry,
  memFs,
  memOptions,
  NOW,
  skillMd,
  toolLine,
  userLine,
} from './helpers/mem-fs';

const emptyStats = (): ScanStats => ({
  skillFiles: 0,
  projectDirs: 0,
  transcriptFiles: 0,
  transcriptFilesSkippedOld: 0,
  transcriptFilesFailed: 0,
  lines: 0,
  parsedLines: 0,
  prefilterSkippedLines: 0,
  tooLongLines: 0,
  bytesRead: 0,
});

const fragment = fc.constantFrom(
  '{',
  '}',
  '[',
  ']',
  '"',
  '\\',
  ':',
  ',',
  '"Skill"',
  '<command-name>',
  '</command-name>',
  '"timestamp":"',
  '"timestamp": "',
  '2026-12-19T10:00:00Z',
  '"cwd":"',
  '"version":"2.1.355"',
  '"type":"user"',
  '"type":"assistant"',
  '"message":',
  '"content":',
  '"tool_use"',
  '"name":',
  '"input":',
  '"skill":',
  'null',
  ' ',
  'a',
  '/',
  '\u0000',
  '\ufeff',
  '\ud800',
);

const junkLine = fc.oneof(
  fc.string({ unit: fragment, maxLength: 40 }),
  fc.string({ unit: 'binary', maxLength: 60 }),
  // Well-formed JSON of the wrong shape.
  fc
    .record(
      {
        type: fc.constantFrom('user', 'assistant', 'system', 7),
        timestamp: fc.oneof(fc.constant('2026-12-19T10:00:00Z'), fc.anything()),
        cwd: fc.anything(),
        message: fc.oneof(
          fc.anything(),
          fc.record({ content: fc.anything() }),
          fc.record({
            content: fc.array(
              fc.record({
                type: fc.constantFrom('tool_use', 'text', 'tool_result'),
                name: fc.constantFrom('Skill', 'Read'),
                input: fc.anything(),
                text: fc.oneof(fc.string(), fc.constant(command('alpha'))),
                id: fc.anything(),
              }),
              { maxLength: 3 },
            ),
          }),
        ),
      },
      { requiredKeys: [] },
    )
    .map((value) => `${JSON.stringify(value)}"Skill"`.replace(/"Skill"$/, '')),
);

describe('transcript extraction', () => {
  it('never throws on arbitrary lines', async () => {
    await fc.assert(
      fc.property(fc.array(junkLine, { maxLength: 30 }), fc.boolean(), (lines, collectCwds) => {
        const stats = emptyStats();
        const reader = new LineReader(newScan(), stats, {
          now: NOW.getTime(),
          windowStart: daysAgo(30),
          skipBefore: 0,
          collectCwds,
        });
        lines.forEach((line, i) => {
          expect(typeof reader.read(line, i)).toBe('boolean');
        });
        expect(stats.lines).toBe(lines.length);
      }),
      { numRuns: 1500 },
    );
  });

  it('never rejects, whatever a transcript file contains', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(junkLine, { maxLength: 20 }), async (lines) => {
        const fs = memFs({
          '/h/.claude/skills/alpha/SKILL.md': skillMd('alpha'),
          '/h/.claude/projects/p/s.jsonl': { content: '', lines },
        });
        const analysis = await analyze(memOptions(fs, { allProjects: true }));
        expect(analysis.totals.installed).toBe(1);
      }),
      { numRuns: 100 },
    );
  });
});

/** A small world with every kind of event, split over several files and two profiles. */
const SKILLS = ['alpha', 'beta', 'gamma', 'delta'];
const events = fc.array(
  fc.record({
    skill: fc.constantFrom(...SKILLS, 'ghost'),
    day: fc.integer({ min: 0, max: 40 }),
    kind: fc.constantFrom('tool', 'command', 'prompt', 'copy'),
    file: fc.integer({ min: 0, max: 3 }),
    project: fc.constantFrom('app', 'other'),
  }),
  { maxLength: 25 },
);

const line = (e: { skill: string; day: number; kind: string; project: string }) => {
  const cwd = { cwd: `/h/code/${e.project}` };
  if (e.kind === 'tool') return toolLine(e.skill, e.day, cwd);
  if (e.kind === 'command') return userLine(command(e.skill), e.day, cwd);
  // "copy" repeats one invocation, as a resumed session does.
  if (e.kind === 'copy') return toolLine('alpha', 3);
  return userLine('just talking', e.day, cwd);
};

const FILES = [
  '/h/.claude/projects/p1/a.jsonl',
  '/h/.claude/projects/p1/a/subagents/agent-1.jsonl',
  '/h/.claude/projects/p2/b.jsonl',
  '/h/.claude-work/projects/p3/c.jsonl',
];

async function reportFor(contents: string[][], order: <T>(items: T[]) => T[]) {
  const tree: Record<string, MemEntry> = {
    '/h/code/other/.claude/skills/delta/SKILL.md': skillMd('delta'),
  };
  for (const name of SKILLS.slice(0, 3)) tree[`/h/.claude/skills/${name}/SKILL.md`] = skillMd(name);
  FILES.forEach((path, i) => {
    tree[path] = { content: '', lines: contents[i] ?? [] };
  });
  const options = memOptions(memFs(tree, { order }), { allProjects: true });
  const analysis = await analyze({
    ...options,
    env: { ...options.env, configDirs: ['/h/.claude', '/h/.claude-work'] },
  });
  return toPublicReport(analysis);
}

describe('order independence', () => {
  it('gives the same report when files and lines are shuffled', async () => {
    await fc.assert(
      fc.asyncProperty(
        events,
        fc.array(fc.integer(), { minLength: 40, maxLength: 40 }),
        async (list, keys) => {
          const contents: string[][] = [[], [], [], []];
          for (const e of list) contents[e.file]?.push(line(e));
          let at = 0;
          const shuffle = <T>(items: T[]): T[] =>
            items
              .map((item) => ({ item, key: keys[at++ % keys.length] as number }))
              .sort((a, b) => a.key - b.key)
              .map(({ item }) => item);
          const plain = await reportFor(contents, (items) => items);
          const shuffled = await reportFor(contents.map(shuffle), shuffle);
          expect(shuffled).toEqual(plain);
        },
      ),
      { numRuns: 150 },
    );
  });
});
