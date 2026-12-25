// Wording for a skill's public status, shared by the static skill pages and the `/s/?id=` shell.
import { PUBLISH_MIN_N, PUBLISH_MIN_NETS, type SkillPublicStats } from '@keeprate/protocol';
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

/** What unlocks a keep rate (spec 8.3), in one line. */
export const UNLOCK_NOTE = `Published at ${PUBLISH_MIN_N} installs from ${PUBLISH_MIN_NETS}+ networks.`;

/** Installs counted so far toward a published rate. */
export function unlockCount(skill: Pick<SkillPublicStats, 'n'>): number {
  return Math.min(PUBLISH_MIN_N, Math.max(0, Math.floor(skill.n ?? 0)));
}

export function intervalText(lower: number, upper: number): string {
  return `95% interval ${formatPercent(lower)} to ${formatPercent(upper)}`;
}
