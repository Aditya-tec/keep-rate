import type { SkillPublicStats } from '@keeprate/protocol';
import { skillPages } from './data';
import { isSafeSlug } from './format';

export const MAX_SKILL_PAGES = 2000;

let slugs: Set<string> | undefined;

/** Skills that get their own static page. */
export function staticSkills() {
  return skillPages()
    .filter((skill) => isSafeSlug(skill.slug))
    .slice(0, MAX_SKILL_PAGES);
}

/** The static page when there is one, else the client-side shell. */
export function skillHref(skill: SkillPublicStats): string {
  slugs ??= new Set(staticSkills().map((entry) => entry.slug));
  return slugs.has(skill.slug) ? `/s/${skill.slug}/` : `/s/?id=${encodeURIComponent(skill.id)}`;
}
