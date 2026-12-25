// The same report as the CLI (spec 6.2), built as DOM. Names go in as text only.
import type { PublicReport, PublicSkill } from '@keeprate/core';
import { PRUNE_HINT, TOKENS_LINE, TOO_NEW } from '../../copy';
import { el } from '../../lib/dom';
import { formatInt, formatPercent } from '../../lib/format';
import { NOT_CONFIRMED } from './copy';

const MAX_ROWS = 100;
const DAY_MS = 86_400_000;

/** Whole UTC calendar days between two instants. */
function daysAgo(then: number | null, now: number): string {
  if (then === null) return '-';
  const days = Math.floor(now / DAY_MS) - Math.floor(then / DAY_MS);
  return days <= 0 ? 'today' : `${days}d ago`;
}

function scopeLabel(skill: PublicSkill): string {
  const scope =
    skill.scope === 'plugin'
      ? `plugin:${skill.invokeName.slice(0, Math.max(0, skill.invokeName.length - skill.name.length - 1))}`
      : skill.scope;
  return skill.shadowed ? `${scope} (shadowed)` : scope;
}

function uses(skill: PublicSkill, transcripts: boolean): string {
  if (!transcripts) return skill.lifetimeCount === null ? '-' : formatInt(skill.lifetimeCount);
  // Used according to skillUsage only: at least once, but the transcripts do not say how often.
  return skill.usesWindow ? formatInt(skill.usesWindow) : '≥1';
}

function sourcesLine({ sources, transcriptDays, pluginCount }: PublicReport): string {
  const mark = (present: boolean) => (present ? '✓' : '✗');
  const days = sources.transcripts && transcriptDays !== null ? ` (${transcriptDays}d)` : '';
  const plugins = sources.plugins || pluginCount > 0;
  return [
    `Sources: skillUsage ${mark(sources.skillUsage)}`,
    `transcripts ${mark(sources.transcripts)}${days}`,
    `plugins ${mark(plugins)}${plugins ? ` (${pluginCount})` : ''}`,
    `skills.sh ${mark(sources.lock)}`,
  ].join(' · ');
}

type Row = [name: Node[], ...cells: string[]];

function table(caption: string, columns: string[], rows: Row[], total: number): Node {
  const head = el('tr', {}, ...columns.map((column) => el('th', { scope: 'col' }, column)));
  const body = rows.map(([name, ...rest]) =>
    el('tr', {}, el('th', { scope: 'row' }, ...name), ...rest.map((cell) => el('td', {}, cell))),
  );
  const more = total - rows.length;
  return el(
    'div',
    { class: 'table-wrap', role: 'region', 'aria-label': caption, tabindex: '0' },
    el('table', {}, el('caption', {}, caption), el('thead', {}, head), el('tbody', {}, ...body)),
    more > 0 && el('p', { class: 'muted small' }, `… and ${formatInt(more)} more`),
  );
}

/** `unconfirmed` are the rows of report.skills that were found only in the ~/.agents folder. */
export function renderReport(
  report: PublicReport,
  now: number,
  unconfirmed: ReadonlySet<PublicSkill>,
): Node[] {
  const { totals, skills, windowDays, sources } = report;
  const named = (skill: PublicSkill, name: string): Node[] => [
    el('span', { class: 'skill-name' }, name),
    ...(unconfirmed.has(skill) ? [el('span', { class: 'muted small' }, ` — ${NOT_CONFIRMED}`)] : []),
  ];
  const used = skills.filter((s) => s.status === 'used');
  const unused = skills.filter((s) => s.status === 'unused');
  const young = skills.filter((s) => s.status === 'too-new');

  const stats: [string, number][] = [
    ['Installed', totals.installed],
    ['Used', totals.used],
    ['Unused', totals.unused],
    ['Too new', totals.tooNew],
    ...(totals.disabled > 0 ? [['Disabled', totals.disabled] as [string, number]] : []),
  ];
  const keep =
    report.keep === null
      ? ''
      : ` · keep rate ${formatPercent(report.keep)} (${formatInt(totals.used)} of ${formatInt(totals.eligible)} skills installed 14+ days)`;

  const out: Node[] = [
    el('p', { class: 'muted small' }, sourcesLine(report)),
    el(
      'ul',
      { class: 'cards', 'aria-label': 'Totals' },
      ...stats.map(([label, value]) =>
        el(
          'li',
          { class: 'card', 'data-stat': label.toLowerCase().replace(' ', '-') },
          el('span', { class: 'stat-value' }, formatInt(value)),
          ' ',
          label,
        ),
      ),
    ),
  ];
  if (totals.unused > 0) {
    out.push(el('p', {}, TOKENS_LINE.replace('{tokens}', formatInt(report.tokensWasted))));
  }
  out.push(el('p', {}, el('strong', {}, `You are: ${report.archetype.label.toUpperCase()}`), keep));

  out.push(el('h3', {}, 'Used'));
  if (used.length === 0) {
    out.push(el('p', { class: 'muted' }, `None in the last ${windowDays} days.`));
  } else {
    const rows = used
      .slice(0, MAX_ROWS)
      .map((s): Row => [named(s, s.invokeName), uses(s, sources.transcripts), daysAgo(s.lastUsedAt, now)]);
    const heading = sources.transcripts ? `Uses (${windowDays}d)` : 'Uses (all time)';
    out.push(table('Used skills', ['Skill', heading, 'Last used'], rows, used.length));
  }
  if (unused.length > 0) {
    const rows = unused
      .slice(0, MAX_ROWS)
      // A shadowed duplicate is not listed to Claude, so it costs nothing.
      .map((s): Row => [named(s, s.name), formatInt(s.shadowed ? 0 : s.tokensEstimate), scopeLabel(s)]);
    out.push(el('h3', {}, 'Unused · installed 14 days or more'));
    out.push(table('Unused skills', ['Skill', '≈ tokens per turn', 'Scope'], rows, unused.length));
  }
  if (young.length > 0) {
    out.push(el('p', {}, TOO_NEW.replace('{n}', formatInt(young.length))));
    out.push(
      el(
        'p',
        { class: 'muted small' },
        ...young.slice(0, MAX_ROWS).flatMap((s, i) => [i > 0 ? ', ' : '', ...named(s, s.invokeName)]),
      ),
    );
  }
  out.push(el('p', { class: 'muted small' }, PRUNE_HINT));
  const warnings = report.warnings.reduce((sum, w) => sum + w.count, 0);
  if (warnings > 0) {
    out.push(el('p', { class: 'muted small' }, `${formatInt(warnings)} warnings while reading.`));
  }
  return out;
}
