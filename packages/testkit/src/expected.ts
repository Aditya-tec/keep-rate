/** Derives `ExpectedResult` from what was actually written (spec 5.2 to 5.4). */
import {
  activeBucket,
  archetypeFor,
  bandFor,
  DAY_MS,
  estimateTokens,
  fingerprint,
  MIN_SKILL_AGE_DAYS,
  observedBucket,
  WINDOW_DAYS,
} from './rules';
import type {
  DoctorWarning,
  ExpectedReport,
  ExpectedResult,
  ExpectedSkill,
  SkillOverride,
  SkillScope,
} from './types';

export interface SkillFact {
  invokeName: string;
  name: string;
  folder: string;
  scope: SkillScope;
  path: string;
  description: string;
  whenToUse: string | null;
  disableModelInvocation: boolean;
  installedAt: number;
  installedAtSource: 'plugin' | 'lock' | 'mtime';
  /** Project skills: `cwd` or another project name. */
  project: string | null;
  /** Skill folder real path, used to dedupe links shared by several profiles. */
  realKey: string;
  unassertedText: boolean;
  denied: boolean;
}

export interface Facts {
  now: number;
  noData: boolean;
  skills: SkillFact[];
  usage: Record<string, { count: number; lastUsedAt: number }> | null;
  overrides: Record<string, SkillOverride>;
  transcripts: { files: number; timestamps: number[]; uses: Array<{ name: string; ts: number }> };
  hasPluginsJson: boolean;
  hasLock: boolean;
  disabledPlugins: number;
  symlinksSupported: boolean;
  permissionDeniedSupported: boolean;
  warnings: DoctorWarning[];
  optionalWarnings: DoctorWarning[];
  unassertedTokens: boolean;
  notInstalled: string[];
  forbiddenOutput: string[];
  htmlMustEscape: string[];
}

/** Enterprise beats personal beats project (spec 5.2); synced is assumed to rank after personal. */
const PRECEDENCE: Record<SkillScope, number> = { managed: 0, personal: 1, synced: 2, project: 3, plugin: 4 };

function inWindow(ts: number, now: number): boolean {
  return ts <= now && ts >= now - WINDOW_DAYS * DAY_MS;
}

function report(facts: Facts, skills: SkillFact[]): ExpectedReport {
  const { now } = facts;
  const winners = new Map<string, SkillFact>();
  for (const s of [...skills].sort((a, b) => PRECEDENCE[a.scope] - PRECEDENCE[b.scope])) {
    if (!winners.has(s.invokeName)) winners.set(s.invokeName, s);
  }
  const hasTranscripts = facts.transcripts.files > 0;

  const expected: ExpectedSkill[] = skills.map((s) => {
    const shadowed = winners.get(s.invokeName) !== s;
    const override = s.scope === 'plugin' ? 'on' : (facts.overrides[s.invokeName] ?? 'on');
    const entry = shadowed ? undefined : facts.usage?.[s.invokeName];
    const events = shadowed
      ? []
      : facts.transcripts.uses.filter((u) => u.name === s.invokeName && inWindow(u.ts, now));
    const used = events.length > 0 || (entry !== undefined && inWindow(entry.lastUsedAt, now));
    const eligible = s.installedAt <= now - MIN_SKILL_AGE_DAYS * DAY_MS;
    const disabled = override === 'off';
    const last = Math.max(entry?.lastUsedAt ?? 0, ...events.map((e) => e.ts));
    return {
      invokeName: s.invokeName,
      name: s.name,
      folder: s.folder,
      scope: s.scope,
      path: s.path,
      description: s.description,
      whenToUse: s.whenToUse,
      disableModelInvocation: s.disableModelInvocation,
      override,
      installedAt: s.installedAt,
      installedAtSource: s.installedAtSource,
      eligible,
      status: disabled ? 'disabled' : !eligible ? 'too-new' : used ? 'used' : 'unused',
      used,
      shadowed,
      usesWindow: hasTranscripts ? events.length : null,
      lifetimeCount: entry?.count ?? null,
      lastUsedAt: last > 0 ? last : null,
      tokensEstimate: s.unassertedText
        ? null
        : estimateTokens({
            name: s.name,
            description: s.description,
            whenToUse: s.whenToUse,
            override,
            disableModelInvocation: s.disableModelInvocation,
          }),
      fingerprint: s.unassertedText ? null : fingerprint(s.name, s.description),
    };
  });

  const byStatus = (status: ExpectedSkill['status']) =>
    expected
      .filter((s) => s.status === status)
      .map((s) => s.invokeName)
      .sort();
  const usedNames = byStatus('used');
  const unusedNames = byStatus('unused');
  const tooNewNames = byStatus('too-new');
  const disabledNames = byStatus('disabled');
  const unused = expected.filter((s) => s.status === 'unused');
  const tokensKnown =
    !facts.unassertedTokens && unused.every((s) => s.tokensEstimate !== null && !s.shadowed);
  const installed = expected.length - disabledNames.length;
  const eligible = usedNames.length + unusedNames.length;

  return {
    installed,
    eligible,
    used: usedNames.length,
    unused: unusedNames.length,
    tooNew: tooNewNames.length,
    disabled: disabledNames.length,
    usedInvokeNames: usedNames,
    unusedInvokeNames: unusedNames,
    tooNewInvokeNames: tooNewNames,
    disabledInvokeNames: disabledNames,
    tokensWasted: tokensKnown ? unused.reduce((sum, s) => sum + (s.tokensEstimate ?? 0), 0) : null,
    archetype: archetypeFor(installed, eligible, usedNames.length),
    band: bandFor(eligible, usedNames.length),
    skills: expected,
  };
}

