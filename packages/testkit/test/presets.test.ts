import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import {
  type ClaudeHome,
  childEnv,
  composeScenario,
  type ExpectedReport,
  findCanaries,
  getScenario,
  isSlowScenario,
  makeClaudeHome,
  managedSkill,
  plugin,
  prompt,
  SCENARIO_NAMES,
  type ScenarioName,
  session,
  skill,
  slash,
  toolUse,
  usage,
} from '../src/index';
import { dumpTree } from './helpers';

const runSlow = process.env.TESTKIT_SLOW === '1';
const names = SCENARIO_NAMES.filter((n) => runSlow || !isSlowScenario(n));
const TIMEOUT = 60_000;

/** installed, eligible, used, tooNew, disabled, archetype, band, sources, observedBucket, activeBucket */
type Row = [number, number, number, number, number, string, string, number, number, number];

/** Worked out by hand from the scenario definitions and spec 4.11 / 5.3 / 5.4. */
const TABLE: Record<ScenarioName, Row> = {
  empty: [0, 0, 0, 0, 0, 'fresh', 'na', 0, 0, 0],
  'no-claude-json': [4, 4, 2, 0, 0, 'collector', 'r5', 2, 14, 5],
  'claude-json-without-skillUsage': [3, 3, 1, 0, 0, 'collector', 'r3', 2, 14, 1],
  'skillUsage-only': [5, 5, 2, 0, 0, 'collector', 'r4', 1, 30, 1],
  'transcripts-only': [6, 6, 2, 0, 0, 'collector', 'r3', 2, 14, 5],
  'both-sources-merge': [7, 7, 5, 0, 0, 'curator', 'r7', 3, 30, 5],
  'plugin-namespaced-usage': [5, 3, 2, 2, 0, 'minimalist', 'r6', 7, 14, 1],
  'subagent-invocations': [4, 4, 2, 0, 0, 'collector', 'r5', 2, 7, 1],
  'slash-commands-incl-builtins': [6, 6, 3, 0, 0, 'collector', 'r5', 6, 14, 5],
  'skillssh-symlinked-with-lock': [5, 4, 2, 1, 0, 'collector', 'r5', 11, 14, 1],
  'broken-symlink': [3, 3, 1, 0, 0, 'collector', 'r3', 1, 0, 1],
  'symlink-loop': [3, 3, 1, 0, 0, 'collector', 'r3', 1, 0, 1],
  'synced-skills': [6, 6, 3, 0, 0, 'collector', 'r5', 3, 14, 1],
  'project-skills': [3, 3, 2, 0, 0, 'minimalist', 'r6', 2, 14, 5],
  'claude-config-dir-override': [3, 3, 2, 0, 0, 'minimalist', 'r6', 3, 7, 1],
  'two-profiles-merge': [5, 5, 2, 0, 0, 'collector', 'r4', 10, 14, 1],
  'malformed-lines': [4, 4, 2, 0, 0, 'collector', 'r5', 2, 7, 1],
  'truncated-last-line': [4, 4, 1, 0, 0, 'collector', 'r2', 2, 7, 1],
  crlf: [3, 3, 2, 0, 0, 'minimalist', 'r6', 3, 14, 1],
  bom: [3, 3, 2, 0, 0, 'minimalist', 'r6', 3, 14, 1],
  'invalid-utf8': [3, 3, 2, 0, 0, 'minimalist', 'r6', 3, 14, 1],
  'huge-line': [4, 4, 2, 0, 0, 'collector', 'r5', 2, 7, 1],
  'many-skills-300': [300, 288, 12, 12, 0, 'hoarder', 'r0', 3, 14, 5],
  'duplicate-invoke-names': [6, 6, 2, 0, 0, 'collector', 'r3', 6, 14, 1],
  'frontmatter-variants': [12, 12, 3, 0, 0, 'collector', 'r2', 3, 7, 1],
  'hostile-names': [6, 6, 2, 0, 0, 'collector', 'r3', 3, 7, 1],
  'injection-descriptions': [4, 4, 1, 0, 0, 'collector', 'r2', 1, 0, 1],
  // POSIX (non-root) differs, see below.
  'permission-denied-dir': [4, 4, 2, 0, 0, 'collector', 'r5', 2, 7, 1],
  'windows-style-paths': [3, 3, 2, 0, 0, 'minimalist', 'r6', 2, 14, 1],
  'too-new-skill': [5, 3, 1, 2, 0, 'collector', 'r3', 3, 7, 1],
  'privacy-canaries': [5, 5, 2, 0, 0, 'collector', 'r4', 15, 14, 1],
  'skill-overrides': [6, 6, 2, 0, 2, 'collector', 'r3', 2, 7, 1],
  'disable-model-invocation': [4, 4, 2, 0, 0, 'collector', 'r5', 2, 7, 1],
  'when-to-use': [4, 4, 1, 0, 0, 'collector', 'r2', 1, 0, 1],
  'managed-skills': [3, 3, 1, 0, 0, 'collector', 'r3', 2, 7, 1],
  'skillusage-fallbacks': [7, 7, 5, 0, 0, 'curator', 'r7', 1, 30, 1],
  'marketplace-clones-not-installed': [3, 3, 1, 0, 0, 'collector', 'r3', 3, 7, 1],
  'disabled-plugin': [5, 5, 2, 0, 0, 'collector', 'r4', 7, 7, 1],
  demo: [34, 28, 6, 6, 0, 'hoarder', 'r2', 15, 30, 10],
};

