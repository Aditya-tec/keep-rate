import { describe, expect, it } from 'vitest';
import { analyze, doctorReport, toPublicReport } from '../src';
import { command, daysAgo, memFs, memOptions, skillMd, toolLine, userLine } from './helpers/mem-fs';

const P = '/h/.claude/skills';
const DESCRIPTION = 'Handles the secret roadmap of the client';

const tree = {
  [`${P}/often/SKILL.md`]: skillMd('often', DESCRIPTION),
  [`${P}/once/SKILL.md`]: skillMd('once'),
  [`${P}/idle-small/SKILL.md`]: skillMd('idle-small', 'x'),
  [`${P}/idle-big/SKILL.md`]: skillMd('idle-big', 'y'.repeat(400)),
  [`${P}/idle-tie-b/SKILL.md`]: skillMd('idle-tie-b', 'z'),
  [`${P}/idle-tie-a/SKILL.md`]: skillMd('idle-tie-a', 'z'),
  [`${P}/fresh/SKILL.md`]: { content: skillMd('fresh'), mtimeMs: daysAgo(1) },
  [`${P}/off/SKILL.md`]: skillMd('off'),
  [`${P}/busy/SKILL.md`]: skillMd('busy'),
  '/h/.claude/settings.json': '{"skillOverrides":{"off":"off"}}',
  '/h/.claude.json': JSON.stringify({
    skillUsage: { once: { usageCount: 3, lastUsedAt: daysAgo(4), myCustomSkill: true } },
  }),
  '/h/code/app/.claude/skills/proj/SKILL.md': skillMd('proj'),
  '/h/code/secret-client/.claude/skills/client-skill/SKILL.md': skillMd('client-skill'),
  '/opt/managed/.claude/skills/corp/SKILL.md': skillMd('corp'),
  '/h/.claude/projects/-h-code-secret-client/s.jsonl': [
    toolLine('often', 1, { cwd: '/h/code/secret-client' }),
    userLine(command('often'), 2),
    '{broken',
    toolLine('once', 3),
  ].join('\n'),
  '/h/.claude/projects/-h-code-secret-client/s/subagents/agent-1.jsonl': ['[]', toolLine('often', 6)].join(
    '\n',
  ),
};

const load = async (allProjects = true) => {
  const options = memOptions(memFs(tree, { errors: { [`read:${P}/busy/SKILL.md`]: 'EBUSY' } }), {
    allProjects,
  });
  return analyze({ ...options, env: { ...options.env, managedDirs: ['/opt/managed'] } });
};

describe('toPublicReport', () => {
  it('lists skills by status with only printable fields', async () => {
    const analysis = await load();
    const report = toPublicReport(analysis);
    expect(report).toMatchObject({
      schema: 1,
      windowDays: 30,
      noData: false,
      sources: { bitmask: 3, skillUsage: true, transcripts: true, plugins: false, lock: false },
      totals: { installed: 10, eligible: 9, used: 2, unused: 7, tooNew: 1, disabled: 1 },
      warnings: [
        { code: 'file-busy', count: 1 },
        { code: 'malformed-line', count: 2 },
      ],
    });
    expect(report.skills.map((s) => [s.name, s.status])).toEqual([
      ['often', 'used'],
      ['once', 'used'],
      // By estimated tokens, then name.
      ['idle-big', 'unused'],
      ['client-skill', 'unused'],
      ['corp', 'unused'],
      ['proj', 'unused'],
      ['idle-small', 'unused'],
      ['idle-tie-a', 'unused'],
      ['idle-tie-b', 'unused'],
      ['fresh', 'too-new'],
      ['off', 'disabled'],
    ]);
    expect(report.skills[0]).toEqual({
      name: 'often',
      invokeName: 'often',
      scope: 'personal',
      status: 'used',
      eligible: true,
      shadowed: false,
      usesWindow: 3,
      lifetimeCount: null,
      lastUsedAt: daysAgo(1),
      tokensEstimate: analysis.skills.find((s) => s.name === 'often')?.tokensEstimate,
      override: 'on',
      disableModelInvocation: false,
    });
    const text = JSON.stringify(report);
    for (const secret of [DESCRIPTION, 'secret-client', '/h', 'SKILL.md']) expect(text).not.toContain(secret);
  });

  it('never serialises descriptions or paths by accident', async () => {
    const analysis = await load();
    const text = JSON.stringify(analysis);
    for (const secret of [DESCRIPTION, 'secret-client', '/h/']) expect(text).not.toContain(secret);
    expect(analysis.skills[0]?.internal.description).toBeDefined();
    expect({ ...analysis.skills[0] }).not.toHaveProperty('internal');
  });
});

