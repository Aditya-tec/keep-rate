// Wording for a skill's public status, shared by the static skill pages and the `/s/?id=` shell.
import { PUBLISH_MIN_N, type SkillPublicStats } from '@keeprate/protocol';
import { formatPercent } from './format';

export function statusHeadline(skill: Pick<SkillPublicStats, 'status' | 'keep' | 'n'>): string {
  if (skill.status === 'published' && skill.keep !== undefined)
    return `${formatPercent(skill.keep)} keep rate`;
  if (skill.status === 'unlocking') return `Unlocking ${skill.n ?? 0}/${PUBLISH_MIN_N}`;
  if (skill.status === 'under_review') return 'Under review';
  return 'Collecting data';
}

export const STATUS_NOTES: Record<SkillPublicStats['status'], string> = {
  published: 'Share of eligible installs that used this skill at least once in the last 30 days.',
  unlocking: 'A keep rate is published once enough contributors on enough networks have it installed.',
  collecting: 'Not enough contributors have this skill installed yet.',
  under_review: 'The numbers for this skill are being checked, so none are shown.',
};

export function intervalText(lower: number, upper: number): string {
  return `95% interval ${formatPercent(lower)} to ${formatPercent(upper)}`;
}