function row(home: ClaudeHome): Row {
  const e = home.expected;
  return [
    e.installed,
    e.eligible,
    e.used,
    e.tooNew,
    e.disabled,
    e.archetype,
    e.band,
    e.sources,
    e.observedBucket,
    e.activeBucket,
  ];
}

function expectConsistent(report: ExpectedReport): void {
  expect(report.used).toBeLessThanOrEqual(report.eligible);
  expect(report.eligible).toBeLessThanOrEqual(report.installed);
  expect(report.eligible).toBe(report.used + report.unused);
  expect(report.installed).toBe(report.eligible + report.tooNew);
  expect(report.skills).toHaveLength(report.installed + report.disabled);
  expect(report.usedInvokeNames).toHaveLength(report.used);
  expect(report.unusedInvokeNames).toHaveLength(report.unused);
  expect(report.tooNewInvokeNames).toHaveLength(report.tooNew);
  expect(report.disabledInvokeNames).toHaveLength(report.disabled);
  const unused = report.skills.filter((s) => s.status === 'unused');
  if (report.tokensWasted !== null) {
    expect(report.tokensWasted).toBe(unused.reduce((sum, s) => sum + (s.tokensEstimate ?? 0), 0));
  }
  for (const s of report.skills) {
    if (s.shadowed) expect(s.used).toBe(false);
    if (s.status === 'used') expect(s.used && s.eligible).toBe(true);
    // The description padding keeps the estimate stable against a stray trailing newline.
    if (s.tokensEstimate !== null && !s.disableModelInvocation && s.override === 'on') {
      const listing = s.whenToUse ? `${s.description} ${s.whenToUse}` : s.description;
      if (listing.length < 1500) expect([1, 2]).toContain((s.name.length + listing.length + 24) % 4);
    }
  }
}