describe('doctorReport', () => {
  it('shows locations relative to home, the current project or "<project>"', async () => {
    const report = doctorReport(await load(), { redacted: false });
    const paths = report.locations?.map((l) => `${l.kind} ${l.path} ${l.found}`) ?? [];
    expect(paths).toContain('config-dir ~/.claude true');
    expect(paths).toContain('claude-json ~/.claude.json true');
    expect(paths).toContain('settings ./.claude/settings.json false');
    expect(paths).toContain('managed-settings /opt/managed true');
    expect(paths).toContain('skills-lock ~/.agents/.skill-lock.json false');
    const warnings = Object.fromEntries(report.warnings.map((w) => [w.code, w.paths]));
    expect(warnings['file-busy']).toEqual(['~/.claude/skills/busy/SKILL.md']);
    expect(warnings['malformed-line']).toEqual([
      '~/.claude/projects/<project>/s.jsonl',
      '~/.claude/projects/<project>/s/subagents/agent-1.jsonl',
    ]);
    expect(JSON.stringify(report)).not.toContain('secret-client');
    expect(report.skills).toEqual({
      discovered: 11,
      installed: 10,
      eligible: 9,
      used: 2,
      tooNew: 1,
      disabled: 1,
      shadowed: 0,
      byScope: { managed: 1, personal: 8, synced: 0, project: 2, plugin: 0 },
      byInstalledAtMethod: { plugin: 0, lock: 0, birthtime: 0, mtime: 11, unknown: 0 },
    });
    expect(report.files.claudeJson).toEqual({
      found: 1,
      parsed: 1,
      entries: 1,
      entryKeys: ['lastUsedAt:number', 'usageCount:number'],
      unknownKeys: 1,
      formatVersions: [],
    });
    expect(report.transcripts).toMatchObject({ files: 2, projectDirs: 1, claudeCodeVersions: ['2.1.355'] });
  });

  it('hides projects met only through project skills, and masks them in diagnostics', async () => {
    const analysis = await load();
    analysis.diagnostics.push(
      Object.defineProperty({ code: 'read-error' as const, count: 1 }, 'paths', {
        value: [
          '/h/code/secret-client/.claude/skills',
          '/h/code/secret-client',
          '/h/code/app',
          '/h',
          'D:\\x\\y',
        ],
      }) as (typeof analysis.diagnostics)[number],
    );
    const report = doctorReport(analysis, { redacted: false });
    expect(report.warnings.at(-1)?.paths).toEqual([
      '<project>/.claude/skills',
      '<project>',
      '.',
      '~',
      'D:/x/y',
    ]);
  });

  it('keeps structure only when redacted', async () => {
    const report = doctorReport(await load(), { redacted: true });
    const text = JSON.stringify(report);
    expect(report).not.toHaveProperty('locations');
    expect(report.warnings).toEqual([
      { code: 'file-busy', count: 1 },
      { code: 'malformed-line', count: 2 },
    ]);
    for (const secret of ['often', 'corp', 'idle', 'client', 'myCustomSkill', '/h', '~', 'SKILL', '/opt']) {
      expect(text).not.toContain(secret);
    }
  });

  it('handles a current directory that is the home itself and Windows casing', async () => {
    const options = memOptions(memFs(tree));
    const analysis = await analyze({ ...options, env: { ...options.env, cwd: '/h' } });
    const report = doctorReport(analysis, { redacted: false });
    expect(report.locations?.[0]?.path).toBe('~/.claude');
    const above = await analyze({
      ...options,
      env: {
        ...options.env,
        home: 'C:\\Users\\Me',
        cwd: 'C:\\Users',
        configDirs: ['C:\\Users\\Me\\.claude'],
      },
    });
    expect(doctorReport(above, { redacted: false }).locations?.[0]?.path).toBe('~/.claude');

    const windows = await analyze({
      ...options,
      env: {
        ...options.env,
        home: 'C:\\Users\\Me',
        cwd: 'c:\\users\\me\\repo',
        configDirs: ['c:\\users\\ME\\.claude'],
      },
    });
    expect(doctorReport(windows, { redacted: false }).locations?.[0]?.path).toBe('~/.claude');
    const rootless = { ...windows, roots: { home: '', cwd: '', configDirs: [] } };
    const moved = Object.defineProperties(rootless, {
      sourceDetail: { value: windows.sourceDetail },
      cwdsFromTranscripts: { value: [] },
    });
    expect(doctorReport(moved, { redacted: false }).locations?.[0]?.path).toBe('c:/users/ME/.claude');
  });
});
