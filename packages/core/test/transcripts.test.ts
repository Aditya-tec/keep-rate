import { describe, expect, it } from 'vitest';
import { type Analysis, analyze, TOO_LONG_LINE } from '../src';
import {
  command,
  daysAgo,
  iso,
  type MemEntry,
  type MemFsOptions,
  memFs,
  memOptions,
  skillMd,
  toolLine,
  userLine,
} from './helpers/mem-fs';

const S = '/h/.claude/projects/p/s.jsonl';
const NAMES = ['alpha', 'beta', 'gamma'];
const SKILLS = Object.fromEntries(NAMES.map((n) => [`/h/.claude/skills/${n}/SKILL.md`, skillMd(n)]));

async function run(tree: Record<string, MemEntry>, fsOptions: MemFsOptions = {}, extra = {}) {
  const fs = memFs({ ...SKILLS, ...tree }, fsOptions);
  return { fs, analysis: await analyze(memOptions(fs, extra)) };
}

const lines = (...list: (string | typeof TOO_LONG_LINE)[]) => ({ content: '', lines: list });
const codes = (a: Analysis) => Object.fromEntries(a.diagnostics.map((d) => [d.code, d.count]));
const uses = (a: Analysis) => Object.fromEntries(a.skills.map((s) => [s.name, s.usesWindow]));

describe('what counts as an invocation', () => {
  it('reads Skill tool calls and typed commands, not mentions', async () => {
    const { analysis } = await run({
      [S]: lines(
        toolLine('alpha', 1),
        toolLine('/beta', 2),
        userLine(`${command('gamma')} then ${command('gamma')} and <command-name>unclosed`, 3),
        userLine([{ type: 'text', text: command('alpha') }, null, { type: 'text' }], 4),
        userLine([{ type: 'tool_result', content: command('beta') }], 5),
        userLine(command('beta'), 6, { isCompactSummary: true }),
        userLine('<command-name></command-name> <command-name>/</command-name>', 7),
        userLine(`<command-name>${'x'.repeat(400)}</command-name>`, 7),
        userLine(42, 7),
        JSON.stringify({ type: 'assistant', message: 'Skill', timestamp: iso(1), x: 'Skill' }),
        JSON.stringify({ type: 'assistant', message: { content: command('beta') }, timestamp: iso(1) }),
        JSON.stringify({
          type: 'system',
          message: { content: [{ type: 'tool_use', name: 'Skill' }] },
          timestamp: iso(1),
        }),
        JSON.stringify({
          type: 'assistant',
          timestamp: iso(1),
          message: {
            content: [
              null,
              { type: 'tool_use', name: 'Skill', input: 'alpha' },
              { type: 'tool_use', name: 'Skill', input: { skill: 7 } },
              { type: 'tool_use', name: 'Read', input: { skill: 'Skill' } },
              // No block id and no uuid: still counted.
              { type: 'tool_use', name: 'Skill', input: { skill: 'gamma' } },
            ],
          },
        }),
      ),
    });
    expect(uses(analysis)).toEqual({ alpha: 2, beta: 1, gamma: 3 });
    expect(codes(analysis)).toEqual({});
  });

  it('counts a copied line once (resumed sessions)', async () => {
    const tool = toolLine('alpha', 2);
    const typed = userLine(command('beta'), 2);
    const { analysis } = await run({
      [S]: lines(tool, typed),
      '/h/.claude/projects/p/resumed.jsonl': lines(tool, typed, toolLine('alpha', 1)),
    });
    expect(uses(analysis)).toMatchObject({ alpha: 2, beta: 1 });
  });

  it('keeps only events and activity inside the window', async () => {
    const tree = {
      [S]: lines(toolLine('alpha', 5), toolLine('beta', 10), toolLine('gamma', 31), toolLine('alpha', -1)),
    };
    const month = (await run(tree)).analysis;
    expect(uses(month)).toEqual({ alpha: 1, beta: 1, gamma: 0 });
    expect(month).toMatchObject({ activeDays: 2, observedDays: 5, transcriptDays: 5 });
    const week = (await run(tree, {}, { windowDays: 7 })).analysis;
    expect(uses(week)).toEqual({ alpha: 1, beta: 0, gamma: 0 });
    const fortnight = (await run(tree, {}, { windowDays: 14 })).analysis;
    expect(uses(fortnight)).toEqual({ alpha: 1, beta: 1, gamma: 0 });
  });
});

