// The long-tail skill page: `/s/?id=<catalog id>`, filled from one shard. All values are inserted as text.
import {
  isValidSkillId,
  PUBLISH_MIN_N,
  type SkillPublicStats,
  sanitizeName,
  skillsShardPathSync,
} from '@keeprate/protocol';
import { byId, el, getJson, isRecord } from '../lib/dom';
import { badgeMarkdown, formatInt, formatPercent, installSnippet, isSafeSlug, repoUrl } from '../lib/format';
import { intervalText, STATUS_NOTES, statusHeadline, UNLOCK_NOTE, unlockCount } from '../lib/skill-text';

const root = byId('skill');
const site = root.dataset.site ?? location.origin;

const num = (value: unknown): number | undefined => (typeof value === 'number' ? value : undefined);

/** Accepts only the fields this page shows, with the right types. */
function parseSkill(value: unknown): SkillPublicStats | undefined {
  if (!isRecord(value)) return undefined;
  const { id, slug, name, repo, path, stars, status } = value;
  if (typeof id !== 'string' || typeof slug !== 'string' || typeof name !== 'string') return undefined;
  if (typeof repo !== 'string' || typeof path !== 'string' || typeof stars !== 'number') return undefined;
  if (typeof status !== 'string' || !Object.hasOwn(STATUS_NOTES, status)) return undefined;
  return value as unknown as SkillPublicStats;
}

function message(title: string, text: string): void {
  root.replaceChildren(
    el('h1', {}, title),
    el('p', {}, text),
    el(
      'p',
      {},
      el('a', { href: '/leaderboard/' }, 'Leaderboard'),
      ' · ',
      el('a', { href: '/badges/' }, 'Badges'),
    ),
  );
}

/** Whether this build has a badge file for the skill. */
async function hasBadge(skill: SkillPublicStats): Promise<boolean> {
  // A skill that is only collecting data has no number to show, so the index is not fetched for it.
  if (skill.status === 'collecting' || !isSafeSlug(skill.slug)) return false;
  const index = await getJson('/data/v1/badges-index.json');
  return Array.isArray(index) && index.some((entry) => isRecord(entry) && entry.slug === skill.slug);
}

function render(skill: SkillPublicStats, badge: boolean): void {
  const name = sanitizeName(skill.name);
  document.title = `${name} · KeepRate`;
  const repo = repoUrl(skill.repo, skill.path);
  const published = skill.status === 'published';
  const lower = num(skill.wilsonLower);
  const upper = num(skill.wilsonUpper);
  const rows: [string, string][] = [];
  if (published && num(skill.n) !== undefined)
    rows.push(['Eligible installs (n)', formatInt(skill.n as number)]);
  if (published && lower !== undefined && upper !== undefined) {
    rows.push(['Confidence', intervalText(lower, upper)]);
  }
  if (published && num(skill.heavy) !== undefined) {
    rows.push(['Heavy use', `${formatPercent(skill.heavy as number)} of keepers`]);
  }
  rows.push(['GitHub stars', formatInt(skill.stars)]);
  if (typeof skill.license === 'string') rows.push(['Licence', skill.license]);
  const install = installSnippet(skill.repo, skill.path);

  const children: Node[] = [
    el('h1', {}, name),
    el(
      'p',
      { class: 'muted' },
      repo ? el('a', { href: repo, rel: 'noopener noreferrer nofollow' }, skill.repo) : skill.repo,
      ` · ${skill.path}`,
    ),
    el('p', { class: 'big' }, statusHeadline(skill)),
    el('p', {}, STATUS_NOTES[skill.status]),
    el(
      'table',
      {},
      el(
        'tbody',
        {},
        ...rows.map(([label, value]) => el('tr', {}, el('th', { scope: 'row' }, label), el('td', {}, value))),
      ),
    ),
  ];
  if (skill.status === 'unlocking') {
    const value = unlockCount(skill);
    const text = `${value}/${PUBLISH_MIN_N} installs`;
    children.push(
      el(
        'p',
        { class: 'unlock-meter' },
        el('progress', { max: String(PUBLISH_MIN_N), value: String(value), 'aria-label': text }),
        el('span', { class: 'num' }, text),
      ),
      el('p', { class: 'small muted' }, UNLOCK_NOTE),
    );
  }
  if (install) children.push(el('h2', {}, 'Install'), el('pre', {}, el('code', {}, install)));
  if (badge) {
    children.push(el('h2', {}, 'Badge'), el('pre', {}, el('code', {}, badgeMarkdown(site, skill.slug))));
  }
  root.replaceChildren(...children);
}

async function load(): Promise<void> {
  const id = new URLSearchParams(location.search).get('id');
  if (id === null) return;
  if (!isValidSkillId(id)) return message('Skill not found', 'That is not a valid skill ID.');
  const shard = await getJson(`/data/v1/${skillsShardPathSync(id)}`);
  const skill = isRecord(shard) && Object.hasOwn(shard, id) ? parseSkill(shard[id]) : undefined;
  if (!skill) return message('Skill not found', 'This skill is not in the public catalog (yet).');
  render(skill, await hasBadge(skill));
}

void load();
