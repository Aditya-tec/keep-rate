/** Small helpers to write `ScenarioSpec` objects and compose them. */
import type { EventSpec, PluginSpec, ScenarioSpec, SessionSpec, SkillSpec, UsageSpec } from './types';

type SkillExtra = Omit<SkillSpec, 'folder'>;

export const skill = (folder: string, extra: SkillExtra = {}): SkillSpec => ({ folder, ...extra });
export const synced = (folder: string, extra: SkillExtra = {}): SkillSpec =>
  skill(folder, { ...extra, scope: 'synced' });
export const projectSkill = (folder: string, extra: SkillExtra = {}): SkillSpec =>
  skill(folder, { ...extra, scope: 'project' });
export const managedSkill = (folder: string, extra: SkillExtra = {}): SkillSpec =>
  skill(folder, { ...extra, scope: 'managed' });

/** A plugin from a synthetic marketplace; `skills` may be folder names or specs. */
export const plugin = (
  name: string,
  marketplace: string,
  skills: Array<string | SkillSpec>,
  extra: Partial<Omit<PluginSpec, 'plugin' | 'marketplace' | 'skills'>> = {},
): PluginSpec => ({
  plugin: name,
  marketplace,
  repo: `${marketplace}-labs/${marketplace}`,
  skills: skills.map((s) => (typeof s === 'string' ? skill(s) : s)),
  ...extra,
});

export const toolUse = (name: string, daysAgo: number, extra: { subagent?: boolean } = {}): EventSpec => ({
  type: 'skill',
  skill: name,
  daysAgo,
  ...extra,
});

export const slash = (
  command: string,
  daysAgo: number,
  extra: { blocks?: boolean; invalidUtf8?: boolean } = {},
): EventSpec => ({ type: 'slash', command, daysAgo, ...extra });

export const prompt = (daysAgo: number, extra: { subagent?: boolean } = {}): EventSpec => ({
  type: 'prompt',
  daysAgo,
  ...extra,
});

export const session = (events: EventSpec[], extra: Omit<SessionSpec, 'events'> = {}): SessionSpec => ({
  events,
  ...extra,
});

export const usage = (count: number, daysAgo: number): UsageSpec => ({ count, daysAgo });

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array);
}

function merge(a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...a };
  for (const [key, value] of Object.entries(b)) {
    const prev = out[key];
    if (Array.isArray(prev) && Array.isArray(value)) out[key] = [...prev, ...value];
    else if (isPlainObject(prev) && isPlainObject(value)) out[key] = merge(prev, value);
    else out[key] = value;
  }
  return out;
}

/** Combines partial specs: arrays are concatenated, objects merged, scalars taken from the later part. */
export function composeScenario(...parts: ScenarioSpec[]): ScenarioSpec {
  return parts.reduce<Record<string, unknown>>(
    (acc, part) => merge(acc, part as Record<string, unknown>),
    {},
  ) as ScenarioSpec;
}