describe('timestamps', () => {
  it('takes the top-level one even when a nested one comes first', async () => {
    const nested = `{"type":"user","toolUseResult":{"timestamp":"2001-01-01T00:00:00Z"},"timestamp":"${iso(2)}"}`;
    const spaced = `{"type": "user", "timestamp": "${iso(9)}"}`;
    const { analysis } = await run({
      [S]: lines(nested, spaced, '{"type":"ai-title"}', '{"timestamp":"yesterday"}', '{"timestamp":17}'),
    });
    expect(analysis).toMatchObject({ activeDays: 2, transcriptDays: 7 });
  });
});

describe('unreadable lines', () => {
  it('tells a line cut off at the end from garbage in the middle', async () => {
    const { analysis } = await run({
      [S]: lines('{not json', '["array"]', '"Skill"', toolLine('alpha', 1), '', '{"type":"assistant"'),
    });
    expect(codes(analysis)).toEqual({ 'malformed-line': 3, 'truncated-line': 1 });
    expect(uses(analysis).alpha).toBe(1);
  });

  it('tolerates BOM, CR and surrounding white space', async () => {
    const { analysis } = await run({
      [S]: lines(`\ufeff${toolLine('alpha', 1)}\r`, ` ${toolLine('beta', 1)} `, '\t', `\u0000${'x'}`),
    });
    expect(codes(analysis)).toEqual({ 'truncated-line': 1 });
    expect(uses(analysis)).toMatchObject({ alpha: 1, beta: 1 });
  });

  it('skips lines over the cap, whether or not the adapter does', async () => {
    const { analysis } = await run(
      { [S]: lines('{"type":', TOO_LONG_LINE, toolLine('alpha', 1), toolLine('beta', 1)) },
      {},
      { limits: { maxLineBytes: toolLine('alpha', 1).length } },
    );
    // "beta" is one character shorter than the cap; a longer line would be dropped.
    expect(uses(analysis)).toMatchObject({ alpha: 1, beta: 1 });
    expect(analysis.stats.tooLongLines).toBe(1);
    expect(codes(analysis)).toEqual({ 'line-too-long': 1, 'malformed-line': 1 });

    const unaware = memFs({ ...SKILLS, [S]: '' });
    unaware.readLines = async function* () {
      yield toolLine('alpha', 1);
    };
    const capped = await analyze(memOptions(unaware, { limits: { maxLineBytes: 10 } }));
    expect(capped.stats.tooLongLines).toBe(1);
  });
});

