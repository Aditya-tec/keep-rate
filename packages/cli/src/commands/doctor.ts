// `keeprate doctor` (spec 6.1): what was found and what could not be read. No network. With --redacted
// only structure is printed (key names, types, counts), so it can go into a public issue.
import { type DoctorFiles, type DoctorReport, doctorReport } from '@keeprate/core';
import { analyzeHome } from '../analysis';
import type { Args } from '../args';
import type { Context } from '../context';
import { EXIT } from '../errors';
import { readEnv } from '../paths';
import { count, terminalJson } from '../terminal';

const ENVIRONMENT = [
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_CODE_PLUGIN_CACHE_DIR',
  'XDG_CONFIG_HOME',
  'XDG_CACHE_HOME',
  'XDG_DATA_HOME',
  'KEEPRATE_SITE',
  'KEEPRATE_API',
  'NO_COLOR',
  'FORCE_COLOR',
];

function files(label: string, f: DoctorFiles): string {
  const unknown = f.unknownKeys > 0 ? `, ${f.unknownKeys} unknown fields` : '';
  const keys = f.entryKeys.length > 0 ? ` [${f.entryKeys.join(', ')}]` : '';
  return `  ${label}: ${f.found} found, ${f.parsed} read, ${count(f.entries)} entries${unknown}${keys}`;
}

const yes = (present: boolean): string => (present ? 'yes' : 'no');

const nonZero = (record: Record<string, number>): string =>
  Object.entries(record)
    .filter(([, n]) => n > 0)
    .map(([key, n]) => `${key} ${n}`)
    .join(', ') || 'none';

function text(report: DoctorReport, versions: string, set: readonly string[]): string {
  const { transcripts: t, skills: s, sources } = report;
  const read = [
    `skillUsage: ${yes(sources.skillUsage)}`,
    `transcripts: ${yes(sources.transcripts)}`,
    `plugin registry: ${yes(sources.plugins)}`,
    `skills.sh lock: ${yes(sources.lock)}`,
  ].join(', ');
  const coverage = t.coverageDays === null ? 'none' : `${t.coverageDays} days`;
  return [
    `keeprate doctor · ${versions}`,
    ...(report.noData ? ['No Claude Code data was found.'] : []),
    `Environment variables set: ${set.join(', ') || 'none'}`,
    '',
    'Locations',
    ...(report.locations ?? []).map((l) => `  ${l.found ? 'found  ' : 'missing'}  ${l.kind}  ${l.path}`),
    '',
    'Data',
    `  ${read}`,
    files('.claude.json', report.files.claudeJson),
    files('settings', report.files.settings),
    files('installed_plugins.json', report.files.installedPlugins),
    files('known_marketplaces.json', report.files.knownMarketplaces),
    files('skills.sh lock', report.files.lock),
    `  disabled plugins: ${report.disabledPlugins}`,
    '',
    'Transcripts',
    `  ${count(t.files)} files read, ${count(t.skippedOld)} too old, ${count(t.failed)} failed; ${count(t.lines)} lines (${count(t.tooLongLines)} too long); ${count(t.bytesRead)} bytes`,
    `  coverage: ${coverage}; observed ${t.observedDays} days, active ${t.activeDays} days`,
    `  Claude Code versions: ${t.claudeCodeVersions.slice(-5).join(', ') || 'unknown'}`,
    '',
    'Skills',
    `  discovered ${s.discovered}, installed ${s.installed}, eligible ${s.eligible}, used ${s.used}, too new ${s.tooNew}, disabled ${s.disabled}, shadowed ${s.shadowed}`,
    `  by scope: ${nonZero(s.byScope)}`,
    `  install date from: ${nonZero(s.byInstalledAtMethod)}`,
    '',
    'Warnings',
    ...(report.warnings.length === 0 ? ['  none'] : []),
    ...report.warnings.flatMap((w) => [
      `  ${w.code} × ${w.count}`,
      ...(w.paths ?? []).map((p) => `    ${p}`),
    ]),
    '',
    'For a bug report, run: npx keeprate-cli doctor --redacted',
  ].join('\n');
}

export async function doctorCommand(context: Context, args: Args): Promise<number> {
  const { io } = context;
  const analysis = await analyzeHome(context, args, 30);
  const report = doctorReport(analysis, { redacted: args.redacted });
  const versions = `keeprate-cli ${io.build.version} · node ${process.versions.node} · ${io.platform}`;
  const set = ENVIRONMENT.filter((name) => readEnv(io.env, name) !== undefined);
  if (args.redacted) {
    context.print(`keeprate doctor · ${versions}`);
    context.print('Redacted: structure only, safe to paste into a public issue.');
    context.print(terminalJson({ ...report, environmentSet: set }));
  } else {
    context.print(text(report, versions, set));
  }
  return EXIT.ok;
}