export function computeExpected(facts: Facts): ExpectedResult {
  const { now } = facts;
  const seen = new Set<string>();
  const discovered = facts.skills.filter((s) => {
    if (s.denied && facts.permissionDeniedSupported) return false;
    if (seen.has(s.realKey)) return false;
    seen.add(s.realKey);
    return true;
  });
  const all = report(facts, discovered);
  const byDefault = report(
    facts,
    discovered.filter((s) => s.project === null || s.project === 'cwd'),
  );

  const stamps = facts.transcripts.timestamps.filter((ts) => inWindow(ts, now));
  const usedAt = Object.values(facts.usage ?? {}).map((u) => u.lastUsedAt);
  const span = stamps.length > 0 ? (max(stamps) - min(stamps)) / DAY_MS : 0;
  const usageAge = usedAt.length > 0 ? (now - min(usedAt)) / DAY_MS : 0;
  const observedDays = Math.min(WINDOW_DAYS, Math.floor(Math.max(span, usageAge)));
  const activeSource = stamps.length > 0 ? stamps : usedAt.filter((ts) => inWindow(ts, now));
  const activeDays = new Set(activeSource.map((ts) => Math.floor(ts / DAY_MS))).size;

  const warnings = new Set(facts.warnings);
  const names = new Set<string>();
  for (const s of discovered) {
    if (names.has(s.invokeName)) warnings.add('duplicate-invoke-name');
    names.add(s.invokeName);
  }

  return {
    ...byDefault,
    windowDays: WINDOW_DAYS,
    disabledPlugins: facts.disabledPlugins,
    noData: facts.noData,
    sources:
      (facts.usage ? 1 : 0) |
      (facts.transcripts.files > 0 ? 2 : 0) |
      (facts.hasPluginsJson ? 4 : 0) |
      (facts.hasLock ? 8 : 0),
    observedDays,
    observedBucket: observedBucket(observedDays),
    activeDays,
    activeBucket: activeBucket(activeDays),
    warnings: [...warnings],
    optionalWarnings: [...new Set(facts.optionalWarnings)].filter((w) => !warnings.has(w)),
    // Names seen only in usage data (removed skills, built-in commands) must not be listed either.
    notInstalled: [
      ...new Set([
        ...facts.notInstalled,
        ...Object.keys(facts.usage ?? {}),
        ...facts.transcripts.uses.map((u) => u.name),
      ]),
    ]
      .filter((n) => !names.has(n))
      .sort(),
    forbiddenOutput: facts.forbiddenOutput,
    htmlMustEscape: facts.htmlMustEscape,
    symlinksSupported: facts.symlinksSupported,
    permissionDeniedSupported: facts.permissionDeniedSupported,
    allProjects: all,
  };
}

// reduce, not spread: the arrays can hold hundreds of thousands of timestamps.
function max(values: number[]): number {
  return values.reduce((a, b) => Math.max(a, b));
}

function min(values: number[]): number {
  return values.reduce((a, b) => Math.min(a, b));
}