describe.concurrent('presets', () => {
  it('has a hand-checked row for every scenario', () => {
    expect(Object.keys(TABLE).sort()).toEqual([...SCENARIO_NAMES].sort());
  });

  it.each(names)(
    '%s builds, matches, stays consistent and cleans up',
    async (name) => {
      const home = await makeClaudeHome(name);
      try {
        const e = home.expected;
        const denied = name === 'permission-denied-dir' && e.permissionDeniedSupported;
        const want: Row = denied ? [3, 3, 1, 0, 0, 'collector', 'r3', 2, 7, 1] : TABLE[name];
        expect(row(home)).toEqual(want);
        expectConsistent(e);
        expectConsistent(e.allProjects);
        expect(e.allProjects.installed).toBeGreaterThanOrEqual(e.installed);

        const installed = new Set(e.allProjects.skills.map((s) => s.invokeName));
        expect(e.notInstalled.filter((n) => installed.has(n))).toEqual([]);
        if (!denied) for (const s of e.allProjects.skills) expect(existsSync(s.path), s.path).toBe(true);
        expect(existsSync(home.cwd)).toBe(true);
        expect(existsSync(home.claudeJsonPath)).toBe(
          !['empty', 'no-claude-json', 'transcripts-only'].includes(name),
        );

        // Away from the bucket edges, so floor, ceil and calendar-day counting agree.
        expect([5, 6, 12, 13, 28, 29]).not.toContain(e.observedDays);

        const found = new Set(findCanaries(await dumpTree(home.home)));
        if (!denied) expect(home.canaries.filter((c) => !found.has(c))).toEqual([]);
      } finally {
        await home.cleanup();
      }
      expect(existsSync(home.home)).toBe(false);
    },
    TIMEOUT,
  );

  it('returns a fresh spec each time', () => {
    const a = getScenario('demo');
    a.skills?.pop();
    expect(getScenario('demo').skills).toHaveLength((a.skills?.length ?? 0) + 1);
  });
});

