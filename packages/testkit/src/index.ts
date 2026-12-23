/** @keeprate/testkit: synthetic Claude Code homes for tests. Everything generated is fictional. */
import { materialize } from './materialize';
import { getScenario, type ScenarioName } from './presets';
import type { ClaudeHome, MakeClaudeHomeOptions, ScenarioSpec } from './types';

/** Builds a temporary HOME for a named scenario or a custom `ScenarioSpec`. Call `cleanup()` when done. */
export function makeClaudeHome(
  scenario: ScenarioName | ScenarioSpec,
  options: MakeClaudeHomeOptions = {},
): Promise<ClaudeHome> {
  return materialize(typeof scenario === 'string' ? getScenario(scenario) : scenario, options);
}

/**
 * Environment for a subprocess: the current one without Claude, XDG and KeepRate variables, plus the
 * home's overrides.
 */
export function childEnv(
  home: ClaudeHome,
  base: Record<string, string | undefined> = process.env,
): Record<string, string> {
  // Environment names are case-insensitive on Windows, so drop overridden ones in any case.
  const overridden = new Set(Object.keys(home.env).map((k) => k.toUpperCase()));
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined || overridden.has(key.toUpperCase())) continue;
    if (!/^(CLAUDE_|XDG_|KEEPRATE_)/i.test(key)) out[key] = value;
  }
  return { ...out, ...home.env };
}

export { CANARIES, CANARY, findCanaries } from './canaries';
export { defaultDescription, padDescription } from './materialize';
export { fitText, getScenario, isSlowScenario, SCENARIO_NAMES, type ScenarioName } from './presets';
export { DAY_MS, DEFAULT_NOW_ISO, timeAt } from './rules';
export { diffTrees, type SnapshotEntry, snapshotTree, type TreeDiff } from './snapshot';
export {
  composeScenario,
  managedSkill,
  plugin,
  projectSkill,
  prompt,
  session,
  skill,
  slash,
  synced,
  toolUse,
  usage,
} from './spec';
export {
  encodeProjectDir,
  makeTranscriptFile,
  type SkillMixEntry,
  type TranscriptFileOptions,
  type TranscriptFileResult,
} from './transcripts';
export type * from './types';