describe('transcript files', () => {
  it('finds main and subagent files only, skips old ones and links', async () => {
    const root = '/h/.claude/projects';
    const { analysis } = await run({
      [`${root}/p/s.jsonl`]: toolLine('alpha', 1),
      [`${root}/p/s/subagents/agent-1.jsonl`]: toolLine('beta', 1),
      [`${root}/p/s/other/agent-2.jsonl`]: toolLine('gamma', 1),
      [`${root}/p/notes.txt`]: toolLine('gamma', 2),
      [`${root}/p/old.jsonl`]: { content: toolLine('gamma', 3), mtimeMs: daysAgo(36) },
      [`${root}/p/linked.jsonl`]: { link: `${root}/p/s.jsonl` },
      [`${root}/linked-project`]: { link: '/h/elsewhere' },
      [`${root}/stray.jsonl`]: toolLine('gamma', 4),
      '/h/elsewhere/x.jsonl': toolLine('gamma', 5),
    });
    expect(uses(analysis)).toEqual({ alpha: 1, beta: 1, gamma: 0 });
    expect(analysis.stats).toMatchObject({
      projectDirs: 1,
      transcriptFiles: 2,
      transcriptFilesSkippedOld: 1,
      transcriptFilesFailed: 0,
    });
    expect(analysis.sources & 2).toBe(2);
    expect(analysis.sourceDetail.claudeCodeVersions).toEqual(['2.1.355']);
  });

  it('reads a transcript folder shared by two profiles once', async () => {
    const options = memOptions(
      memFs({
        ...SKILLS,
        [S]: toolLine('alpha', 1),
        '/h/.claude-work/projects': { link: '/h/.claude/projects' },
      }),
    );
    const analysis = await analyze({
      ...options,
      env: { ...options.env, configDirs: ['/h/.claude', '/h/.claude-work', '/h/.claude'] },
    });
    expect(analysis.stats.transcriptFiles).toBe(1);
  });

  it('survives files that cannot be opened, listed or finished', async () => {
    const root = '/h/.claude/projects/p';
    const { analysis } = await run(
      {
        [`${root}/locked.jsonl`]: toolLine('alpha', 1),
        [`${root}/unstat.jsonl`]: toolLine('alpha', 2),
        [`${root}/gone.jsonl`]: toolLine('alpha', 3),
        [`${root}/cut.jsonl`]: [toolLine('beta', 1), toolLine('gamma', 1)].join('\n'),
        [`${root}/empty.jsonl`]: '',
      },
      {
        errors: {
          [`lines:${root}/locked.jsonl`]: 'EACCES',
          [`stat:${root}/unstat.jsonl`]: 'EPERM',
          [`stat:${root}/gone.jsonl`]: 'ENOENT',
          [`after:${root}/cut.jsonl`]: 'EBUSY',
        },
      },
    );
    expect(uses(analysis)).toEqual({ alpha: 0, beta: 1, gamma: 0 });
    expect(codes(analysis)).toEqual({ 'file-busy': 1, 'permission-denied': 2 });
    expect(analysis.stats).toMatchObject({ transcriptFiles: 2, transcriptFilesFailed: 1 });
  });

  it('reads at most four files at a time', async () => {
    const files = Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => [`/h/.claude/projects/p/${i}.jsonl`, toolLine('alpha', i)]),
    );
    const { analysis, fs } = await run(files);
    expect(fs.maxOpen()).toBe(4);
    expect(uses(analysis).alpha).toBe(12);
  });
});

describe('project paths seen in transcripts', () => {
  it('decodes escaped Windows paths and prefers the top-level cwd', async () => {
    const { analysis } = await run(
      {
        [S]: lines(
          JSON.stringify({ cwd: 'C:\\work\\a "b"', timestamp: iso(1) }),
          JSON.stringify({ data: { cwd: '/nested/dir' }, cwd: '/top/dir', timestamp: iso(1) }),
          JSON.stringify({ cwd: '/top/dir2', timestamp: iso(1) }),
          JSON.stringify({ cwd: '/top/dir2', timestamp: iso(1) }),
          '{"cwd":"unterminated\\"}',
          '{"cwd":"bad \\x escape"}',
        ),
      },
      {},
      { allProjects: true },
    );
    expect(analysis.cwdsFromTranscripts).toEqual(['/top/dir', '/top/dir2', 'C:\\work\\a "b"']);
  });
});

describe('observed and active days', () => {
  const usageJson = (...days: number[]) =>
    JSON.stringify({
      skillUsage: Object.fromEntries(
        days.map((d, i) => [`s${i}`, { usageCount: 1, lastUsedAt: daysAgo(d) }]),
      ),
    });

  it('falls back to skillUsage without transcripts', async () => {
    const { analysis } = await run({ '/h/.claude.json': usageJson(2, 2, 9, 45) });
    expect(analysis).toMatchObject({
      observedDays: 30,
      observedBucket: 30,
      activeDays: 2,
      activeBucket: 1,
      transcriptDays: null,
    });
  });

  it('takes the longer of the transcript span and the oldest skillUsage entry', async () => {
    const tree = { [S]: lines(toolLine('alpha', 1), toolLine('alpha', 12)), '/h/.claude.json': usageJson(3) };
    expect((await run(tree)).analysis).toMatchObject({ observedDays: 11, activeDays: 2 });
    const old = { ...tree, '/h/.claude.json': usageJson(20) };
    expect((await run(old)).analysis).toMatchObject({ observedDays: 20, observedBucket: 14 });
    const future = { '/h/.claude.json': usageJson(-3) };
    expect((await run(future)).analysis).toMatchObject({ observedDays: 0, activeDays: 0 });
  });
});
