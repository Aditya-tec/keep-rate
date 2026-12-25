// Every testkit preset: the analysis must match the independently derived `expected`.
import path from 'node:path';
import {
  type ClaudeHome,
  type DoctorWarning,
  type ExpectedReport,
  makeClaudeHome,
  SCENARIO_NAMES,
} from '@keeprate/testkit';
import { describe, expect, it } from 'vitest';
import { type Analysis, analyze, type FileSystem, type Skill, toPublicReport } from '../src';
import { optionsFor } from './helpers/home';

const TESTKIT_CODES: DoctorWarning[] = [
  'duplicate-invoke-name',
  'broken-symlink',
  'symlink-loop',
  'line-too-long',
  'permission-denied',
  'truncated-line',
  'malformed-line',
];

const samePath = (a: string, b: string) => {
  const norm = (p: string) =>
    process.platform === 'win32' ? path.normalize(p).toLowerCase() : path.normalize(p);
  return norm(a) === norm(b);
};

const names = (skills: Skill[], status: Skill['status']) =>
  skills
    .filter((s) => s.status === status)
    .map((s) => s.invokeName)
    .sort();

function expectReport(analysis: Analysis, expected: ExpectedReport): void {
  expect(analysis.totals).toEqual({
    installed: expected.installed,
    eligible: expected.eligible,
    used: expected.used,
    unused: expected.unused,
    tooNew: expected.tooNew,
    disabled: expected.disabled,
  });
  expect(names(analysis.skills, 'used')).toEqual(expected.usedInvokeNames);
  expect(names(analysis.skills, 'unused')).toEqual(expected.unusedInvokeNames);
  expect(names(analysis.skills, 'too-new')).toEqual(expected.tooNewInvokeNames);
  expect(names(analysis.skills, 'disabled')).toEqual(expected.disabledInvokeNames);
  if (expected.tokensWasted !== null) expect(analysis.tokensWasted).toBe(expected.tokensWasted);
  expect(analysis.archetype).toBe(expected.archetype);
  expect(analysis.band).toBe(expected.band);

  expect(analysis.skills).toHaveLength(expected.skills.length);
  for (const want of expected.skills) {
    const got = analysis.skills.find((s) => samePath(s.internal.path, want.path));
    expect(got, want.path).toBeDefined();
    if (!got) continue;
    expect({
      invokeName: got.invokeName,
      name: got.name,
      folder: got.internal.folder,
      scope: got.scope,
      override: got.override,
      disableModelInvocation: got.disableModelInvocation,
      eligible: got.eligible,
      installedAtMethod: got.installedAtMethod,
      status: got.status,
      used: got.used,
      shadowed: got.shadowed,
      usesWindow: got.usesWindow,
      lifetimeCount: got.lifetimeCount,
    }).toEqual({
      invokeName: want.invokeName,
      name: want.name,
      folder: want.folder,
      scope: want.scope,
      override: want.override,
      disableModelInvocation: want.disableModelInvocation,
      eligible: want.eligible,
      installedAtMethod: want.installedAtSource,
      status: want.status,
      used: want.used,
      shadowed: want.shadowed,
      usesWindow: want.usesWindow,
      lifetimeCount: want.lifetimeCount,
    });
    // utimes round-trips through the file system with sub-millisecond noise.
    expect(Math.abs((got.installedAt ?? 0) - want.installedAt)).toBeLessThan(2);
    if (want.lastUsedAt === null) expect(got.lastUsedAt).toBeNull();
    else expect(got.lastUsedAt).toBe(want.lastUsedAt);
    if (want.tokensEstimate !== null) expect(got.tokensEstimate).toBe(want.tokensEstimate);
    if (want.fingerprint !== null) {
      expect(got.fingerprint).toBe(want.fingerprint);
      expect(got.fp8).toBe(want.fingerprint.slice(0, 16));
      expect(got.internal.description).toBe(want.description);
      expect(got.internal.whenToUse).toBe(want.whenToUse ?? '');
    }
  }
}

async function check(home: ClaudeHome): Promise<void> {
  const expected = home.expected;
  const analysis = await analyze(optionsFor(home));
  expectReport(analysis, expected);

  expect(analysis.noData).toBe(expected.noData);
  expect(analysis.sourceDetail.disabledPlugins).toBe(expected.disabledPlugins);
  expect(analysis.sources).toBe(expected.sources);
  expect(analysis.observedBucket).toBe(expected.observedBucket);
  expect(Math.abs(analysis.observedDays - expected.observedDays)).toBeLessThanOrEqual(1);
  expect(analysis.activeDays).toBe(expected.activeDays);
  expect(analysis.activeBucket).toBe(expected.activeBucket);

  const codes = analysis.diagnostics.map((d) => d.code);
  for (const code of expected.warnings) expect(codes).toContain(code);
  const allowed = [...expected.warnings, ...expected.optionalWarnings];
  expect(
    codes.filter((c) => (TESTKIT_CODES as string[]).includes(c) && !(allowed as string[]).includes(c)),
  ).toEqual([]);

  const listed = analysis.skills.flatMap((s) => [s.name, s.invokeName, s.internal.folder]);
  for (const name of expected.notInstalled) expect(listed).not.toContain(name);

  const printed = JSON.stringify(toPublicReport(analysis));
  for (const forbidden of expected.forbiddenOutput) {
    expect(printed).not.toContain(JSON.stringify(forbidden).slice(1, -1));
  }

  const all = await analyze(optionsFor(home, { allProjects: true }));
  expectReport(all, expected.allProjects);
}

/** The same home as macOS reports it: testkit's older mtime pulls the creation time back with it. */
function apfs(fs: FileSystem): FileSystem {
  return {
    ...fs,
    async stat(file) {
      const stat = await fs.stat(file);
      return { ...stat, birthtimeMs: stat.mtimeMs };
    },
  };
}

describe('testkit presets', () => {
  it('matches when the creation time equals the mtime (APFS), on every OS', async () => {
    const home = await makeClaudeHome('demo');
    try {
      const options = optionsFor(home);
      expectReport(await analyze({ ...options, fs: apfs(options.fs) }), home.expected);
    } finally {
      await home.cleanup();
    }
  });

  it.each(SCENARIO_NAMES)('%s', async (name) => {
    const home = await makeClaudeHome(name);
    try {
      await check(home);
    } finally {
      await home.cleanup();
    }
  });

  // Without junctions or symlinks testkit copies folders instead; counts stay the same.
  it.each(['skillssh-symlinked-with-lock', 'two-profiles-merge', 'broken-symlink'] as const)(
    '%s without link support',
    async (name) => {
      const home = await makeClaudeHome(name, { symlinks: false });
      try {
        await check(home);
      } finally {
        await home.cleanup();
      }
    },
  );
});
