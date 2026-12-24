// The terminal report (spec 6.2, copy from Appendix A). Takes only the sanitised public report.
import type { PublicReport, PublicSkill } from '@keeprate/core';
import { header, PRUNE_HINT, RECEIPT_LINE, SHARE_CTA, tokensLine, tooNew } from './copy';
import { count, fit, type Paint, padLeft, padRight, width } from './terminal';

const DAY_MS = 86_400_000;
const NAME_COLUMNS = 32;
const MAX_NAME_COLUMNS = 48;
const MAX_ROWS = 100;

/** Whole UTC calendar days between two instants. */
export function daysAgo(then: number | null, now: number): string {
  if (then === null) return '-';
  const days = Math.floor(now / DAY_MS) - Math.floor(then / DAY_MS);
  return days <= 0 ? 'today' : `${days}d ago`;
}

/** "personal" or "plugin:<name>", plus "(shadowed)" for a duplicate that Claude never loads. */
export function scopeLabel(skill: PublicSkill): string {
  const scope =
    skill.scope === 'plugin'
      ? `plugin:${skill.invokeName.slice(0, Math.max(0, skill.invokeName.length - skill.name.length - 1))}`
      : skill.scope;
  return skill.shadowed ? `${scope} (shadowed)` : scope;
}

/** A shadowed duplicate is not listed to Claude, so it costs nothing. */
export const tokenCost = (skill: PublicSkill): number => (skill.shadowed ? 0 : skill.tokensEstimate);

const mark = (present: boolean): string => (present ? '✓' : '✗');

function sourcesLine(report: PublicReport): string {
  const { sources, transcriptDays, pluginCount } = report;
  const days = sources.transcripts && transcriptDays !== null ? ` (${transcriptDays}d)` : '';
  const plugins = sources.plugins || pluginCount > 0;
  return [
    `Sources: skillUsage ${mark(sources.skillUsage)}`,
    `transcripts ${mark(sources.transcripts)}${days}`,
    `plugins ${mark(plugins)}${plugins ? ` (${pluginCount})` : ''}`,
    `skills.sh ${mark(sources.lock)}`,
  ].join('  ');
}

function uses(skill: PublicSkill, transcripts: boolean): string {
  if (!transcripts) return skill.lifetimeCount === null ? '-' : count(skill.lifetimeCount);
  // Used according to skillUsage only: at least once, but the transcripts do not say how often.
  return skill.usesWindow ? count(skill.usesWindow) : '≥1';
}

function rows<T>(items: readonly T[], line: (item: T) => string): string[] {
  const out = items.slice(0, MAX_ROWS).map(line);
  if (items.length > MAX_ROWS) out.push(`  … and ${count(items.length - MAX_ROWS)} more (see --json)`);
  return out;
}

function wrap(names: readonly string[], columns: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const name of names) {
    if (line && width(line) + width(name) + 2 > columns) {
      lines.push(`${line},`);
      line = name;
    } else {
      line = line ? `${line}, ${name}` : name;
    }
  }
  if (line) lines.push(line);
  return lines;
}

export function renderReport(
  report: PublicReport,
  options: { receiptUrl: string | null; now: number; paint: Paint },
): string {
  const { receiptUrl, now, paint } = options;
  const { totals, skills, windowDays, sources } = report;
  const used = skills.filter((s) => s.status === 'used');
  const unused = skills.filter((s) => s.status === 'unused');
  const young = skills.filter((s) => s.status === 'too-new');
  const columns = Math.min(
    MAX_NAME_COLUMNS,
    Math.max(NAME_COLUMNS, ...used.map((s) => width(s.invokeName)), ...unused.map((s) => width(s.name))),
  );
  const cell = (text: string) => padRight(fit(text, columns), columns);

  const disabled = totals.disabled > 0 ? `   Disabled ${count(totals.disabled)}` : '';
  const out: string[] = [
    paint.bold(header(windowDays)),
    paint.dim(sourcesLine(report)),
    '',
    `  Installed ${count(totals.installed)}   Used ${count(totals.used)}   Unused ${count(totals.unused)}   Too new ${count(totals.tooNew)}${disabled}`,
  ];
  if (totals.unused > 0) out.push(`  ${paint.yellow(tokensLine(count(report.tokensWasted)))}`);

  const usesHeading = sources.transcripts ? `uses (${windowDays}d)` : 'uses (all time)';
  const usesColumns = width(usesHeading);
  out.push('', paint.bold(`  ${padRight('USED', columns)}  ${usesHeading}   last used`));
  if (used.length === 0) out.push(paint.dim(`  none in the last ${windowDays} days`));
  out.push(
    ...rows(used, (s) => {
      const times = padLeft(uses(s, sources.transcripts), usesColumns);
      return `  ${cell(s.invokeName)}  ${times}   ${padLeft(daysAgo(s.lastUsedAt, now), 9)}`;
    }),
  );

  if (unused.length > 0) {
    out.push('', paint.bold(`  ${padRight('UNUSED · installed ≥14 days', columns)}  ≈tokens/turn   scope`));
    out.push(
      ...rows(unused, (s) => `  ${cell(s.name)}  ${padLeft(count(tokenCost(s)), 12)}   ${scopeLabel(s)}`),
    );
  }

  if (young.length > 0) {
    const names = young.slice(0, MAX_ROWS).map((s) => s.invokeName);
    out.push('', `  ${tooNew(count(young.length))}`);
    out.push(...wrap(names, 92).map((line) => `  ${paint.dim(line)}`));
  }

  const keep = report.keep === null ? '' : ` · keep rate ${Math.round(report.keep * 100)}%`;
  out.push('', paint.bold(`  You are: ${report.archetype.label.toUpperCase()}${keep}`));
  if (receiptUrl !== null) out.push('', `  ${RECEIPT_LINE}`, `  ${paint.cyan(receiptUrl)}`);
  out.push('', `  ${SHARE_CTA}`, `  ${PRUNE_HINT}`);
  const warnings = report.warnings.reduce((sum, w) => sum + w.count, 0);
  if (warnings > 0) {
    out.push('', paint.dim(`  ${count(warnings)} warnings. Details: npx keeprate-cli doctor`));
  }
  return out.join('\n');
}