describe('scenario details', () => {
  const withHome = async (name: ScenarioName, check: (home: ClaudeHome) => unknown) => {
    const home = await makeClaudeHome(name);
    try {
      await check(home);
    } finally {
      await home.cleanup();
    }
  };

  it('demo matches the spec 6.2 example', () =>
    withHome('demo', ({ expected }) => {
      expect(expected).toMatchObject({
        installed: 34,
        used: 6,
        unused: 22,
        tooNew: 6,
        tokensWasted: 2100,
        archetype: 'hoarder',
        sources: 15,
        activeBucket: 10,
      });
      const by = new Map(expected.skills.map((s) => [s.invokeName, s]));
      expect(by.get('frontend-polish')).toMatchObject({ usesWindow: 41, status: 'used' });
      expect(by.get('grill-me')?.usesWindow).toBe(12);
      expect(by.get('paperwork:pdf-wizard')).toMatchObject({ tokensEstimate: 86, status: 'unused' });
    }));

  it('leaves out the skills of a plugin switched off in settings', () =>
    withHome('disabled-plugin', ({ expected }) => {
      expect(expected.disabledPlugins).toBe(1);
      expect(expected.usedInvokeNames).toEqual(['grill-me', 'paperwork:pdf-wizard']);
      expect(expected.unusedInvokeNames).toEqual([
        'atelier:palette-pilot',
        'paperwork:sheet-shaper',
        'sql-sensei',
      ]);
      expect(expected.notInstalled).toContain('db-tools:migration-marshal');
    }));

  it('two sources merge per spec 5.3', () =>
    withHome('both-sources-merge', ({ expected }) => {
      expect(expected.usedInvokeNames).toEqual([
        'deploy-captain',
        'frontend-polish',
        'grill-me',
        'sql-sensei',
        'tidy-commits',
      ]);
    }));

  it('other projects count only under allProjects', () =>
    withHome('project-skills', ({ expected }) => {
      expect(expected.usedInvokeNames).toEqual(['deploy-captain', 'grill-me']);
      expect(expected.allProjects.installed).toBe(6);
      expect(expected.allProjects.usedInvokeNames).toContain('schema-scout');
    }));

  it('duplicates keep both and credit the higher precedence', () =>
    withHome('duplicate-invoke-names', ({ expected, env, managedDir }) => {
      const used = expected.skills.filter((s) => s.status === 'used').map((s) => [s.invokeName, s.scope]);
      expect(used.sort()).toEqual([
        ['sql-sensei', 'managed'],
        ['tidy-commits', 'personal'],
      ]);
      expect(expected.tokensWasted).toBeNull();
      expect(env.KEEPRATE_TEST_MANAGED_DIR).toBe(managedDir);
    }));

  it('link scenarios warn only when links exist', async () => {
    for (const name of ['broken-symlink', 'symlink-loop'] as const) {
      await withHome(name, ({ expected }) => {
        expect(expected.warnings).toEqual(expected.symlinksSupported ? [name] : []);
      });
    }
  });

  it('overrides follow local over project over user', () =>
    withHome('skill-overrides', ({ expected }) => {
      expect(expected.disabledInvokeNames).toEqual(['deploy-captain', 'mock-maker']);
      const by = new Map(expected.skills.map((s) => [s.invokeName, s]));
      expect(by.get('diagram-druid')?.override).toBe('on');
      expect(by.get('cron-clockwork')?.tokensEstimate).toBe(0);
      expect(by.get('env-guardian')?.tokensEstimate).toBe(Math.ceil(('env-guardian'.length + 24) / 4));
    }));

  it('writes the file encodings it claims', async () => {
    await withHome('bom', async ({ claudeJsonPath }) => {
      expect([...(await readFile(claudeJsonPath)).subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    });
    await withHome('crlf', async ({ claudeJsonPath }) => {
      const text = await readFile(claudeJsonPath, 'utf8');
      expect(text).toContain('\r\n');
      expect(text.replaceAll('\r\n', '')).not.toContain('\n');
    });
  });

  it('gives subprocesses an isolated environment', () =>
    withHome('managed-skills', (home) => {
      const env = childEnv(home, {
        Path: 'x',
        UserProfile: 'real',
        CLAUDE_CONFIG_DIR: 'real',
        XDG_X: 'real',
      });
      expect(env).toEqual({ Path: 'x', ...home.env });
      expect(env.KEEPRATE_TEST_MANAGED_DIR).toBe(home.managedDir);
      expect(existsSync(home.managedDir)).toBe(true);
    }));

  it('sets the config dir override', () =>
    withHome('claude-config-dir-override', ({ env, cfgDir, claudeJsonPath }) => {
      expect(env.CLAUDE_CONFIG_DIR).toBe(cfgDir);
      expect(claudeJsonPath.startsWith(cfgDir)).toBe(true);
    }));

  it('falls back to copies when links are unavailable, with the same counts', async () => {
    for (const name of ['skillssh-symlinked-with-lock', 'two-profiles-merge'] as const) {
      const home = await makeClaudeHome(name, { symlinks: false });
      expect(home.expected.symlinksSupported).toBe(false);
      expect(row(home)).toEqual(TABLE[name]);
      await home.cleanup();
    }
  });

  it(
    'gives the same counts for any "now"',
    async () => {
      for (const name of ['plugin-namespaced-usage', 'both-sources-merge', 'skillusage-fallbacks'] as const) {
        for (const now of ['2030-03-01T00:00:05Z', '2027-07-15T23:59:00Z']) {
          const home = await makeClaudeHome(name, { now: new Date(now) });
          expect(row(home), `${name} at ${now}`).toEqual(TABLE[name]);
          await home.cleanup();
        }
      }
    },
    TIMEOUT,
  );

  it('builds a composed custom scenario', async () => {
    const home = await makeClaudeHome(
      composeScenario(
        {
          name: 'custom-mix',
          skills: [skill('tidy-commits'), managedSkill('compliance-checker')],
          sessions: [session([toolUse('tidy-commits', 2), prompt(9)])],
        },
        {
          skills: [skill('grill-me', { installedDaysAgo: 2 })],
          plugins: [plugin('paperwork', 'kettle-market', ['pdf-wizard'])],
          skillUsage: { 'paperwork:pdf-wizard': usage(1, 1) },
          sessions: [session([slash('compliance-checker', 45)])],
          xdgLock: true,
          unlinkedLockSkills: ['shell-smith'],
        },
      ),
    );
    try {
      expect(home.scenario).toBe('custom-mix');
      expect(home.expected).toMatchObject({
        installed: 4,
        eligible: 3,
        used: 2,
        tooNew: 1,
        unusedInvokeNames: ['compliance-checker'],
        sources: 15,
      });
    } finally {
      await home.cleanup();
    }
  });

  it.runIf(runSlow)(
    'huge-line has one line over 16 MiB',
    () =>
      withHome('huge-line', async ({ home }) => {
        const tree = await dumpTree(home);
        expect(Math.max(...tree.split('\n').map((l) => l.length))).toBeGreaterThan(16 * 1024 * 1024);
      }),
    TIMEOUT,
  );
});
