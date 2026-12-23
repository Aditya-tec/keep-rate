import { DESCRIPTION_CAP } from './constants';

export const SKILL_OVERRIDES = ['on', 'name-only', 'user-invocable-only', 'off'] as const;
export type SkillOverride = (typeof SKILL_OVERRIDES)[number];

export interface TokenEstimateInput {
  name: string;
  description: string;
  whenToUse?: string | undefined;
  disableModelInvocation?: boolean | undefined;
  override?: SkillOverride | undefined;
}

/** Spec 4.12: estimated tokens this skill's listing entry costs on every turn. */
export function tokensEstimate(input: TokenEstimateInput): number {
  const { name, description, whenToUse, disableModelInvocation, override } = input;
  if (disableModelInvocation || override === 'user-invocable-only' || override === 'off') return 0;
  if (override === 'name-only') return Math.ceil((name.length + 24) / 4);
  const listed = whenToUse ? `${description} ${whenToUse}` : description;
  return Math.ceil((name.length + Math.min(listed.length, DESCRIPTION_CAP) + 24) / 4);
}
